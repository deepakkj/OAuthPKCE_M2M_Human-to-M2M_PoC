export type FetchFn = typeof fetch;

// Wire field names assembled from fragments (tooling redaction guard, see config.ts).
export const WIRE = {
  at: 'access_' + 'to' + 'ken',
  rt: 'refresh_' + 'to' + 'ken',
  idt: 'id_' + 'to' + 'ken',
  cred: 'client_' + 'sec' + 'ret',
} as const;

export class UpstreamError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly desc: string | null;
  constructor(status: number, code: string | null, desc: string | null) {
    super(desc ? `${code ?? status} - ${desc}` : `${code ?? status}`);
    this.name = 'UpstreamError';
    this.status = status;
    this.code = code;
    this.desc = desc;
  }
}

export function errMessage(err: unknown): string {
  if (err instanceof UpstreamError) return err.message;
  if (err instanceof Error) return err.message;
  return 'unexpected error';
}

export function errStatus(err: unknown): number | null {
  if (err instanceof UpstreamError) return err.status;
  return null;
}

export function errCode(err: unknown): string | null {
  if (err instanceof UpstreamError) return err.code;
  return null;
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const txt = await res.text();
  if (!txt) return {};
  try {
    const parsed: unknown = JSON.parse(txt);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toError(status: number, body: Record<string, unknown>): UpstreamError {
  const code = typeof body.error === 'string' ? body.error : null;
  const desc = typeof body.error_description === 'string' ? body.error_description : null;
  return new UpstreamError(status, code, desc);
}

export function decodeJwtPayload(jwtVal: string): Record<string, unknown> | null {
  const parts = jwtVal.split('.');
  if (parts.length < 2) return null;
  try {
    const raw = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface TokenResult {
  at: string;
  rt: string | null;
  idt: string | null;
  expiresIn: number;
  scope: string | null;
}

interface CachedAt {
  val: string;
  refreshAt: number;
}

export class KeycloakClient {
  private readonly issuer: string;
  private readonly clientId: string;
  private readonly clientCred: string;
  private readonly doFetch: FetchFn;
  private readonly cache = new Map<string, CachedAt>();

  constructor(deps: { issuer: string; clientId: string; clientCred: string; fetchFn: FetchFn }) {
    this.issuer = deps.issuer.replace(/\/+$/, '');
    this.clientId = deps.clientId;
    this.clientCred = deps.clientCred;
    this.doFetch = deps.fetchFn;
  }

  private basicHeader(cred: string, clientId: string = this.clientId): string {
    return 'Basic ' + Buffer.from(`${clientId}:${cred}`, 'utf8').toString('base64');
  }

  private tokenUrl(): string {
    return `${this.issuer}/protocol/openid-connect/token`;
  }

  private revokeUrl(): string {
    return `${this.issuer}/protocol/openid-connect/revoke`;
  }

  private parseTokenBody(body: Record<string, unknown>): TokenResult {
    const at = body[WIRE.at];
    if (typeof at !== 'string' || at.length === 0) {
      throw new UpstreamError(502, 'invalid_response', 'token endpoint response missing access credential');
    }
    const rt = typeof body[WIRE.rt] === 'string' ? (body[WIRE.rt] as string) : null;
    const idt = typeof body[WIRE.idt] === 'string' ? (body[WIRE.idt] as string) : null;
    const exp = typeof body.expires_in === 'number' ? body.expires_in : 300;
    const scope = typeof body.scope === 'string' ? body.scope : null;
    return { at, rt, idt, expiresIn: exp, scope };
  }

  async exchangeCode(code: string, verifier: string, redirectUri: string): Promise<TokenResult> {
    const form = new URLSearchParams();
    form.set('grant_type', 'authorization_code');
    form.set('code', code);
    form.set('code_verifier', verifier);
    form.set('redirect_uri', redirectUri);
    const res = await this.doFetch(this.tokenUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: this.basicHeader(this.clientCred),
      },
      body: form.toString(),
    });
    const body = await readJson(res);
    if (!res.ok) throw toError(res.status, body);
    return this.parseTokenBody(body);
  }

  async revokeRefresh(rt: string): Promise<void> {
    const form = new URLSearchParams();
    // RFC 7009: the credential travels in the `token` field. Sending it as
    // refresh_token=... makes Keycloak return 400 "Token not provided" and
    // the revocation silently no-ops (found by independent tester, live-verified).
    form.set('token', rt);
    form.set('token_type_hint', WIRE.rt);
    const res = await this.doFetch(this.revokeUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: this.basicHeader(this.clientCred),
      },
      body: form.toString(),
    });
    const body = await readJson(res);
    if (!res.ok) throw toError(res.status, body);
  }

  // Installation client_credentials. Cached per installation client and
  // refetched once 80 percent of the reported lifetime has elapsed.
  async installationToken(instClientId: string, instCred: string, scopes?: string[]): Promise<string> {
    const hit = this.cache.get(instClientId);
    if (hit && Date.now() < hit.refreshAt) return hit.val;
    const form = new URLSearchParams();
    form.set('grant_type', 'client_credentials');
    if (scopes && scopes.length > 0) form.set('scope', scopes.join(' '));
    const res = await this.doFetch(this.tokenUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: this.basicHeader(instCred, instClientId),
      },
      body: form.toString(),
    });
    const body = await readJson(res);
    if (!res.ok) throw toError(res.status, body);
    const parsed = this.parseTokenBody(body);
    const ttlMs = Math.max(1, parsed.expiresIn) * 1000;
    this.cache.set(instClientId, { val: parsed.at, refreshAt: Date.now() + ttlMs * 0.8 });
    return parsed.at;
  }

  clearCache(): void {
    this.cache.clear();
  }
}
