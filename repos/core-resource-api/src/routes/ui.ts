import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { DbPool } from '../db/pool.js';
import { esc, errorPage, fmtDate, layout, scopeBadges, scopeCheckboxes, type SessionVal } from '../lib/html.js';
import { getSession } from '../lib/session.js';
import { KeycloakAdmin, dynamicMappers } from '../lib/keycloakAdmin.js';
import { isApiScope } from '../lib/scopes.js';
import { writeAuditSafe } from '../lib/audit.js';

interface UiOpts {
  cfg: AppConfig;
  pool: DbPool;
  kc: KeycloakAdmin;
}

type Row = Record<string, unknown>;

function html(reply: FastifyReply, body: string, status = 200) {
  return reply.code(status).type('text/html; charset=utf-8').send(body);
}

/** One-time credential hand-off POST /my-apps -> GET /my-apps/:id/created (in-memory, PoC only). */
const pendingCreds = new Map<string, { cred: string; ownerUserId: string; expires: number }>();

export async function registerUi(app: FastifyInstance, opts: UiOpts): Promise<void> {
  const { cfg, pool, kc } = opts;

  async function requireSession(
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<SessionVal | null> {
    const session = getSession(app, req);
    if (!session) {
      reply.redirect('/auth/login');
      return null;
    }
    return session;
  }

  app.get('/', async (req, reply) => {
    const session = await requireSession(req, reply);
    if (!session) return;
    const counts = await pool.query(
      `SELECT
         (SELECT count(*) FROM accounts WHERE user_id = $1) AS accounts,
         (SELECT count(*) FROM app_registrations WHERE owner_user_id = $1 AND status = 'active') AS apps,
         (SELECT count(*) FROM installations WHERE owner_user_id = $1 AND status = 'active') AS installations`,
      [session.userId],
    );
    const c = counts.rows[0] as Row;
    const body = `
<div class="card"><h2>My profile</h2>
<p><strong>${esc(session.name ?? '')}</strong> · ${esc(session.email)}</p>
<p class="muted">user_id: <code class="scope">${esc(session.userId)}</code></p></div>
<div class="card"><h2>Overview</h2>
<p>Demo accounts: <strong>${esc(c.accounts)}</strong> ·
Active my-apps: <strong>${esc(c.apps)}</strong> ·
Active integrator connections: <strong>${esc(c.installations)}</strong></p>
<p><a class="btn" href="/my-apps/new">Register an app</a>
<a class="btn secondary" href="/my-apps">My Apps</a>
<a class="btn secondary" href="/connected">Connected Apps</a></p></div>`;
    return html(reply, layout('Dashboard', body, session));
  });

  app.get('/my-apps', async (req, reply) => {
    const session = await requireSession(req, reply);
    if (!session) return;
    const { rows } = await pool.query(
      `SELECT id, client_id, client_uuid, name, scopes, status, created_at, revoked_at
       FROM app_registrations WHERE owner_user_id = $1 ORDER BY created_at DESC`,
      [session.userId],
    );
    const bodyRows = (rows as Row[])
      .map((r) => {
        const revoke =
          r.status === 'active'
            ? `<form class="inline" method="POST" action="/my-apps/${esc(r.id)}/revoke"><button type="submit">Revoke</button></form>`
            : '';
        return `<tr><td><strong>${esc(r.name)}</strong><br><code class="scope">${esc(r.client_id)}</code></td>
        <td>${scopeBadges(r.scopes as string[])}</td>
        <td><span class="badge ${esc(r.status)}">${esc(r.status)}</span></td>
        <td>${fmtDate(r.created_at)}</td><td>${revoke}</td></tr>`;
      })
      .join('');
    const body = `<div class="card"><p><a class="btn" href="/my-apps/new">Register a new app</a></p>
<table><thead><tr><th>App</th><th>Scopes</th><th>Status</th><th>Created</th><th></th></tr></thead>
<tbody>${bodyRows || '<tr><td colspan="5" class="muted">No apps yet.</td></tr>'}</tbody></table></div>`;
    return html(reply, layout('My Apps', body, session));
  });

  app.get('/my-apps/new', async (req, reply) => {
    const session = await requireSession(req, reply);
    if (!session) return;
    const body = `<div class="card">
<form method="POST" action="/my-apps">
<p><label><strong>App name</strong><br>
<input name="name" type="text" required maxlength="120" style="width:320px;padding:8px"></label></p>
<fieldset style="border:0;padding:0;margin:0"><legend><strong>Which APIs may this app access?</strong></legend>
${scopeCheckboxes()}
</fieldset>
<p><button type="submit">Register app</button></p>
</form></div>`;
    return html(reply, layout('Register app', body, session));
  });

  app.post('/my-apps', async (req, reply) => {
    const session = await requireSession(req, reply);
    if (!session) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    const rawScopes = Array.isArray(b.scopes) ? b.scopes : b.scopes ? [b.scopes] : [];
    const scopes = rawScopes.filter(
      (s): s is string => typeof s === 'string' && isApiScope(s),
    );
    if (!name) return html(reply, errorPage('Register app', 'An app name is required.', session), 400);
    if (scopes.length === 0) {
      return html(reply, errorPage('Register app', 'Select at least one API scope.', session), 400);
    }
    const registryId = randomUUID();
    const clientId = `user-app-${registryId}`;
    const credVal = randomBytes(32).toString('base64url');
    let created: { uuid: string; clientId: string; cred: string };
    try {
      created = await kc.createDynamicClient({
        clientId,
        scopes,
        cred: credVal,
        mappers: dynamicMappers({
          ownerUserId: session.userId,
          ownerEmail: session.email,
          extraClaim: 'app_id',
          extraValue: registryId,
        }),
      });
    } catch (e) {
      req.log.error(e);
      return html(reply, errorPage('Register app', 'Identity provider client creation failed.', session), 502);
    }
    try {
      await pool.query(
        `INSERT INTO app_registrations(id, client_uuid, client_id, owner_user_id, owner_email, name, scopes, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'active')`,
        [registryId, created.uuid, created.clientId, session.userId, session.email, name, scopes],
      );
    } catch (e) {
      // Orphan cleanup (design §5): never leave a usable credential that is not recorded.
      await kc.disableClientByClientId(created.clientId).catch(() => undefined);
      await kc.deleteClient(created.uuid).catch(() => undefined);
      req.log.error(e);
      return html(reply, errorPage('Register app', 'Recording the app failed; the orphan client was removed.', session), 500);
    }
    pendingCreds.set(registryId, {
      cred: created.cred,
      ownerUserId: session.userId,
      expires: Date.now() + 5 * 60 * 1000,
    });
    await writeAuditSafe(pool, {
      actorType: 'user',
      actorClientId: cfg.coreClientId,
      onBehalfOfUserId: session.userId,
      onBehalfOfEmail: session.email,
      action: 'POST /my-apps',
      scopeUsed: scopes.join(' '),
      outcome: 'success',
      detail: { app_id: registryId, client_id: created.clientId },
    });
    reply.header('cache-control', 'no-store');
    return reply.redirect(`/my-apps/${registryId}/created`);
  });

  app.get('/my-apps/:id/created', async (req, reply) => {
    const session = await requireSession(req, reply);
    if (!session) return;
    reply.header('cache-control', 'no-store');
    const id = (req.params as { id: string }).id;
    const pending = pendingCreds.get(id);
    if (!pending) {
      return html(
        reply,
        layout(
          'App created',
          `<div class="err">This credential was already shown (or has expired). It is only ever displayed once — revoke and re-register the app to issue a new one.</div><p><a class="btn secondary" href="/my-apps">My Apps</a></p>`,
          session,
        ),
        404,
      );
    }
    pendingCreds.delete(id);
    if (pending.ownerUserId !== session.userId || pending.expires < Date.now()) {
      return html(reply, errorPage('App created', 'This credential is not available.', session), 404);
    }
    const { rows } = await pool.query(
      `SELECT id, client_id, name, scopes FROM app_registrations WHERE id = $1 AND owner_user_id = $2`,
      [id, session.userId],
    );
    const r = rows[0] as Row | undefined;
    if (!r) return html(reply, errorPage('App created', 'App not found.', session), 404);
    const body = `<div class="card">
<div class="ok">App <strong>${esc(r.name)}</strong> registered. Copy this credential now — it is shown only once.</div>
<p>client_id</p><div class="cred">${esc(r.client_id)}</div>
<p>client credential (once)</p><div class="cred">${esc(pending.cred)}</div>
<p class="muted">Scopes: ${scopeBadges(r.scopes as string[])}</p>
<p><a class="btn secondary" href="/my-apps">My Apps</a></p></div>`;
    return html(reply, layout('App created — save your credential', body, session));
  });

  app.post('/my-apps/:id/revoke', async (req, reply) => {
    const session = await requireSession(req, reply);
    if (!session) return;
    const id = (req.params as { id: string }).id;
    const { rows } = await pool.query(
      `SELECT id, client_id, client_uuid, status FROM app_registrations WHERE id = $1 AND owner_user_id = $2`,
      [id, session.userId],
    );
    const r = rows[0] as Row | undefined;
    if (!r) return html(reply, errorPage('Revoke app', 'App not found.', session), 404);
    if (r.status === 'active') {
      await kc.disableClientByClientId(String(r.client_id)).catch((e) => req.log.error(e));
      await pool.query(
        `UPDATE app_registrations SET status = 'revoked', revoked_at = now() WHERE id = $1 AND status = 'active'`,
        [id],
      );
      await writeAuditSafe(pool, {
        actorType: 'user',
        actorClientId: cfg.coreClientId,
        onBehalfOfUserId: session.userId,
        onBehalfOfEmail: session.email,
        action: 'POST /my-apps/:id/revoke',
        scopeUsed: null,
        outcome: 'success',
        detail: { app_id: id, client_id: r.client_id },
      });
    }
    return reply.redirect('/my-apps');
  });

  app.get('/connected', async (req, reply) => {
    const session = await requireSession(req, reply);
    if (!session) return;
    const inst = await pool.query(
      `SELECT id, client_id, scopes, status, delegated_client_id, created_at FROM installations
       WHERE owner_user_id = $1 ORDER BY created_at DESC`,
      [session.userId],
    );
    const cons = await pool.query(
      `SELECT id, client_id, scopes, status, installation_id, created_at, revoked_at FROM consent_records
       WHERE user_id = $1 ORDER BY created_at DESC`,
      [session.userId],
    );
    const instRows = (inst.rows as Row[])
      .map((r) => {
        const revoke =
          r.status === 'active'
            ? `<form class="inline" method="POST" action="/connected/${esc(r.id)}/revoke"><button type="submit">Revoke</button></form>`
            : '';
        return `<tr><td><code class="scope">${esc(r.client_id)}</code><br><span class="muted">via ${esc(r.delegated_client_id)}</span></td>
        <td>${scopeBadges(r.scopes as string[])}</td>
        <td><span class="badge ${esc(r.status)}">${esc(r.status)}</span></td>
        <td>${fmtDate(r.created_at)}</td><td>${revoke}</td></tr>`;
      })
      .join('');
    const consRows = (cons.rows as Row[])
      .map((r) => `<tr><td><code class="scope">${esc(r.client_id)}</code></td>
        <td>${scopeBadges(r.scopes as string[])}</td>
        <td><span class="badge ${esc(r.status)}">${esc(r.status)}</span></td>
        <td>${fmtDate(r.created_at)}</td></tr>`)
      .join('');
    const body = `<div class="card"><h2>Integrator installations</h2>
<table><thead><tr><th>Installation</th><th>Scopes</th><th>Status</th><th>Created</th><th></th></tr></thead>
<tbody>${instRows || '<tr><td colspan="5" class="muted">No integrator connections yet.</td></tr>'}</tbody></table></div>
<div class="card"><h2>Delegated consents</h2>
<table><thead><tr><th>Client</th><th>Scopes</th><th>Status</th><th>Created</th></tr></thead>
<tbody>${consRows || '<tr><td colspan="4" class="muted">No consents recorded.</td></tr>'}</tbody></table></div>`;
    return html(reply, layout('Connected Apps', body, session));
  });

  app.post('/connected/:installationId/revoke', async (req, reply) => {
    const session = await requireSession(req, reply);
    if (!session) return;
    const installationId = (req.params as { installationId: string }).installationId;
    const { rows } = await pool.query(
      `SELECT id, client_id, status FROM installations WHERE id = $1 AND owner_user_id = $2`,
      [installationId, session.userId],
    );
    const r = rows[0] as Row | undefined;
    if (!r) return html(reply, errorPage('Revoke connection', 'Installation not found.', session), 404);
    // Cascade (design §9): disable installation client -> delete delegated consent -> mark rows revoked.
    await kc.disableClientByClientId(String(r.client_id)).catch((e) => req.log.error(e));
    await kc
      .deleteConsent(session.userId, cfg.integratorClientId)
      .catch((e) => req.log.error(e));
    await pool.query(
      `UPDATE installations SET status = 'revoked', revoked_at = now() WHERE id = $1 AND status = 'active'`,
      [installationId],
    );
    await pool.query(
      `UPDATE consent_records SET status = 'revoked', revoked_at = now()
       WHERE installation_id = $1 AND status = 'active'`,
      [installationId],
    );
    await writeAuditSafe(pool, {
      actorType: 'user',
      actorClientId: cfg.coreClientId,
      onBehalfOfUserId: session.userId,
      onBehalfOfEmail: session.email,
      action: 'POST /connected/:installationId/revoke',
      scopeUsed: null,
      outcome: 'success',
      detail: { installation_id: installationId, client_id: r.client_id },
    });
    return reply.redirect('/connected');
  });

  app.get('/audit', async (req, reply) => {
    const session = await requireSession(req, reply);
    if (!session) return;
    const { rows } = await pool.query(
      `SELECT ts, actor_type, actor_client_id, on_behalf_of_email, action, scope_used, outcome
       FROM audit_log
       WHERE on_behalf_of_user_id = $1 OR actor_client_id = ANY(
         SELECT client_id FROM app_registrations WHERE owner_user_id = $1
         UNION SELECT client_id FROM installations WHERE owner_user_id = $1)
       ORDER BY ts DESC LIMIT 100`,
      [session.userId],
    );
    const bodyRows = (rows as Row[])
      .map((r) => `<tr><td>${fmtDate(r.ts)}</td><td>${esc(r.actor_type)}<br><code class="scope">${esc(r.actor_client_id ?? '')}</code></td>
        <td>${esc(r.on_behalf_of_email ?? '')}</td><td>${esc(r.action)}</td>
        <td>${esc(r.scope_used ?? '')}</td><td>${esc(r.outcome)}</td></tr>`)
      .join('');
    const body = `<div class="card">
<table><thead><tr><th>Time</th><th>Actor</th><th>On behalf of</th><th>Action</th><th>Scope</th><th>Outcome</th></tr></thead>
<tbody>${bodyRows || '<tr><td colspan="6" class="muted">No audit rows for your account yet.</td></tr>'}</tbody></table></div>`;
    return html(reply, layout('Audit Log', body, session));
  });
}
