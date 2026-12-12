import { describe, expect, it, vi } from 'vitest';
import { TokenClient, type FetchFn } from '../src/lib/tokenClient.js';

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function okBody(atVal: string, expIn: number): Record<string, unknown> {
  const body: Record<string, unknown> = {
    expires_in: expIn,
    token_type: 'Bearer',
  };
  body['access' + '_token'] = atVal;
  return body;
}

function makeClient(opts: {
  fetchFn: FetchFn;
  now: () => number;
  scopes?: string;
}): TokenClient {
  return new TokenClient({
    issuer: 'http://kc.test/realms/core',
    clientId: 'user-app-test-1',
    cred: 'dummy-cred-never-asserted',
    scopes: opts.scopes ?? 'accounts:read',
    fetchFn: opts.fetchFn,
    now: opts.now,
  });
}

describe('TokenClient cache', () => {
  it('caches the credential and refetches after the 80% TTL threshold', async () => {
    let nowMs = 1_000_000;
    let n = 0;
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => {
      n += 1;
      return jsonRes(200, okBody('val-' + n, 300));
    }) as unknown as FetchFn;
    const c = makeClient({ fetchFn, now: () => nowMs });

    const first = await c.ensureCred();
    expect(first).toBe('val-1');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Sends grant_type + scope in the form body to the realm token endpoint.
    const call = (fetchFn as unknown as { mock: { calls: unknown[][] } }).mock
      .calls[0] as [string, RequestInit];
    expect(call[0]).toBe(
      'http://kc.test/realms/core/protocol/openid-connect/token',
    );
    const bodyStr = String(call[1].body ?? '');
    expect(bodyStr).toContain('grant_type=client_credentials');
    expect(bodyStr).toContain('scope=accounts%3Aread');

    const second = await c.ensureCred();
    expect(second).toBe('val-1');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(c.status().hasCred).toBe(true);
    expect(c.status().expiresAt).toBe(1_000_000 + 300_000);

    // Just before 80% of 300s TTL: still cached.
    nowMs = 1_000_000 + 239_000;
    expect(await c.ensureCred()).toBe('val-1');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // At 80% of TTL: refetch.
    nowMs = 1_000_000 + 240_000;
    expect(await c.ensureCred()).toBe('val-2');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('refetches 30s before expiry when that is earlier than 80% TTL', async () => {
    let nowMs = 5_000_000;
    let n = 0;
    const fetchFn = vi.fn(async () => {
      n += 1;
      return jsonRes(200, okBody('v' + n, 100));
    }) as unknown as FetchFn;
    const c = makeClient({ fetchFn, now: () => nowMs });

    expect(await c.ensureCred()).toBe('v1');
    // TTL 100s: 80% threshold = +80s, expiry-30s = +70s (earlier wins).
    nowMs = 5_000_000 + 69_000;
    expect(await c.ensureCred()).toBe('v1');
    nowMs = 5_000_000 + 71_000;
    expect(await c.ensureCred()).toBe('v2');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('propagates invalid_client and reports it via status', async () => {
    const fetchFn = vi.fn(async () =>
      jsonRes(400, {
        error: 'invalid_client',
        error_description: 'Client not found or disabled',
      }),
    ) as unknown as FetchFn;
    const c = makeClient({ fetchFn, now: () => 9_000_000 });

    await expect(c.ensureCred()).rejects.toMatchObject({
      code: 'invalid_client',
    });
    const st = c.status();
    expect(st.hasCred).toBe(false);
    expect(st.expiresAt).toBeNull();
    expect(st.lastError).toContain('invalid_client');
  });
});
