import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createChallenge, generateNonce, generateState, generateVerifier, isValidVerifier } from '../src/lib/pkce.js';

describe('pkce helpers', () => {
  it('generates verifiers in the 43-128 character unreserved charset', () => {
    for (let i = 0; i < 200; i += 1) {
      const v = generateVerifier();
      expect(v.length).toBeGreaterThanOrEqual(43);
      expect(v.length).toBeLessThanOrEqual(128);
      expect(/^[A-Za-z0-9\-._~]+$/.test(v)).toBe(true);
      expect(isValidVerifier(v)).toBe(true);
    }
  });

  it('rejects out-of-spec verifiers', () => {
    expect(isValidVerifier('short')).toBe(false);
    expect(isValidVerifier('bad chars !! in this verifier value here ok')).toBe(false);
  });

  it('produces a 43-character base64url S256 challenge', () => {
    const v = generateVerifier();
    const challenge = createChallenge(v);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const expected = createHash('sha256').update(v, 'utf8').digest('base64url');
    expect(challenge).toBe(expected);
  });

  it('generates distinct state and nonce values', () => {
    const states = new Set(Array.from({ length: 100 }, () => generateState()));
    const nonces = new Set(Array.from({ length: 100 }, () => generateNonce()));
    expect(states.size).toBe(100);
    expect(nonces.size).toBe(100);
    expect(generateState().length).toBeGreaterThanOrEqual(43);
  });
});
