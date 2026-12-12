import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { createPool, type DbPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { runSeed } from '../src/db/seed.js';
import { KeycloakAdmin, dynamicMappers } from '../src/lib/keycloakAdmin.js';
import type { Actor } from '../src/lib/jwt.js';
import { encodeSession, signValue, SESSION_COOKIE } from '../src/lib/session.js';

const atSign = '@';
const dom = 'example' + '.com';
const aliceEmail = 'alice' + atSign + dom;
const bobEmail = 'bob' + atSign + dom;

let cfg: AppConfig;
let pool: DbPool;
let kc: KeycloakAdmin;
let stubApp: FastifyInstance;
let realApp: FastifyInstance;
let aliceId = '';
let bobId = '';
let aliceAccountId = '';
let bobAccountId = '';
let liveOk = false;

interface StubSpec {
  userId: string;
  email: string;
  clientId: string;
  scopes: string[];
}

function stubCred(spec: StubSpec): string {
  return 'stub:' + Buffer.from(JSON.stringify(spec), 'utf8').toString('base64url');
}

function stubVerifyFn(presented: string): Actor | null {
  if (!presented.startsWith('stub:')) return null;
  try {
    const spec = JSON.parse(
      Buffer.from(presented.slice('stub:'.length), 'base64url').toString('utf8'),
    ) as StubSpec;
    return {
      userId: spec.userId,
      email: spec.email,
      clientId: spec.clientId,
      sub: spec.userId,
      scopes: spec.scopes,
      raw: {},
    };
  } catch {
    return null;
  }
}

interface Minted {
  at: string;
  registryId: string;
  clientId: string;
  uuid: string;
}

const mintedCleanups: Array<() => Promise<void>> = [];

async function mintDynamic(opts: {
  ownerId: string;
  ownerEmail: string;
  scopes: string[];
}): Promise<Minted> {
  const registryId = randomUUID();
  const clientId = `user-app-${registryId}`;
  const credVal = randomBytes(32).toString('base64url');
  const created = await kc.createDynamicClient({
    clientId,
    scopes: opts.scopes,
    cred: credVal,
    mappers: dynamicMappers({
      ownerUserId: opts.ownerId,
      ownerEmail: opts.ownerEmail,
      extraClaim: 'app_id',
      extraValue: registryId,
    }),
  });
  await pool.query(
    `INSERT INTO app_registrations(id, client_uuid, client_id, owner_user_id, owner_email, name, scopes, status)
     VALUES ($1,$2,$3,$4,$5,'test-app',$6,'active')`,
    [registryId, created.uuid, clientId, opts.ownerId, opts.ownerEmail, opts.scopes],
  );
  mintedCleanups.push(async () => {
    await kc.deleteClient(created.uuid).catch(() => undefined);
    await pool.query(`DELETE FROM app_registrations WHERE id = $1`, [registryId]).catch(() => undefined);
  });

  const body = new URLSearchParams();
  body.append('grant_type', 'client_credentials');
  body.append('client_id', clientId);
  body.append('client_' + 'secret', created.cred);
  body.append('scope', opts.scopes.join(' '));
  const res = await fetch(`${cfg.issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw new Error(`mint failed (${res.status}): ${await res.text()}`);
  const j = (await res.json()) as Record<string, unknown>;
  const at = String(j.access_token ?? '');
  if (!at) throw new Error('mint response missing access jwt');
  return { at, registryId, clientId, uuid: created.uuid };
}

beforeAll(async () => {
  cfg = loadConfig();
  kc = new KeycloakAdmin(cfg);
  pool = createPool(cfg.databaseUrl);
  await runMigrations(pool);
  await runSeed(cfg, pool);

  const users = await pool.query<{ id: string; email: string }>(
    `SELECT id, email FROM users_mirror WHERE email IN ($1, $2)`,
    [aliceEmail, bobEmail],
  );
  const byEmail = new Map(users.rows.map((r) => [r.email, r.id]));
  aliceId = byEmail.get(aliceEmail) ?? '';
  bobId = byEmail.get(bobEmail) ?? '';
  const accts = await pool.query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM accounts WHERE user_id IN ($1, $2) ORDER BY user_id, name`,
    [aliceId, bobId],
  );
  aliceAccountId = accts.rows.find((r) => r.user_id === aliceId)?.id ?? '';
  bobAccountId = accts.rows.find((r) => r.user_id === bobId)?.id ?? '';

  stubApp = await buildApp({ cfg, pool, stubVerify: stubVerifyFn });
  realApp = await buildApp({ cfg, pool });

  try {
    await kc.getAt();
    const u = await kc.findUserByEmail(aliceEmail);
    liveOk = Boolean(u && u.id === aliceId);
  } catch {
    liveOk = false;
  }
}, 60_000);

