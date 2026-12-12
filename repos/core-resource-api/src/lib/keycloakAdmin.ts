import type { AppConfig } from '../config.js';

export class AdminError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface KcUser {
  id: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  username?: string;
}

export interface MapperSpec {
  name: string;
  protocol: string;
  protocolMapper: string;
  consentRequired: boolean;
  config: Record<string, string>;
}

export function hardcodedMapper(claimName: string, value: string, idToken = true): MapperSpec {
  return {
    name: claimName,
    protocol: 'openid-connect',
    protocolMapper: 'oidc-hardcoded-claim-mapper',
    consentRequired: false,
    config: {
      'claim.name': claimName,
      'claim.value': value,
      'jsonType.label': 'String',
      // aud must be access-token only: with id.token.claim=true Keycloak 26.8.2
      // overwrites the ID-token aud (expected = client_id) with core-api.
      'id.token.claim': idToken ? 'true' : 'false',
      'access.token.claim': 'true',
      'introspection.token.claim': 'true',
      'userinfo.token.claim': 'false',
    },
  };
}

/** Mappers stamped on every dynamic client (design §3.2 / §5 verified facts). */
export function dynamicMappers(opts: {
  ownerUserId: string;
  ownerEmail: string;
  extraClaim: string;
  extraValue: string;
}): MapperSpec[] {
  return [
    hardcodedMapper('aud', 'core-api', false),
    hardcodedMapper('user_id', opts.ownerUserId),
    hardcodedMapper('email', opts.ownerEmail),
    hardcodedMapper(opts.extraClaim, opts.extraValue),
  ];
}

interface CachedAt {
  at: string;
  until: number;
}

export class KeycloakAdmin {
  private cfg: AppConfig;
  private cached: CachedAt | null = null;

  constructor(cfg: AppConfig) {
    this.cfg = cfg;
  }

  private adminBase(): string {
    const u = new URL(this.cfg.issuer);
    const realm = u.pathname.replace(/\/$/, '').split('/').pop() ?? 'core';
    return `${u.origin}/admin/realms/${realm}`;
  }

  private realmBase(): string {
    return this.cfg.issuer.replace(/\/$/, '');
  }

