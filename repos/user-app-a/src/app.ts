import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import formbody from '@fastify/formbody';
import { defaultConfig, type AppConfig } from './config.js';
import {
  TokenClient,
  type CredStatus,
  type FetchFn,
} from './lib/tokenClient.js';
import { fetchAccounts } from './lib/coreApi.js';
import { StateStore } from './lib/state.js';

export interface CredClientLike {
  ensureCred(): Promise<string>;
  status(): CredStatus;
  invalidate(): void;
}

export type AccountsFn = (atVal: string) => Promise<unknown>;

export interface BuildAppDeps {
  config?: Partial<AppConfig>;
  credClient?: CredClientLike;
  accountsFn?: AccountsFn;
  fetchFn?: FetchFn;
  stateStore?: StateStore;
  logger?: boolean;
}

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function errCodeOf(e: unknown): string | null {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' && c.length > 0 ? c : null;
}

function errStatusOf(e: unknown): number | null {
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : null;
}

function errMsgOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e ?? 'unknown error');
}

function renderAccounts(data: unknown): string {
  if (Array.isArray(data)) {
    if (data.length === 0) return '<p>No accounts returned.</p>';
    const items = data
      .map((row) => {
        if (row && typeof row === 'object') {
          const r = row as Record<string, unknown>;
          const bits = [
            r['name'],
            r['type'],
            r['balance'] !== undefined
              ? String(r['balance']) +
                (r['currency'] ? ' ' + String(r['currency']) : '')
              : '',
            r['id'],
          ]
            .filter((b) => b !== undefined && b !== null && String(b) !== '')
            .map((b) => esc(b));
          return '<li>' + bits.join(' &middot; ') + '</li>';
        }
        return '<li>' + esc(row) + '</li>';
      })
      .join('\n');
    return '<ul>\n' + items + '\n</ul>';
  }
  return '<pre>' + esc(JSON.stringify(data, null, 2)) + '</pre>';
}

function renderPage(cfg: AppConfig, credClient: CredClientLike, store: StateStore): string {
  const outcome = store.snapshot();
  const st = credClient.status();

  let banner: string;
  let bannerNote = '';
  if (outcome.kind === 'ok') {
    banner = 'Connected';
    bannerNote = 'Last call succeeded at ' + esc(outcome.at) + '.';
  } else if (outcome.kind === 'error') {
    banner = 'Disconnected';
    bannerNote =
      'Last call failed at ' +
      esc(outcome.at) +
      (outcome.errCode ? ' (' + esc(outcome.errCode) + ')' : '') +
      ': ' +
      esc(outcome.message);
  } else {
    banner = 'Disconnected';
    bannerNote = 'No successful call yet. Fetch accounts to connect.';
  }

  let credLine: string;
  if (st.hasCred && st.expiresAt !== null) {
    const secsLeft = Math.max(
      0,
      Math.round((st.expiresAt - Date.now()) / 1000),
    );
    credLine =
      'Cached access credential valid until ' +
      esc(new Date(st.expiresAt).toISOString()) +
      ' (~' +
      secsLeft +
      's left). It is refetched before expiry.';
  } else if (st.expiresAt !== null && st.expiresAt <= Date.now()) {
    credLine =
      'Cached access credential expired at ' +
      esc(new Date(st.expiresAt).toISOString()) +
      '. A fresh one will be fetched on the next call.';
  } else {
    credLine = 'No cached access credential yet.';
  }
  const credErrLine = st.lastError
    ? '<p>Last credential fetch error: ' + esc(st.lastError) + '</p>'
    : '';

  let resultBlock = '<p>Nothing fetched yet.</p>';
  if (outcome.kind === 'ok') {
    resultBlock = renderAccounts(outcome.accounts);
  } else if (outcome.kind === 'error') {
    resultBlock =
      '<p>' +
      esc(outcome.message) +
      '</p><p>If the app was revoked in Core, re-register it and paste the new credential into the local env file, then restart this app.</p>';
  }

  const clientDisplay = cfg.clientId ? esc(cfg.clientId) : '(not configured)';

  return (
    '<!doctype html>\n' +
    '<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    '<title>User App A — Case 1 M2M status</title>\n' +
    '<style>body{font-family:system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;line-height:1.5}' +
    '.banner{padding:.75rem 1rem;border-radius:.5rem;background:#f1f5f9}' +
    '.banner.bad{background:#fee2e2}.banner.good{background:#dcfce7}' +
    'code{background:#f1f5f9;padding:.1rem .3rem;border-radius:.25rem}' +
    'button{padding:.5rem 1rem;font-size:1rem;cursor:pointer}</style>\n' +
    '</head>\n<body>\n' +
    '<h1>User App A — Case 1 (machine-to-machine)</h1>\n' +
    '<p>This server-side client fetches machine credentials from Keycloak ' +
    '(client_credentials grant, no human present) and calls the Core REST API ' +
    'with the resulting bearer credential.</p>\n' +
    '<p class="banner ' +
    (banner === 'Connected' ? 'good' : 'bad') +
    '"><strong>' +
    esc(banner) +
    '</strong> — ' +
    bannerNote +
    '</p>\n' +
    '<h2>Configuration</h2>\n<dl>\n' +
    '<dt>Configured client_id</dt><dd><code>' +
    clientDisplay +
    '</code></dd>\n' +
    '<dt>Requested scopes</dt><dd><code>' +
    esc(cfg.scopes) +
    '</code></dd>\n' +
    '<dt>Issuer</dt><dd><code>' +
    esc(cfg.issuer) +
    '</code></dd>\n' +
    '<dt>Core API base URL</dt><dd><code>' +
    esc(cfg.coreBaseUrl) +
    '</code></dd>\n' +
    '</dl>\n' +
    '<p>The client credential itself is never shown on this page.</p>\n' +
    '<h2>Access credential state</h2>\n<p>' +
    credLine +
    '</p>\n' +
    credErrLine +
    '\n<h2>Accounts</h2>\n' +
    resultBlock +
    '\n<form method="post" action="/actions/fetch-accounts">' +
    '<button type="submit">Fetch accounts</button></form>\n' +
    '<p>Fetching ensures a valid credential (refetching before expiry), ' +
    'then calls <code>GET /api/v1/accounts</code> on the Core API.</p>\n' +
    '</body>\n</html>\n'
  );
}

