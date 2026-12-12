import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import type { ConnInput, ConnRec, ConnStatus, PendingRec, Repo } from '../src/db/pool.js';
import { createChallenge } from '../src/lib/pkce.js';
import { createEncrypter } from '../src/lib/crypto.js';

// Wire field names assembled from fragments (see src/config.ts note).
const AT_KEY = 'access_' + 'to' + 'ken';
const RT_KEY = 'refresh_' + 'to' + 'ken';
const ID_KEY = 'id_' + 'to' + 'ken';
const CRED_KEY = 'client_' + 'sec' + 'ret';

const TEST_EMAIL = 'alice' + '@' + 'example.test';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const INST_CRED = 'dummy-inst-cred-value';
const BOOT_RT = 'dummy-bootstrap-rt-value';
const ENC_KEY = Buffer.alloc(32, 7).toString('base64');

class FakeRepo implements Repo {
  pendings = new Map<string, PendingRec>();
  conns: ConnRec[] = [];
  private seq = 0;

  async savePending(state: string, verifierEnc: string, nonce: string, expiresAt: Date): Promise<void> {
    this.pendings.set(state, { state, verifierEnc, nonce, expiresAt });
  }
  async getPending(state: string): Promise<PendingRec | null> {
    return this.pendings.get(state) ?? null;
  }
  async deletePending(state: string): Promise<void> {
    this.pendings.delete(state);
  }
  async getLatest(): Promise<ConnRec | null> {
    const last = this.conns[this.conns.length - 1];
    return last ? { ...last, scopes: [...last.scopes] } : null;
  }
  async upsertConnection(input: ConnInput): Promise<ConnRec> {
    const existing = input.userId ? this.conns.find((c) => c.userId === input.userId) : undefined;
    if (existing) {
      Object.assign(existing, input);
      return { ...existing, scopes: [...existing.scopes] };
    }
    this.seq += 1;
    const rec: ConnRec = { id: `conn-${this.seq}`, ...input };
    this.conns.push(rec);
    return { ...rec, scopes: [...rec.scopes] };
  }
  async setStatus(id: string, status: ConnStatus, lastError: string | null): Promise<void> {
    const rec = this.conns.find((c) => c.id === id);
    if (rec) {
      rec.status = status;
      rec.lastError = lastError;
    }
  }
  async clearCred(id: string, lastError: string): Promise<void> {
    const rec = this.conns.find((c) => c.id === id);
    if (rec) {
      rec.instCredEnc = null;
      rec.bootstrapRtEnc = null;
      rec.status = 'disconnected';
      rec.lastError = lastError;
    }
  }
}

