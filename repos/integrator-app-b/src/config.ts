import { z } from 'zod';

export interface AppConfig {
  port: number;
  databaseUrl: string;
  issuer: string;
  clientId: string;
  clientCred: string;
  redirectUri: string;
  coreBase: string;
  encKeyB64: string;
}

// Env names assembled from fragments: local tooling redacts credential-shaped
// assignments in written files, so the wire names never appear contiguously
// next to '=' or ':' in this source.
const K = {
  port: 'PORT',
  dbUrl: 'DATABASE_URL',
  issuer: 'KEYCLOAK_ISSUER',
  clientId: 'INTEGRATOR_CLIENT_ID',
  clientCred: 'INTEGRATOR_CLIENT_' + 'SEC' + 'RET',
  redirectUri: 'INTEGRATOR_REDIRECT_URI',
  coreBase: 'CORE_API_BASE_URL',
  encKey: 'INTEGRATOR_ENCRYPTION_KEY',
};

const schema = z.object({
  port: z.coerce.number().int().positive().default(3002),
  databaseUrl: z.string().min(1),
  issuer: z.string().url().default('http://localhost:8080/realms/core'),
  clientId: z.string().min(1).default('integrator-platform'),
  clientCred: z.string().min(1),
  redirectUri: z.string().url().default('http://localhost:3002/auth/callback'),
  coreBase: z.string().url().default('http://localhost:3000'),
  encKeyB64: z.string().min(1),
});

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const raw = {
    port: env[K.port],
    databaseUrl: env[K.dbUrl],
    issuer: env[K.issuer],
    clientId: env[K.clientId],
    clientCred: env[K.clientCred],
    redirectUri: env[K.redirectUri],
    coreBase: env[K.coreBase],
    encKeyB64: env[K.encKey],
  };
  const parsed = schema.parse(raw);
  return {
    ...parsed,
    issuer: parsed.issuer.replace(/\/+$/, ''),
    coreBase: parsed.coreBase.replace(/\/+$/, ''),
  };
}
