import { describe, expect, it } from 'vitest';
import { createEncrypter } from '../src/lib/crypto.js';

const keyA = Buffer.alloc(32, 1).toString('base64');
const keyB = Buffer.alloc(32, 2).toString('base64');

describe('crypto helper', () => {
  it('roundtrips values', () => {
    const enc = createEncrypter(keyA);
    const stored = enc.encrypt('dummy-bootstrap-rt-value');
    expect(stored.startsWith('v1:')).toBe(true);
    expect(stored.split(':')).toHaveLength(4);
    expect(stored).not.toContain('dummy-bootstrap-rt-value');
    expect(enc.decrypt(stored)).toBe('dummy-bootstrap-rt-value');
  });

  it('uses a fresh IV per value', () => {
    const enc = createEncrypter(keyA);
    expect(enc.encrypt('same-plain')).not.toBe(enc.encrypt('same-plain'));
  });

  it('fails on tampered ciphertext', () => {
    const enc = createEncrypter(keyA);
    const parts = enc.encrypt('tamper-me').split(':');
    const cipherPart = parts[3] as string;
    parts[3] = (cipherPart.startsWith('A') ? 'B' : 'A') + cipherPart.slice(1);
    expect(() => enc.decrypt(parts.join(':'))).toThrow();
  });

  it('fails with the wrong key', () => {
    const stored = createEncrypter(keyA).encrypt('wrong-key-check');
    expect(() => createEncrypter(keyB).decrypt(stored)).toThrow();
  });

  it('rejects keys that are not 32 bytes', () => {
    expect(() => createEncrypter(Buffer.alloc(16, 3).toString('base64'))).toThrow();
  });
});