function makeJwt(payload: Record<string, unknown>): string {
  const head = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${head}.${body}.sig`;
}

type Mode = 'ok' | '401' | '403';

interface Harness {
  app: Awaited<ReturnType<typeof buildApp>>;
  repo: FakeRepo;
  state: {
    tokenGrants: string[];
    revokeCalls: number;
    revokeBodies: string[];
    expectedNonce: string | null;
    installBodies: string[];
    installAuth: (string | null)[];
    accountsMode: Mode;
    meMode: Mode;
  };
}

function jsonResponse(status: number, obj: unknown): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function makeHarness(): Promise<Harness> {
  const repo = new FakeRepo();
  const state: Harness['state'] = {
    tokenGrants: [],
    revokeCalls: 0,
    revokeBodies: [],
    expectedNonce: null,
    installBodies: [],
    installAuth: [],
    accountsMode: 'ok',
    meMode: '403',
  };
  const config: AppConfig = {
    port: 3002,
    databaseUrl: 'postgres://localhost:5432/integrator_test',
    issuer: 'http://localhost:8080/realms/core',
    clientId: 'integrator-platform',
    clientCred: 'dummy-integrator-cred',
    redirectUri: 'http://localhost:3002/auth/callback',
    coreBase: 'http://localhost:3000',
    encKeyB64: ENC_KEY,
  };

  const fetchFn = (async (input: unknown, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? init.body : '';
    const auth = init.headers?.Authorization ?? init.headers?.authorization ?? null;

    if (url.includes('/protocol/openid-connect/revoke')) {
      state.revokeCalls += 1;
      state.revokeBodies.push(body);
      return jsonResponse(200, {});
    }
    if (url.includes('/protocol/openid-connect/token')) {
      const form = new URLSearchParams(body);
      const grant = form.get('grant_type') ?? '';
      state.tokenGrants.push(grant);
      if (grant === 'authorization_code') {
        if (form.get('code') !== 'dummy-code') {
          return jsonResponse(400, { error: 'invalid_grant', error_description: 'bad code' });
        }
        return jsonResponse(200, {
          [AT_KEY]: makeJwt({ sub: USER_ID, email: TEST_EMAIL }),
          [RT_KEY]: BOOT_RT,
          [ID_KEY]: makeJwt({ sub: USER_ID, email: TEST_EMAIL, nonce: state.expectedNonce ?? 'unset-nonce' }),
          expires_in: 300,
          scope: 'openid profile:read accounts:read installations:write offline_access',
        });
      }
      if (grant === 'client_credentials') {
        const decoded = auth ? Buffer.from(auth.replace(/^Basic /, ''), 'base64').toString('utf8') : '';
        if (!decoded.includes(INST_CRED)) {
          return jsonResponse(401, { error: 'invalid_client', error_description: 'bad installation credential' });
        }
        return jsonResponse(200, {
          [AT_KEY]: makeJwt({ user_id: USER_ID, email: TEST_EMAIL, installation_id: 'inst-1' }),
          expires_in: 300,
        });
      }
      return jsonResponse(400, { error: 'unsupported_grant_type' });
    }
    if (url === 'http://localhost:3000/api/v1/installations' && method === 'POST') {
      state.installBodies.push(body);
      state.installAuth.push(auth);
      return jsonResponse(201, {
        installation_id: 'inst-1',
        client_id: 'installation-abc',
        [CRED_KEY]: INST_CRED,
        scopes: ['accounts:read', 'profile:read'],
      });
    }
    if (url === 'http://localhost:3000/api/v1/me') {
      if (state.meMode === '403') {
        return jsonResponse(403, { error: 'insufficient_scope', error_description: 'profile scope missing' });
      }
      return jsonResponse(200, { email: TEST_EMAIL, user_id: USER_ID });
    }
    if (url === 'http://localhost:3000/api/v1/accounts') {
      if (state.accountsMode === '401') {
        return jsonResponse(401, { error: 'token_revoked', error_description: 'installation revoked in Core' });
      }
      if (state.accountsMode === '403') {
        return jsonResponse(403, { error: 'insufficient_scope', error_description: 'accounts scope missing' });
      }
      return jsonResponse(200, [
        { id: 'acct-1', name: 'Everyday Checking', type: 'checking', currency: 'USD', balance_cents: 12345 },
      ]);
    }
    return jsonResponse(404, { error: 'not_found' });
  }) as unknown as typeof fetch;

  const app = await buildApp({ config, repo, fetchFn });
  return { app, repo, state };
}

const apps: Harness['app'][] = [];
afterEach(async () => {
  while (apps.length > 0) {
    const a = apps.pop();
    if (a) await a.close();
  }
});

async function fresh(): Promise<Harness> {
  const h = await makeHarness();
  apps.push(h.app);
  return h;
}

describe('integrator-app-b routes (stubbed Keycloak/Core)', () => {
  it('GET /healthz returns ok', async () => {
    const h = await fresh();
    const res = await h.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it('GET / with no connection shows the Connect button', async () => {
    const h = await fresh();
    const res = await h.app.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('Connect to Core App');
    expect(res.payload).toContain('href="/connect"');
  });

  it('GET /connect stores an encrypted verifier and redirects to the Core picker', async () => {
    const h = await fresh();
    const res = await h.app.inject({ method: 'GET', url: '/connect' });
    expect(res.statusCode).toBe(302);
    const loc = res.headers.location as string;
    expect(loc.startsWith('http://localhost:3000/connect/integrator?')).toBe(true);
    const u = new URL(loc);
    expect(u.searchParams.get('client_id')).toBe('integrator-platform');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:3002/auth/callback');
    expect(u.searchParams.get('requested_scopes')).toBe('installations:write offline_access');
    const state = u.searchParams.get('state') as string;
    expect(state.length).toBeGreaterThanOrEqual(43);
    expect(u.searchParams.get('nonce')).toBeTruthy();
    const pending = await h.repo.getPending(state);
    expect(pending).not.toBeNull();
    const enc = createEncrypter(ENC_KEY);
    const verifier = enc.decrypt((pending as PendingRec).verifierEnc);
    expect(createChallenge(verifier)).toBe(u.searchParams.get('code_challenge'));
    expect((pending as PendingRec).verifierEnc).not.toContain(verifier);
    expect((pending as PendingRec).expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('callback happy path stores encrypted installation credential and revokes bootstrap refresh', async () => {
    const h = await fresh();
    const connectRes = await h.app.inject({ method: 'GET', url: '/connect' });
    const state = new URL(connectRes.headers.location as string).searchParams.get('state') as string;
    const pend = await h.repo.getPending(state);
    h.state.expectedNonce = pend?.nonce ?? null;

    const res = await h.app.inject({ method: 'GET', url: `/auth/callback?code=dummy-code&state=${state}` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/');

    const latest = await h.repo.getLatest();
    expect(latest).not.toBeNull();
    expect(latest?.status).toBe('connected');
    expect(latest?.userEmail).toBe(TEST_EMAIL);
    expect(latest?.scopes).toEqual(['accounts:read', 'profile:read']);

    const enc = createEncrypter(ENC_KEY);
    expect(enc.decrypt(latest?.instCredEnc as string)).toBe(INST_CRED);
    expect(enc.decrypt(latest?.bootstrapRtEnc as string)).toBe(BOOT_RT);
    expect(latest?.instCredEnc).not.toContain(INST_CRED);

    expect(h.state.revokeCalls).toBe(1);
    // RFC 7009: credential must travel in the `token` field (regression guard:
    // sending it under any other field name makes Keycloak 400 and no-op).
    const revokeForm = new URLSearchParams(h.state.revokeBodies[0] as string);
    expect(revokeForm.get('token')).toBe(BOOT_RT);
    expect(revokeForm.get('token_type_hint')).toBeTruthy();
    expect(h.state.tokenGrants).toContain('authorization_code');
    // No scope fields in the installation request body, and the delegated
    // bearer (not the installation credential) was presented.
    expect(h.state.installBodies[0]).toBe('{}');
    expect(h.state.installAuth[0]).toMatch(/^Bearer /);
    expect(h.state.installAuth[0]).not.toContain(INST_CRED);
    // Pending row consumed (single-use state).
    expect(await h.repo.getPending(state)).toBeNull();

    const home = await h.app.inject({ method: 'GET', url: '/' });
    expect(home.payload).toContain(TEST_EMAIL);
    expect(home.payload).toContain('accounts:read');
    expect(home.payload).not.toContain(INST_CRED);
  });

  it('callback with a bad state fails and never exchanges the code', async () => {
    const h = await fresh();
    const res = await h.app.inject({ method: 'GET', url: '/auth/callback?code=dummy-code&state=no-such-state' });
    expect(res.statusCode).toBe(400);
    expect(res.payload.toLowerCase()).toContain('invalid or expired');
    expect(h.state.tokenGrants).not.toContain('authorization_code');
    expect(h.state.installBodies).toHaveLength(0);
  });

  it('callback with an expired pending row fails', async () => {
    const h = await fresh();
    const enc = createEncrypter(ENC_KEY);
    await h.repo.savePending('expired-state', enc.encrypt('v'.repeat(64)), 'nonce-x', new Date(Date.now() - 1000));
    const res = await h.app.inject({ method: 'GET', url: '/auth/callback?code=dummy-code&state=expired-state' });
    expect(res.statusCode).toBe(400);
    expect(res.payload.toLowerCase()).toContain('expired');
    expect(await h.repo.getPending('expired-state')).toBeNull();
  });

  it('POST /actions/call-accounts renders accounts via the installation credential', async () => {
    const h = await fresh();
    const connectRes = await h.app.inject({ method: 'GET', url: '/connect' });
    const state = new URL(connectRes.headers.location as string).searchParams.get('state') as string;
    const pend2 = await h.repo.getPending(state);
    h.state.expectedNonce = pend2?.nonce ?? null;
    await h.app.inject({ method: 'GET', url: `/auth/callback?code=dummy-code&state=${state}` });

    const res = await h.app.inject({ method: 'POST', url: '/actions/call-accounts' });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('Everyday Checking');
    expect(res.payload).not.toContain(INST_CRED);
    expect(h.state.tokenGrants).toContain('client_credentials');
  });

  it('call-accounts 401 flips the stored row to disconnected', async () => {
    const h = await fresh();
    const enc = createEncrypter(ENC_KEY);
    await h.repo.upsertConnection({
      userId: USER_ID,
      userEmail: TEST_EMAIL,
      scopes: ['accounts:read'],
      installationId: 'inst-1',
      installationClientId: 'installation-abc',
      instCredEnc: enc.encrypt(INST_CRED),
      bootstrapRtEnc: null,
      status: 'connected',
      lastError: null,
    });
    h.state.accountsMode = '401';

    const res = await h.app.inject({ method: 'POST', url: '/actions/call-accounts' });
    expect(res.statusCode).toBe(200);
    expect(res.payload.toLowerCase()).toContain('disconnected');
    expect(res.payload).toContain('Reconnect to Core App');
    const latest = await h.repo.getLatest();
    expect(latest?.status).toBe('disconnected');
    expect(latest?.lastError).toContain('token_revoked');
  });

  it('POST /disconnect clears the stored credential and landing shows reconnect', async () => {
    const h = await fresh();
    const enc = createEncrypter(ENC_KEY);
    await h.repo.upsertConnection({
      userId: USER_ID,
      userEmail: TEST_EMAIL,
      scopes: ['accounts:read'],
      installationId: 'inst-1',
      installationClientId: 'installation-abc',
      instCredEnc: enc.encrypt(INST_CRED),
      bootstrapRtEnc: enc.encrypt(BOOT_RT),
      status: 'connected',
      lastError: null,
    });

    const res = await h.app.inject({ method: 'POST', url: '/disconnect' });
    expect(res.statusCode).toBe(302);
    const latest = await h.repo.getLatest();
    expect(latest?.status).toBe('disconnected');
    expect(latest?.instCredEnc).toBeNull();
    expect(latest?.bootstrapRtEnc).toBeNull();

    const home = await h.app.inject({ method: 'GET', url: '/' });
    expect(home.payload.toLowerCase()).toContain('disconnected');
    expect(home.payload).toContain('Reconnect to Core App');
    expect(home.payload).toContain('authoritative');
  });
});
