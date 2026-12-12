import { UpstreamError, WIRE, type FetchFn } from './keycloak.js';

export interface InstallationCreated {
  installationId: string;
  clientId: string;
  cred: string;
  scopes: string[];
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

function normScopes(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((s) => String(s)).filter((s) => s.length > 0);
  if (typeof raw === 'string') return raw.split(/\s+/).filter((s) => s.length > 0);
  return [];
}

export class CoreApiClient {
  private readonly coreBase: string;
  private readonly doFetch: FetchFn;

  constructor(deps: { coreBase: string; fetchFn: FetchFn }) {
    this.coreBase = deps.coreBase.replace(/\/+$/, '');
    this.doFetch = deps.fetchFn;
  }

  private bearer(at: string): Record<string, string> {
    return { Authorization: `Bearer ${at}` };
  }

  // Registers the per-user installation. Deliberately sends NO scope fields in
  // the body: Core derives granted scopes from the delegated JWT (design §8.2).
  async createInstallation(delegatedAt: string): Promise<InstallationCreated> {
    const res = await this.doFetch(`${this.coreBase}/api/v1/installations`, {
      method: 'POST',
      headers: { ...this.bearer(delegatedAt), 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const body = await readJson(res);
    if (!res.ok) throw toError(res.status, body);
    const installationId = body.installation_id;
    const clientId = body.client_id;
    const cred = body[WIRE.cred];
    if (typeof installationId !== 'string' || typeof clientId !== 'string' || typeof cred !== 'string') {
      throw new UpstreamError(502, 'invalid_response', 'installation response missing expected fields');
    }
    return { installationId, clientId, cred, scopes: normScopes(body.scopes) };
  }

  async getMe(at: string): Promise<Record<string, unknown>> {
    const res = await this.doFetch(`${this.coreBase}/api/v1/me`, {
      method: 'GET',
      headers: this.bearer(at),
    });
    const body = await readJson(res);
    if (!res.ok) throw toError(res.status, body);
    return body;
  }

  async getAccounts(at: string): Promise<unknown> {
    const res = await this.doFetch(`${this.coreBase}/api/v1/accounts`, {
      method: 'GET',
      headers: this.bearer(at),
    });
    const txt = await res.text();
    let parsed: unknown = {};
    if (txt) {
      try {
        parsed = JSON.parse(txt);
      } catch {
        parsed = {};
      }
    }
    if (!res.ok) {
      const rec = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      throw toError(res.status, rec);
    }
    return parsed;
  }
}
