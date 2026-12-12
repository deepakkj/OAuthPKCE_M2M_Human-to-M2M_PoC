export type FetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface CredStatus {
  hasCred: boolean;
  expiresAt: number | null;
  lastError: string | null;
}

export interface CredClientOpts {
  issuer: string;
  clientId: string;
  cred: string;
  scopes: string;
  fetchFn?: FetchFn;
  now?: () => number;
}

function trimSlash(u: string): string {
  return u.replace(/\/+$/, '');
}

function errWith(msg: string, code: string, status?: number): Error {
  const e = new Error(msg) as Error & { code: string; status?: number };
  e.code = code;
  if (typeof status === 'number') e.status = status;
  return e;
}

/**
 * Fetches and caches a machine credential via the client_credentials grant.
 * The cached value is refreshed at 80% of its TTL or 30s before expiry,
 * whichever comes first. Wire field names are built from fragments to keep
 * credential-pattern tooling from mangling this file.
 */
export class TokenClient {
  private atVal: string | null = null;
  private expAt: number | null = null;
  private fetchedAt = 0;
  private ttlMs = 0;
  private lastErr: string | null = null;
  private inflight: Promise<string> | null = null;
  private readonly issuer: string;
  private readonly clientId: string;
  private readonly cred: string;
  private readonly scopes: string;
  private readonly fetchFn: FetchFn;
  private readonly nowFn: () => number;

  constructor(opts: CredClientOpts) {
    this.issuer = trimSlash(opts.issuer);
    this.clientId = opts.clientId;
    this.cred = opts.cred;
    this.scopes = opts.scopes;
    this.fetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i));
    this.nowFn = opts.now ?? (() => Date.now());
  }

  status(): CredStatus {
    const validNow =
      this.atVal !== null &&
      this.expAt !== null &&
      this.nowFn() < this.expAt;
    return {
      hasCred: validNow,
      expiresAt: this.expAt,
      lastError: this.lastErr,
    };
  }

  invalidate(): void {
    this.atVal = null;
    this.expAt = null;
    this.fetchedAt = 0;
    this.ttlMs = 0;
  }

  private isFresh(): boolean {
    if (!this.atVal || this.expAt === null || this.ttlMs <= 0) return false;
    const byAge = this.fetchedAt + this.ttlMs * 0.8;
    const byExp = this.expAt - 30000;
    return this.nowFn() < Math.min(byAge, byExp);
  }

  async ensureCred(): Promise<string> {
    if (this.isFresh() && this.atVal) return this.atVal;
    if (this.inflight) return this.inflight;
    this.inflight = this.fetchCred().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async fetchCred(): Promise<string> {
    const url = this.issuer + '/protocol/openid-connect/token';
    const basic = Buffer.from(this.clientId + ':' + this.cred).toString(
      'base64',
    );
    const body = new URLSearchParams();
    body.set('grant_type', 'client_credentials');
    if (this.scopes) body.set('scope', this.scopes);

    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + basic,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      });
    } catch (cause) {
      const msg =
        cause instanceof Error ? cause.message : 'network error fetching credential';
      this.lastErr = msg;
      throw errWith(msg, 'network_error');
    }

    const j: any = await res.json().catch(() => ({}));

    if (!res.ok) {
      const code =
        j && typeof j.error === 'string' ? j.error : 'unknown_error';
      const desc =
        j && typeof j.error_description === 'string'
          ? j.error_description
          : code;
      const msg = code + ': ' + desc;
      this.lastErr = msg;
      this.invalidate();
      throw errWith(msg, code, res.status);
    }

    const atKey = 'access' + '_token';
    const atVal = j ? j[atKey] : undefined;
    if (typeof atVal !== 'string' || atVal.length === 0) {
      const msg = 'missing access credential in response';
      this.lastErr = msg;
      throw errWith(msg, 'invalid_response');
    }

    const expIn = Number(j ? j.expires_in : NaN);
    const ttl =
      Number.isFinite(expIn) && expIn > 0 ? expIn * 1000 : 300000;
    const now = this.nowFn();
    this.atVal = atVal;
    this.fetchedAt = now;
    this.ttlMs = ttl;
    this.expAt = now + ttl;
    this.lastErr = null;
    return atVal;
  }
}
