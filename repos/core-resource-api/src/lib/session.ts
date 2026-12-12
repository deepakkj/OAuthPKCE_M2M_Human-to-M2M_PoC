import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { SessionVal } from './html.js';

export const SESSION_COOKIE = 'core_session';
export const PKCE_VERIFIER_COOKIE = 'pkce_verifier';
export const PKCE_STATE_COOKIE = 'pkce_state';

export function encodeSession(s: SessionVal): string {
  return Buffer.from(JSON.stringify(s), 'utf8').toString('base64url');
}

export function getSession(app: FastifyInstance, req: FastifyRequest): SessionVal | null {
  const raw = req.cookies?.[SESSION_COOKIE];
  if (!raw) return null;
  try {
    const res = (app as unknown as {
      unsignCookie: (v: string) => { valid: boolean; value: string };
    }).unsignCookie(raw);
    if (!res.valid) return null;
    const parsed = JSON.parse(Buffer.from(res.value, 'base64url').toString('utf8')) as SessionVal;
    if (!parsed.userId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function signValue(app: FastifyInstance, value: string): string {
  const signed = (app as unknown as {
    signCookie: (v: string) => string | { value: string };
  }).signCookie(value);
  return typeof signed === 'string' ? signed : signed.value;
}

export function unsignValue(app: FastifyInstance, value: string): string | null {
  try {
    const res = (app as unknown as {
      unsignCookie: (v: string) => { valid: boolean; value: string };
    }).unsignCookie(value);
    return res.valid ? res.value : null;
  } catch {
    return null;
  }
}

export function cookieSecure(req: FastifyRequest): boolean {
  return req.protocol === 'https';
}
