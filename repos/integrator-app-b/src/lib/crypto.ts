import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// AES-256-GCM helper (design.md §10). Stored form: v1:<iv_b64>:<tag_b64>:<cipher_b64>
export interface Encrypter {
  encrypt(plain: string): string;
  decrypt(enc: string): string;
}

export function createEncrypter(keyB64: string): Encrypter {
  const key = Buffer.from(keyB64, 'base64');
  if (key.length !== 32) {
    throw new Error('INTEGRATOR_ENCRYPTION_KEY must decode to exactly 32 bytes (base64)');
  }
  return {
    encrypt(plain: string): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return ['v1', iv.toString('base64'), tag.toString('base64'), body.toString('base64')].join(':');
    },
    decrypt(enc: string): string {
      const parts = enc.split(':');
      if (parts.length !== 4 || parts[0] !== 'v1') {
        throw new Error('unsupported encrypted value format');
      }
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64'));
      decipher.setAuthTag(Buffer.from(parts[2], 'base64'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(parts[3], 'base64')),
        decipher.final(),
      ]);
      return plain.toString('utf8');
    },
  };
}
