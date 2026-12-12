import type { FetchFn } from './tokenClient.js';

function trimSlash(u: string): string {
  return u.replace(/\/+$/, '');
}

function errWith(msg: string, code: string, status?: number): Error {
  const e = new Error(msg) as Error & { code: string; status?: number };
  e.code = code;
  if (typeof status === 'number') e.status = status;
  return e;
}

export interface FetchAccountsOpts {
  baseUrl: string;
  atVal: string;
  fetchFn?: FetchFn;
}

/** GET {baseUrl}/api/v1/accounts with the bearer credential. Throws on non-2xx. */
export async function fetchAccounts(
  opts: FetchAccountsOpts,
): Promise<unknown> {
  const f: FetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i));
  const url = trimSlash(opts.baseUrl) + '/api/v1/accounts';
  let res: Response;
  try {
    res = await f(url, {
      method: 'GET',
      headers: {
        Authorization: 'Bearer ' + opts.atVal,
        Accept: 'application/json',
      },
    });
  } catch (cause) {
    const msg =
      cause instanceof Error ? cause.message : 'network error calling Core API';
    throw errWith(msg, 'network_error');
  }

  const j: any = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      j && typeof j.error === 'string' ? j.error : 'unknown_error';
    const desc =
      j && typeof j.error_description === 'string'
        ? j.error_description
        : code;
    throw errWith(code + ': ' + desc, code, res.status);
  }
  return j;
}