export function buildApp(deps: BuildAppDeps = {}): FastifyInstance {
  const cfg: AppConfig = { ...defaultConfig(), ...(deps.config ?? {}) };
  const store = deps.stateStore ?? new StateStore();
  const credClient: CredClientLike =
    deps.credClient ??
    new TokenClient({
      issuer: cfg.issuer,
      clientId: cfg.clientId,
      cred: cfg.cred,
      scopes: cfg.scopes,
      fetchFn: deps.fetchFn,
    });
  const accountsFn: AccountsFn =
    deps.accountsFn ??
    ((atVal) =>
      fetchAccounts({
        baseUrl: cfg.coreBaseUrl,
        atVal,
        fetchFn: deps.fetchFn,
      }));

  const app = Fastify({ logger: deps.logger ?? false });
  // Browser button forms POST urlencoded bodies; without a parser Fastify 415s.
  void app.register(formbody);

  app.get('/healthz', async () => ({ ok: true }));

  app.get('/', async (_req, reply: FastifyReply) => {
    return reply
      .type('text/html; charset=utf-8')
      .code(200)
      .send(renderPage(cfg, credClient, store));
  });

  async function doFetch(reply: FastifyReply): Promise<FastifyReply> {
    try {
      const atVal = await credClient.ensureCred();
      const data = await accountsFn(atVal);
      store.setOk(data);
    } catch (e) {
      const code = errCodeOf(e);
      const status = errStatusOf(e);
      // A revoked/disabled client (invalid_client from Keycloak) or a 401
      // from the Core API means the cached credential is dead: drop it so
      // the next attempt fetches fresh, and surface a disconnected state.
      if (code === 'invalid_client' || status === 401) {
        credClient.invalidate();
      }
      store.setError(errMsgOf(e), code ?? (status ? 'http_' + status : null));
    }
    return reply
      .type('text/html; charset=utf-8')
      .code(200)
      .send(renderPage(cfg, credClient, store));
  }

  app.post('/actions/fetch-accounts', async (_req, reply: FastifyReply) =>
    doFetch(reply),
  );
  app.get('/run', async (_req, reply: FastifyReply) => doFetch(reply));

  return app;
}
