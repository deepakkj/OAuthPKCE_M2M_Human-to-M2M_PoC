import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppConfig } from '../config.js';
import { esc, errorPage, layout, scopeCheckboxes } from '../lib/html.js';
import { isApiScope, SCOPE_LABELS } from '../lib/scopes.js';

interface PickerOpts {
  cfg: AppConfig;
}

interface PickerParams {
  client_id?: string;
  redirect_uri?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  state?: string;
  nonce?: string;
}

function html(reply: FastifyReply, body: string, status = 200) {
  return reply.code(status).type('text/html; charset=utf-8').send(body);
}

/**
 * Server-side picker validation (design §8.1 step 2): never redirect to an
 * unvalidated redirect_uri; only forward scopes from the fixed catalog.
 * Returns an error string, or null when valid.
 */
export function validatePickerParams(cfg: AppConfig, p: PickerParams): string | null {
  if (!p.client_id || p.client_id !== cfg.integratorClientId) {
    return 'Unknown or missing client_id. This connection request was rejected.';
  }
  if (!p.redirect_uri || p.redirect_uri !== cfg.integratorRedirectUri) {
    return 'The redirect_uri does not match the registered integrator callback. Rejected.';
  }
  if (!p.code_challenge_method || p.code_challenge_method !== 'S256') {
    return 'PKCE with method S256 is required. Rejected.';
  }
  if (!p.code_challenge) return 'Missing code_challenge. Rejected.';
  if (!p.state) return 'Missing state. Rejected.';
  return null;
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`;
}

function renderPicker(p: PickerParams, selected: string[] = [], message?: string): string {
  const body = `
${message ? `<div class="err">${esc(message)}</div>` : ''}
<div class="card">
  <p>The integrator <strong>${esc(p.client_id ?? '')}</strong> is asking to connect to your Core account.
  Choose which of your Core APIs it may access. You can revoke this at any time in
  <a href="/connected">Connected Apps</a>.</p>
  <form method="POST" action="/connect/integrator">
    ${hidden('client_id', p.client_id ?? '')}
    ${hidden('redirect_uri', p.redirect_uri ?? '')}
    ${hidden('code_challenge', p.code_challenge ?? '')}
    ${hidden('code_challenge_method', p.code_challenge_method ?? '')}
    ${hidden('state', p.state ?? '')}
    ${hidden('nonce', p.nonce ?? '')}
    <fieldset style="border:0;padding:0;margin:0">
      <legend><strong>Your APIs</strong></legend>
      ${scopeCheckboxes(selected)}
    </fieldset>
    <p class="muted">Setup permissions (not optional, requested by the integrator):
      <span class="badge">${esc(SCOPE_LABELS['installations:write'] ?? '')}</span> <code class="scope">installations:write</code>
      <span class="badge">${esc(SCOPE_LABELS['offline_access'] ?? '')}</span> <code class="scope">offline_access</code></p>
    <p><button type="submit">Continue to sign-in and consent</button></p>
  </form>
</div>`;
  return layout('Connect an integrator', body, null);
}

/** Scope picker (design §8.1) — reachable while logged out; Continue goes to Keycloak login/consent. */
export async function registerPicker(app: FastifyInstance, opts: PickerOpts): Promise<void> {
  const { cfg } = opts;

  app.get('/connect/integrator', async (req, reply) => {
    const p = req.query as PickerParams;
    const err = validatePickerParams(cfg, p);
    if (err) {
      return html(reply, errorPage('Connection rejected', err), 400);
    }
    return html(reply, renderPicker(p));
  });

  app.post('/connect/integrator', async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const p: PickerParams = {
      client_id: typeof b.client_id === 'string' ? b.client_id : undefined,
      redirect_uri: typeof b.redirect_uri === 'string' ? b.redirect_uri : undefined,
      code_challenge: typeof b.code_challenge === 'string' ? b.code_challenge : undefined,
      code_challenge_method:
        typeof b.code_challenge_method === 'string' ? b.code_challenge_method : undefined,
      state: typeof b.state === 'string' ? b.state : undefined,
      nonce: typeof b.nonce === 'string' ? b.nonce : undefined,
    };
    const err = validatePickerParams(cfg, p);
    if (err) {
      return html(reply, errorPage('Connection rejected', err), 400);
    }
    const rawScopes = b.scopes;
    const list = Array.isArray(rawScopes) ? rawScopes : rawScopes ? [rawScopes] : [];
    const selected = list.filter(
      (s): s is string => typeof s === 'string' && isApiScope(s),
    );
    if (selected.length === 0) {
      return html(
        reply,
        renderPicker(p, [], 'Select at least one API to continue.'),
        400,
      );
    }
    const scopeParam = ['openid', 'profile', 'email', ...selected, 'installations:write', 'offline_access'].join(' ');
    const params = new URLSearchParams({
      client_id: cfg.integratorClientId,
      response_type: 'code',
      scope: scopeParam,
      code_challenge: p.code_challenge ?? '',
      code_challenge_method: 'S256',
      state: p.state ?? '',
      redirect_uri: cfg.integratorRedirectUri,
    });
    if (p.nonce) params.set('nonce', p.nonce);
    return reply.redirect(`${cfg.issuer}/protocol/openid-connect/auth?${params.toString()}`);
  });
}
