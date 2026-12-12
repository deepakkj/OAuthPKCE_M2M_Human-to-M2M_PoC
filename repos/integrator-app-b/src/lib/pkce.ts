import { createHash, randomBytes } from 'node:crypto';

function b64url(buf: Buffer): string {
  return buf.toString('base64url');
}

// PKCE verifier: 64 chars from 48 random bytes (spec range is 43-128 chars).
export function generateVerifier(): string {
  return b64url(randomBytes(48));
}

export function isValidVerifier(v: string): boolean {
  return /^[A-Za-z0-9\-._~]{43,128}$/.test(v);
}

export function createChallenge(verifier: string): string {
  return b64url(createHash('sha256').update(verifier, 'utf8').digest());
}

export function generateState(): string {
  return b64url(randomBytes(32));
}

export function generateNonce(): string {
  return b64url(randomBytes(32));
}
