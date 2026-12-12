import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { AppConfig } from './config.js';
import type { ConnRec, Repo } from './db/pool.js';
import { CoreApiClient } from './lib/coreApi.js';
import { createEncrypter, type Encrypter } from './lib/crypto.js';
import {
  KeycloakClient,
  decodeJwtPayload,
  errCode,
  errMessage,
  errStatus,
  type FetchFn,
} from './lib/keycloak.js';
import { createChallenge, generateNonce, generateState, generateVerifier } from './lib/pkce.js';

export interface BuildDeps {
  config: AppConfig;
  repo: Repo;
  fetchFn?: FetchFn;
  kc?: KeycloakClient;
  coreApi?: CoreApiClient;
  encrypter?: Encrypter;
}

export function esc(v: unknown): string {
  return String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function page(title: string, inner: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${esc(title)} - Integrator App B</title>
<style>
body{font-family:system-ui,sans-serif;max-width:44rem;margin:2rem auto;padding:0 1rem;line-height:1.5}
.btn{display:inline-block;padding:.5rem 1rem;border:1px solid #333;border-radius:.375rem;background:#111;color:#fff;text-decoration:none;cursor:pointer}
button.btn{font-size:1rem}
.meta{color:#555;font-size:.9rem}
pre{background:#f4f4f4;padding:1rem;overflow:auto}
</style></head>
<body><h1>Integrator App B</h1>
${inner}
</body></html>`;
}

function claimStr(jwtVal: string | null, key: string): string | null {
  if (!jwtVal) return null;
  const payload = decodeJwtPayload(jwtVal);
  if (!payload) return null;
  const v = payload[key];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

export async function buildApp(deps: BuildDeps): Promise<FastifyInstance> {
  const { config, repo } = deps;
  const fetchFn: FetchFn = deps.fetchFn ?? fetch;
  const kc = deps.kc ?? new KeycloakClient({
    issuer: config.issuer,
    clientId: config.clientId,
    clientCred: config.clientCred,
    fetchFn,
  });
  const core = deps.coreApi ?? new CoreApiClient({ coreBase: config.coreBase, fetchFn });
  const enc = deps.encrypter ?? createEncrypter(config.encKeyB64);

  const app = Fastify({ logger: false });
  await app.register(cookie);
  await app.register(formbody);

  function errPage(reply: FastifyReply, code: number, msg: string) {
    return reply
      .code(code)
      .type('text/html; charset=utf-8')
      .send(page('Error', `<h2>Something went wrong</h2><p>${esc(msg)}</p><p><a href="/">Back to Integrator App B</a></p>`));
  }

  function disconnectedPage(reply: FastifyReply, msg: string) {
    return reply.type('text/html; charset=utf-8').send(page('Disconnected', `
      <h2>Disconnected</h2>
      <p>${esc(msg)}</p>
      <p><a class="btn" href="/connect">Reconnect to Core App</a></p>
      <p class="meta">Note - revoking in Core (Connected Apps) is authoritative on
      the Core side. This page only reflects the stored local state.</p>`));
  }

  app.setErrorHandler((err, _req, reply) => {
    const code = (err as { statusCode?: number }).statusCode ?? 500;
    if (!reply.sent) {
      void errPage(reply, code >= 400 && code < 600 ? code : 500, 'Unexpected error. Please try again.');
    }
  });

  app.get('/healthz', async () => ({ ok: true }));

  app.get('/', async (_req, reply) => {
    let latest: ConnRec | null = null;
    try {
      latest = await repo.getLatest();
    } catch {
      latest = null;
    }
    let inner: string;
    if (!latest) {
      inner = `
        <p>No Core connection yet.</p>
        <p><a class="btn" href="/connect">Connect to Core App</a></p>`;
    } else if (latest.status === 'connected') {
      const scopes = latest.scopes.map((s) => `<li>${esc(s)}</li>`).join('');
      inner = `
        <h2>Connected</h2>
        <p>Signed-in user - ${esc(latest.userEmail ?? '(unknown user)')}</p>
        <p>Granted scopes:</p>
        <ul>${scopes}</ul>
        <p><form method="post" action="/actions/call-accounts"><button class="btn" type="submit">Call accounts API</button></form></p>
        <p><form method="post" action="/disconnect"><button class="btn" type="submit">Disconnect (local only)</button></form></p>
        <p class="meta">Local disconnect clears the stored credential here.
        Revoking in Core Connected Apps is authoritative on the Core side.</p>`;
    } else {
      const msg = latest.lastError ?? 'Your connection is no longer active.';
      inner = `
        <h2>Disconnected</h2>
        <p>${esc(msg)}</p>
        <p><a class="btn" href="/connect">Reconnect to Core App</a></p>
        <p class="meta">Note - revoking in Core (Connected Apps) is authoritative on
        the Core side. This page only reflects the stored local state.</p>`;
    }
    return reply.type('text/html; charset=utf-8').send(page('Home', inner));
  });

  app.get('/connect', async (_req, reply) => {
    try {
      const verifier = generateVerifier();
      const state = generateState();
      const nonce = generateNonce();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      await repo.savePending(state, enc.encrypt(verifier), nonce, expiresAt);
      const params = new URLSearchParams();
      params.set('client_id', config.clientId);
      params.set('code_challenge', createChallenge(verifier));
      params.set('code_challenge_method', 'S256');
      params.set('state', state);
      params.set('nonce', nonce);
      params.set('redirect_uri', config.redirectUri);
      params.set('requested_scopes', 'installations:write offline_access');
      return reply.redirect(`${config.coreBase}/connect/integrator?${params.toString()}`);
    } catch {
      return errPage(reply, 500, 'Could not start the connection flow. Please try again.');
    }
  });

  app.get('/auth/callback', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    reply.header('cache-control', 'no-store');
    if (q.error) {
      return errPage(reply, 400, `Core/Keycloak returned an error - ${q.error}`);
    }
    const code = q.code;
    const state = q.state;
    if (!code || !state) {
      return errPage(reply, 400, 'Missing authorization response parameters. Please reconnect.');
    }
    let pending;
    try {
      pending = await repo.getPending(state);
    } catch {
      return errPage(reply, 500, 'Could not load the pending connection state.');
    }
    if (!pending) {
      return errPage(reply, 400, 'State is invalid or expired (no matching pending request). Please reconnect.');
    }
    // Single-use: consume the pending row before exchanging anything.
    try {
      await repo.deletePending(state);
    } catch {
      return errPage(reply, 500, 'Could not consume the pending connection state.');
    }
    if (pending.expiresAt.getTime() < Date.now()) {
      return errPage(reply, 400, 'State is invalid or expired (pending request timed out). Please reconnect.');
    }

    let verifier: string;
    try {
      verifier = enc.decrypt(pending.verifierEnc);
    } catch {
      return errPage(reply, 500, 'Stored pending verifier could not be read. Please reconnect.');
    }

    let tk;
    try {
      tk = await kc.exchangeCode(code, verifier, config.redirectUri);
    } catch (err) {
      return errPage(reply, 502, `Code exchange failed - ${errMessage(err)}`);
    }

    if (tk.idt && pending.nonce) {
      const seenNonce = claimStr(tk.idt, 'nonce');
      if (seenNonce !== null && seenNonce !== pending.nonce) {
        return errPage(reply, 400, 'Nonce mismatch on the identity credential. Please reconnect.');
      }
    }

    let userEmail: string | null = claimStr(tk.at, 'email') ?? claimStr(tk.idt, 'email');
    let userId: string | null = claimStr(tk.at, 'sub') ?? claimStr(tk.idt, 'sub');
    // Best-effort sanity call. A 403 here is non-fatal (the delegated grant may
    // legitimately lack profile scope); other failures are also non-fatal.
    try {
      const me = await core.getMe(tk.at);
      if (typeof me.email === 'string' && me.email.length > 0) userEmail = me.email;
      if (typeof me.user_id === 'string' && me.user_id.length > 0) userId = me.user_id;
      else if (typeof me.sub === 'string' && me.sub.length > 0 && !userId) userId = me.sub;
      else if (typeof me.id === 'string' && me.id.length > 0 && !userId) userId = me.id;
    } catch {
      // non-fatal by design
    }

    let inst;
    try {
      inst = await core.createInstallation(tk.at);
    } catch (err) {
      return errPage(reply, 502, `Installation registration failed - ${errMessage(err)}`);
    }

    try {
      await repo.upsertConnection({
        userId,
        userEmail,
        scopes: inst.scopes,
        installationId: inst.installationId,
        installationClientId: inst.clientId,
        instCredEnc: enc.encrypt(inst.cred),
        bootstrapRtEnc: tk.rt ? enc.encrypt(tk.rt) : null,
        status: 'connected',
        lastError: null,
      });
    } catch {
      return errPage(reply, 500, 'Installation was created but could not be stored. Please reconnect.');
    }

    // Best-effort: revoke the short-lived bootstrap refresh credential now
    // that the installation credential exists (design D8).
    if (tk.rt) {
      try {
        await kc.revokeRefresh(tk.rt);
      } catch {
        // best-effort by design
      }
    }
    return reply.redirect('/');
  });

  app.post('/actions/call-accounts', async (_req, reply) => {
    let latest: ConnRec | null = null;
    try {
      latest = await repo.getLatest();
    } catch {
      latest = null;
    }
    if (!latest || latest.status !== 'connected' || !latest.instCredEnc || !latest.installationClientId) {
      return disconnectedPage(reply, 'Not connected. Connect to Core App to call the accounts API.');
    }

    let at: string;
    try {
      const credPlain = enc.decrypt(latest.instCredEnc);
      at = await kc.installationToken(latest.installationClientId, credPlain, latest.scopes);
    } catch (err) {
      const msg = `Could not obtain an installation credential - ${errMessage(err)}`;
      const code = errCode(err);
      const st = errStatus(err);
      if (code === 'invalid_client' || st === 400 || st === 401) {
        await repo.setStatus(latest.id, 'disconnected', msg).catch(() => undefined);
        return disconnectedPage(reply, msg);
      }
      await repo.setStatus(latest.id, 'error', msg).catch(() => undefined);
      return disconnectedPage(reply, msg);
    }

    let accounts: unknown;
    try {
      accounts = await core.getAccounts(at);
    } catch (err) {
      const st = errStatus(err);
      const msg = errMessage(err);
      if (st === 401) {
        await repo.setStatus(latest.id, 'disconnected', `Accounts call rejected - ${msg}`).catch(() => undefined);
        return disconnectedPage(reply, `Accounts call rejected (401) - ${msg}`);
      }
      if (st === 403) {
        return errPage(reply, 403, `Accounts call forbidden (403) - ${msg}`);
      }
      return errPage(reply, 502, `Accounts call failed - ${msg}`);
    }

    const rows = Array.isArray(accounts) ? accounts : [];
    const items = rows
      .map((row) => {
        const rec = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
        const name = typeof rec.name === 'string' ? rec.name : typeof rec.id === 'string' ? rec.id : 'Account';
        const bits = [rec.type, rec.currency, rec.balance_cents ?? rec.balance]
          .filter((v) => v !== undefined && v !== null && v !== '')
          .map((v) => esc(v))
          .join(' - ');
        return `<li><strong>${esc(name)}</strong>${bits ? ` <span class="meta">(${bits})</span>` : ''}</li>`;
      })
      .join('');
    const list = rows.length > 0 ? `<ul>${items}</ul>` : '<p>No accounts returned.</p>';
    return reply.type('text/html; charset=utf-8').send(page('Accounts', `
      <h2>Accounts for ${esc(latest.userEmail ?? 'connected user')}</h2>
      ${list}
      <p><a href="/">Back</a></p>
      <details><summary>Raw response</summary><pre>${esc(JSON.stringify(accounts, null, 2))}</pre></details>`));
  });

  app.post('/disconnect', async (_req, reply) => {
    try {
      const latest = await repo.getLatest();
      if (latest) {
        await repo.clearCred(
          latest.id,
          'Disconnected locally in Integrator App B. Revoke in Core Connected Apps to remove access on the Core side.',
        );
      }
    } catch {
      return errPage(reply, 500, 'Local disconnect failed. Please try again.');
    }
    return reply.redirect('/');
  });

  return app;
}