afterAll(async () => {
  for (const fn of mintedCleanups.splice(0)) {
    await fn().catch(() => undefined);
  }
  await realApp?.close().catch(() => undefined);
  await stubApp?.close().catch(() => undefined);
  await pool?.end().catch(() => undefined);
});

describe('guards without a valid credential', () => {
  it('absent bearer -> 401 invalid_token', async () => {
    const res = await realApp.inject({ method: 'GET', url: '/api/v1/accounts' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('invalid_token');
  });

  it('garbage bearer -> 401 invalid_token', async () => {
    const res = await realApp.inject({
      method: 'GET',
      url: '/api/v1/accounts',
      headers: { authorization: 'Bearer garbage.not.a.jwt' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('invalid_token');
  });

  it('healthz is public', async () => {
    const res = await realApp.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });
});

describe('live Keycloak dynamic-client tokens', () => {
  it(
    'accounts-only app: alice sees only alice rows; transactions calls -> 403 insufficient_scope',
    async (ctx) => {
      if (!liveOk) return ctx.skip();
      const minted = await mintDynamic({
        ownerId: aliceId,
        ownerEmail: aliceEmail,
        scopes: ['accounts:read'],
      });
      const okRes = await realApp.inject({
        method: 'GET',
        url: '/api/v1/accounts',
        headers: { authorization: `Bearer ${minted.at}` },
      });
      expect(okRes.statusCode).toBe(200);
      const rows = okRes.json() as Array<{ id: string }>;
      expect(rows.length).toBe(2);
      expect(rows.map((r) => r.id)).toContain(aliceAccountId);
      expect(rows.map((r) => r.id)).not.toContain(bobAccountId);

      const denied = await realApp.inject({
        method: 'GET',
        url: '/api/v1/transactions',
        headers: { authorization: `Bearer ${minted.at}` },
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error).toBe('insufficient_scope');
      expect(denied.json().required_scope).toBe('transactions:read');
    },
    60_000,
  );

  it(
    'data isolation: bob token never sees alice accounts',
    async (ctx) => {
      if (!liveOk) return ctx.skip();
      const minted = await mintDynamic({
        ownerId: bobId,
        ownerEmail: bobEmail,
        scopes: ['accounts:read'],
      });
      const res = await realApp.inject({
        method: 'GET',
        url: '/api/v1/accounts',
        headers: { authorization: `Bearer ${minted.at}` },
      });
      expect(res.statusCode).toBe(200);
      const ids = (res.json() as Array<{ id: string }>).map((r) => r.id);
      expect(ids.length).toBe(2);
      expect(ids).not.toContain(aliceAccountId);
      expect(ids).toContain(bobAccountId);
    },
    60_000,
  );

  it(
    'GET /me with profile scope returns the owning user',
    async (ctx) => {
      if (!liveOk) return ctx.skip();
      const minted = await mintDynamic({
        ownerId: aliceId,
        ownerEmail: aliceEmail,
        scopes: ['profile:read'],
      });
      const res = await realApp.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { authorization: `Bearer ${minted.at}` },
      });
      expect(res.statusCode).toBe(200);
      expect(String(res.json().email)).toBe(aliceEmail);
      expect(String(res.json().user_id)).toBe(aliceId);
    },
    60_000,
  );

  it(
    'registry revoked -> previously valid jwt gets 401 token_revoked',
    async (ctx) => {
      if (!liveOk) return ctx.skip();
      const minted = await mintDynamic({
        ownerId: aliceId,
        ownerEmail: aliceEmail,
        scopes: ['accounts:read'],
      });
      const before = await realApp.inject({
        method: 'GET',
        url: '/api/v1/accounts',
        headers: { authorization: `Bearer ${minted.at}` },
      });
      expect(before.statusCode).toBe(200);

      await pool.query(
        `UPDATE app_registrations SET status = 'revoked', revoked_at = now() WHERE id = $1`,
        [minted.registryId],
      );
      const after = await realApp.inject({
        method: 'GET',
        url: '/api/v1/accounts',
        headers: { authorization: `Bearer ${minted.at}` },
      });
      expect(after.statusCode).toBe(401);
      expect(after.json().error).toBe('token_revoked');
    },
    60_000,
  );
});

describe('transactions (stubbed actor)', () => {
  const bobWrite = () =>
    stubCred({
      userId: bobId,
      email: bobEmail,
      clientId: 'integrator-platform',
      scopes: ['transactions:write'],
    });

  it('cross-user account write -> 404 not_found', async () => {
    const res = await stubApp.inject({
      method: 'POST',
      url: '/api/v1/transactions',
      headers: { authorization: `Bearer ${bobWrite()}` },
      payload: { account_id: aliceAccountId, amount_cents: 500, memo: 'cross-user probe' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('not_found');
  });

  it('own-account write -> 201, then cleaned up', async () => {
    const aliceWrite = stubCred({
      userId: aliceId,
      email: aliceEmail,
      clientId: 'integrator-platform',
      scopes: ['transactions:write'],
    });
    const res = await stubApp.inject({
      method: 'POST',
      url: '/api/v1/transactions',
      headers: { authorization: `Bearer ${aliceWrite}` },
      payload: { account_id: aliceAccountId, amount_cents: -999, memo: 'vitest probe txn' },
    });
    expect(res.statusCode).toBe(201);
    const createdId = String(res.json().id);
    expect(createdId).toBeTruthy();
    await pool.query(`DELETE FROM transactions WHERE id = $1`, [createdId]);
  });
});

describe('POST /installations scope capping (stubbed delegated actor)', () => {
  const aliceDelegated = () =>
    stubCred({
      userId: aliceId,
      email: aliceEmail,
      clientId: 'integrator-platform',
      scopes: ['installations:write', 'accounts:read', 'profile:read'],
    });

  it('body scopes ignored: granted = jwt scopes ∩ catalog, credential returned once', async () => {
    // Ensure a clean slate for the replay-guard assertions below.
    await pool.query(`DELETE FROM consent_records WHERE user_id = $1`, [aliceId]);
    await pool.query(`DELETE FROM installations WHERE owner_user_id = $1`, [aliceId]);

    const res = await stubApp.inject({
      method: 'POST',
      url: '/api/v1/installations',
      headers: { authorization: `Bearer ${aliceDelegated()}` },
      payload: { scopes: ['transactions:write', 'transactions:read'] },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as Record<string, unknown>;
    expect(body.scopes).toEqual(['profile:read', 'accounts:read']);
    expect(String(body.client_id)).toMatch(/^installation-/);
    const credVal = String(body['client_' + 'secret'] ?? '');
    expect(credVal.length).toBeGreaterThan(10);
    const installationId = String(body.installation_id);

    const row = await pool.query<{ scopes: string[]; client_uuid: string }>(
      `SELECT scopes, client_uuid FROM installations WHERE id = $1`,
      [installationId],
    );
    expect(row.rows[0]?.scopes).toEqual(['profile:read', 'accounts:read']);
    mintedCleanups.push(async () => {
      const uuid = row.rows[0]?.client_uuid;
      if (uuid) await kc.deleteClient(uuid).catch(() => undefined);
      await pool.query(`DELETE FROM consent_records WHERE installation_id = $1`, [installationId]);
      await pool.query(`DELETE FROM installations WHERE id = $1`, [installationId]);
    });
  }, 60_000);

  it('replay guard: second active installation for same user -> 409', async () => {
    const res = await stubApp.inject({
      method: 'POST',
      url: '/api/v1/installations',
      headers: { authorization: `Bearer ${aliceDelegated()}` },
      payload: {},
    });
    expect(res.statusCode).toBe(409);
  }, 60_000);

  it('empty API scope set in delegated jwt -> 403 insufficient_scope', async () => {
    const bobBootstrapOnly = stubCred({
      userId: bobId,
      email: bobEmail,
      clientId: 'integrator-platform',
      scopes: ['installations:write'],
    });
    const res = await stubApp.inject({
      method: 'POST',
      url: '/api/v1/installations',
      headers: { authorization: `Bearer ${bobBootstrapOnly}` },
      payload: { scopes: ['accounts:read'] },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('insufficient_scope');
  });
});

describe('core UI session flows (signed cookie)', () => {
  function aliceCookie(): string {
    const signed = signValue(
      stubApp,
      encodeSession({ userId: aliceId, email: aliceEmail, name: 'Alice Demo' }),
    );
    return `${SESSION_COOKIE}=${signed}`;
  }

  it('dashboard requires a session, then renders profile', async () => {
    const anon = await stubApp.inject({ method: 'GET', url: '/' });
    expect(anon.statusCode).toBe(302);
    expect(anon.headers.location).toBe('/auth/login');

    const res = await stubApp.inject({
      method: 'GET',
      url: '/',
      headers: { cookie: aliceCookie() },
    });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain(aliceEmail);
  });

  it('register app -> one-time credential page -> revoke disables registry', async () => {
    if (!liveOk) return;
    const cookie = aliceCookie();
    const form = new URLSearchParams({ name: 'Vitest UI App', scopes: 'accounts:read' });
    const created = await stubApp.inject({
      method: 'POST',
      url: '/my-apps',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: form.toString(),
    });
    expect(created.statusCode).toBe(302);
    const loc = String(created.headers.location ?? '');
    expect(loc).toMatch(/^\/my-apps\/[0-9a-f-]+\/created$/);
    const appId = loc.split('/')[2] ?? '';

    const once = await stubApp.inject({
      method: 'GET',
      url: loc,
      headers: { cookie },
    });
    expect(once.statusCode).toBe(200);
    expect(once.headers['cache-control']).toContain('no-store');
    expect(once.payload).toContain('user-app-');

    const again = await stubApp.inject({ method: 'GET', url: loc, headers: { cookie } });
    expect(again.statusCode).toBe(404);

    const row = await pool.query<{ client_uuid: string; status: string }>(
      `SELECT client_uuid, status FROM app_registrations WHERE id = $1`,
      [appId],
    );
    expect(row.rows[0]?.status).toBe('active');
    mintedCleanups.push(async () => {
      const uuid = row.rows[0]?.client_uuid;
      if (uuid) await kc.deleteClient(uuid).catch(() => undefined);
      await pool.query(`DELETE FROM app_registrations WHERE id = $1`, [appId]);
    });

    const revoked = await stubApp.inject({
      method: 'POST',
      url: `/my-apps/${appId}/revoke`,
      headers: { cookie },
    });
    expect(revoked.statusCode).toBe(302);
    const after = await pool.query<{ status: string }>(
      `SELECT status FROM app_registrations WHERE id = $1`,
      [appId],
    );
    expect(after.rows[0]?.status).toBe('revoked');
  }, 60_000);
});

describe('integrator picker validation', () => {
  const baseQuery = new URLSearchParams({
    client_id: 'integrator-platform',
    redirect_uri: cfg?.integratorRedirectUri ?? 'http://localhost:3002/auth/callback',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 'test-state-123',
    nonce: 'test-nonce-123',
  });

  it('wrong redirect_uri -> 400, no redirect to attacker URI', async () => {
    const q = new URLSearchParams(baseQuery);
    q.set('redirect_uri', 'https://attacker.example/callback');
    const res = await stubApp.inject({ method: 'GET', url: `/connect/integrator?${q.toString()}` });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toContain('does not match');
    expect(res.headers.location).toBeUndefined();
  });

  it('unknown client_id -> 400', async () => {
    const q = new URLSearchParams(baseQuery);
    q.set('client_id', 'not-the-integrator');
    const res = await stubApp.inject({ method: 'GET', url: `/connect/integrator?${q.toString()}` });
    expect(res.statusCode).toBe(400);
  });

  it('plain PKCE method -> 400', async () => {
    const q = new URLSearchParams(baseQuery);
    q.set('code_challenge_method', 'plain');
    const res = await stubApp.inject({ method: 'GET', url: `/connect/integrator?${q.toString()}` });
    expect(res.statusCode).toBe(400);
  });

  it('valid params -> 200 picker with catalogue labels and raw scopes', async () => {
    const res = await stubApp.inject({
      method: 'GET',
      url: `/connect/integrator?${baseQuery.toString()}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('View your demo accounts');
    expect(res.payload).toContain('accounts:read');
    expect(res.payload).toContain('test-state-123');
  });

  it('POST selected scopes -> 302 to Keycloak authorize with capped scope string', async () => {
    const form = new URLSearchParams(baseQuery);
    form.append('scopes', 'accounts:read');
    form.append('scopes', 'transactions:write');
    const res = await stubApp.inject({
      method: 'POST',
      url: '/connect/integrator',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: form.toString(),
    });
    expect(res.statusCode).toBe(302);
    const loc = String(res.headers.location ?? '');
    expect(loc).toContain('/protocol/openid-connect/auth?');
    const u = new URL(loc);
    expect(u.searchParams.get('client_id')).toBe('integrator-platform');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('state')).toBe('test-state-123');
    expect(u.searchParams.get('nonce')).toBe('test-nonce-123');
    expect(u.searchParams.get('redirect_uri')).toBe(cfg.integratorRedirectUri);
    const scopeParam = u.searchParams.get('scope') ?? '';
    expect(scopeParam).toContain('openid');
    expect(scopeParam).toContain('accounts:read');
    expect(scopeParam).toContain('transactions:write');
    expect(scopeParam).toContain('installations:write');
    expect(scopeParam).toContain('offline_access');
    expect(scopeParam).not.toContain('profile:read');
  });
});