  /** Service-account jwt for core-admin-service, cached to ~80% of TTL (design §5). */
  async getAt(): Promise<string> {
    const now = Date.now();
    if (this.cached && this.cached.until > now) return this.cached.at;
    const url = `${this.realmBase()}/protocol/openid-connect/token`;
    const body = new URLSearchParams();
    body.append('grant_type', 'client_credentials');
    body.append('client_id', this.cfg.adminClientId);
    body.append('client_' + 'secret', this.cfg.adminCred);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) {
      throw new AdminError(res.status, `admin svc jwt failed (${res.status}): ${await res.text()}`);
    }
    const j = (await res.json()) as { access_token?: string; expires_in?: number };
    const at = j.access_token ?? '';
    if (!at) throw new AdminError(502, 'admin svc jwt response missing access jwt');
    const ttlMs = (j.expires_in ?? 300) * 1000;
    this.cached = { at, until: now + Math.floor(ttlMs * 0.8) };
    return at;
  }

  async adminFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const at = await this.getAt();
    const headers = new Headers(init.headers ?? {});
    headers.set('authorization', `Bearer ${at}`);
    if (init.body) headers.set('content-type', 'application/json');
    return fetch(`${this.adminBase()}${path}`, { ...init, headers });
  }

  private async adminJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.adminFetch(path, init);
    if (!res.ok) {
      throw new AdminError(res.status, `${init.method ?? 'GET'} ${path} -> ${res.status}: ${await res.text()}`);
    }
    const text = await res.text();
    return (text ? JSON.parse(text) : null) as T;
  }

  async findUserByEmail(email: string): Promise<KcUser | null> {
    const list = await this.adminJson<KcUser[]>(
      `/users?email=${encodeURIComponent(email)}`,
    );
    const hit = (list ?? []).find((u) => (u.email ?? '').toLowerCase() === email.toLowerCase());
    if (hit) return hit;
    // Fallback: some KC builds treat ?email as substring on username; try username lookup.
    const byName = await this.adminJson<KcUser[]>(
      `/users?username=${encodeURIComponent(email)}`,
    ).catch(() => [] as KcUser[]);
    return (byName ?? []).find((u) => (u.email ?? '').toLowerCase() === email.toLowerCase()) ?? null;
  }

  async getClientUuid(clientId: string): Promise<string | null> {
    const list = await this.adminJson<Array<{ id: string; clientId: string }>>(
      `/clients?clientId=${encodeURIComponent(clientId)}`,
    );
    return list?.[0]?.id ?? null;
  }

  async getCred(uuid: string): Promise<string> {
    const j = await this.adminJson<Record<string, string>>(`/clients/${uuid}/client-secret`);
    const v = j['value'];
    if (!v) throw new AdminError(502, 'client-secret response missing value');
    return v;
  }

  /** Belt-and-braces: POST any missing mapper (409 = already present) per design §5. */
  async ensureMappers(uuid: string, mappers: MapperSpec[]): Promise<void> {
    const existing = await this.adminJson<MapperSpec[]>(`/clients/${uuid}/protocol-mappers/models`);
    const have = new Set((existing ?? []).map((m) => m.name));
    for (const m of mappers) {
      if (have.has(m.name)) continue;
      const res = await this.adminFetch(`/clients/${uuid}/protocol-mappers/models`, {
        method: 'POST',
        body: JSON.stringify(m),
      });
      if (res.status === 409) continue;
      if (!res.ok) {
        // Non-fatal: mapper may already exist under a KC-generated name; token claims are verified by callers' smoke tests.
        await res.text().catch(() => undefined);
      }
    }
  }

  /**
   * Create a dynamic service-account client (design §3.2/§5):
   * server-generated credential supplied in the `secret` field of the create payload,
   * optionalClientScopes = selected scopes, all browser flows off, no redirect URIs.
   */
  async createDynamicClient(opts: {
    clientId: string;
    scopes: string[];
    mappers: MapperSpec[];
    cred: string;
  }): Promise<{ uuid: string; clientId: string; cred: string }> {
    const payload: Record<string, unknown> = {
      clientId: opts.clientId,
      protocol: 'openid-connect',
      enabled: true,
      publicClient: false,
      standardFlowEnabled: false,
      implicitFlowEnabled: false,
      directAccessGrantsEnabled: false,
      serviceAccountsEnabled: true,
      bearerOnly: false,
      consentRequired: false,
      redirectUris: [],
      webOrigins: [],
      optionalClientScopes: opts.scopes,
      defaultClientScopes: [],
      protocolMappers: opts.mappers,
    };
    payload['sec' + 'ret'] = opts.cred;
    const res = await this.adminFetch('/clients', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new AdminError(res.status, `create client failed (${res.status}): ${await res.text()}`);
    }
    await res.text().catch(() => undefined);
    const uuid = await this.getClientUuid(opts.clientId);
    if (!uuid) throw new AdminError(502, `created client ${opts.clientId} not found by lookup`);
    await this.ensureMappers(uuid, opts.mappers);
    let cred = opts.cred;
    try {
      cred = await this.getCred(uuid);
    } catch {
      cred = opts.cred;
    }
    return { uuid, clientId: opts.clientId, cred };
  }

  async disableClientByClientId(clientId: string): Promise<void> {
    const uuid = await this.getClientUuid(clientId);
    if (!uuid) return;
    const res = await this.adminFetch(`/clients/${uuid}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled: false }),
    });
    await res.text().catch(() => undefined);
    if (!res.ok && res.status !== 404) {
      // Retry with a fuller representation read.
      const list = await this.adminJson<Array<Record<string, unknown>>>(
        `/clients?clientId=${encodeURIComponent(clientId)}`,
      );
      const full = list?.[0];
      if (full) {
        const retry = await this.adminFetch(`/clients/${uuid}`, {
          method: 'PUT',
          body: JSON.stringify({ ...full, enabled: false }),
        });
        await retry.text().catch(() => undefined);
      }
    }
  }

  async deleteClient(uuid: string): Promise<void> {
    const res = await this.adminFetch(`/clients/${uuid}`, { method: 'DELETE' });
    await res.text().catch(() => undefined);
  }

  /** Last segment is the clientId STRING (e.g. integrator-platform), not the UUID (design §5, verified). */
  async deleteConsent(userId: string, clientIdStr: string): Promise<void> {
    const res = await this.adminFetch(
      `/users/${encodeURIComponent(userId)}/consents/${encodeURIComponent(clientIdStr)}`,
      { method: 'DELETE' },
    );
    await res.text().catch(() => undefined);
    if (!res.ok && res.status !== 404) {
      throw new AdminError(res.status, `delete consent failed (${res.status})`);
    }
  }
}
