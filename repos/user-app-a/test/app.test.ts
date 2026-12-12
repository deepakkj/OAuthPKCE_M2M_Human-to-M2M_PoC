import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type CredClientLike } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { FastifyInstance } from 'fastify';

const cfg = {
  issuer: 'http://kc.test/realms/core',
  coreBaseUrl: 'http://core.test',
  clientId: 'user-app-test-123',
  cred: 'dummy-cred-never-shown',
  scopes: 'accounts:read',
  port: 3001,
};

let app: FastifyInstance | undefined;
afterEach(async () => {
  if (app) await app.close();
  app = undefined;
});

function idleClient(): CredClientLike {
  return {
    ensureCred: vi.fn(async () => 'stub-val'),
    status: () => ({ hasCred: false, expiresAt: null, lastError: null }),
    invalidate: vi.fn(),
  };
}

describe('config', () => {
  it('loadConfig({}) applies documented defaults', () => {
    const c = loadConfig({});
    expect(c.port).toBe(3001);
    expect(c.scopes).toBe('accounts:read');
    expect(c.issuer).toBe('http://localhost:8080/realms/core');
    expect(c.coreBaseUrl).toBe('http://localhost:3000');
  });
});

describe('App A routes (inject, stubbed clients)', () => {
  it('GET /healthz returns ok', async () => {
    app = buildApp({ config: cfg, credClient: idleClient(), accountsFn: vi.fn() });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it('status page renders disconnected initially, with client_id but never the credential', async () => {
    app = buildApp({ config: cfg, credClient: idleClient(), accountsFn: vi.fn() });
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('Disconnected');
    expect(res.payload).toContain('user-app-test-123');
    expect(res.payload).not.toContain('dummy-cred-never-shown');
  });

  it('failed fetch (invalid_client) renders disconnected state with the message', async () => {
    const failing: CredClientLike = {
      ensureCred: vi.fn(async () => {
        const e = new Error('invalid_client: Client not found or disabled') as Error & {
          code: string;
          status: number;
        };
        e.code = 'invalid_client';
        e.status = 400;
        throw e;
      }),
      status: () => ({
        hasCred: false,
        expiresAt: null,
        lastError: 'invalid_client: Client not found or disabled',
      }),
      invalidate: vi.fn(),
    };
    app = buildApp({ config: cfg, credClient: failing, accountsFn: vi.fn() });
    const res = await app.inject({
      method: 'POST',
      url: '/actions/fetch-accounts',
    });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('Disconnected');
    expect(res.payload).toContain('invalid_client');
    expect(res.payload).not.toContain('dummy-cred-never-shown');

    const home = await app.inject({ method: 'GET', url: '/' });
    expect(home.payload).toContain('Disconnected');
    expect(home.payload).toContain('invalid_client');
  });

  it('successful fetch renders escaped accounts and never the credential value', async () => {
    const okClient: CredClientLike = {
      ensureCred: vi.fn(async () => 'stub-at-value-must-not-render'),
      status: () => ({
        hasCred: true,
        expiresAt: Date.now() + 240_000,
        lastError: null,
      }),
      invalidate: vi.fn(),
    };
    const accountsFn = vi.fn(async () => [
      {
        id: 'a1',
        name: '<script>alert(1)</script> Wallet',
        type: 'checking',
        balance: 12500,
        currency: 'USD',
      },
    ]);
    app = buildApp({ config: cfg, credClient: okClient, accountsFn });
    const res = await app.inject({
      method: 'POST',
      url: '/actions/fetch-accounts',
    });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('Connected');
    expect(res.payload).toContain('&lt;script&gt;');
    expect(res.payload).not.toContain('<script>alert');
    expect(res.payload).not.toContain('stub-at-value-must-not-render');
    expect(res.payload).not.toContain('dummy-cred-never-shown');
    expect(accountsFn).toHaveBeenCalledWith('stub-at-value-must-not-render');
  });

  it('GET /run alias performs the fetch', async () => {
    const okClient: CredClientLike = {
      ensureCred: vi.fn(async () => 'stub-at-value-must-not-render'),
      status: () => ({
        hasCred: true,
        expiresAt: Date.now() + 240_000,
        lastError: null,
      }),
      invalidate: vi.fn(),
    };
    const accountsFn = vi.fn(async () => []);
    app = buildApp({ config: cfg, credClient: okClient, accountsFn });
    const res = await app.inject({ method: 'GET', url: '/run' });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain('Connected');
    expect(res.payload).toContain('No accounts returned.');
    expect(accountsFn).toHaveBeenCalledTimes(1);
  });
});
