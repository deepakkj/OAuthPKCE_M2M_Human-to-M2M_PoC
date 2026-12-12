import 'dotenv/config';
import { z } from 'zod';

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1).default('postgres://localhost:5432/core'),
  KEYCLOAK_ISSUER: z.string().url().default('http://localhost:8080/realms/core'),
  KEYCLOAK_CLIENT_ID: z.string().min(1).default('core-app'),
  KEYCLOAK_CLIENT_SECRET: z.string().min(1),
  KEYCLOAK_ADMIN_CLIENT_ID: z.string().min(1).default('core-admin-service'),
  KEYCLOAK_ADMIN_CLIENT_SECRET: z.string().min(1),
  SESSION_SECRET: z.string().min(8),
  INTEGRATOR_PLATFORM_CLIENT_ID: z.string().min(1).default('integrator-platform'),
  INTEGRATOR_REDIRECT_URI: z.string().url().default('http://localhost:3002/auth/callback'),
  APP_BASE_URL: z.string().url().optional(),
});

export interface AppConfig {
  port: number;
  databaseUrl: string;
  issuer: string;
  coreClientId: string;
  coreCred: string;
  adminClientId: string;
  adminCred: string;
  sessionKey: string;
  integratorClientId: string;
  integratorRedirectUri: string;
  baseUrl: string;
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): AppConfig {
  const parsed = EnvSchema.parse(env);
  const port = parsed.PORT;
  return {
    port,
    databaseUrl: parsed.DATABASE_URL,
    issuer: parsed.KEYCLOAK_ISSUER.replace(/\/$/, ''),
    coreClientId: parsed.KEYCLOAK_CLIENT_ID,
    coreCred: parsed.KEYCLOAK_CLIENT_SECRET,
    adminClientId: parsed.KEYCLOAK_ADMIN_CLIENT_ID,
    adminCred: parsed.KEYCLOAK_ADMIN_CLIENT_SECRET,
    sessionKey: parsed.SESSION_SECRET,
    integratorClientId: parsed.INTEGRATOR_PLATFORM_CLIENT_ID,
    integratorRedirectUri: parsed.INTEGRATOR_REDIRECT_URI,
    baseUrl: (parsed.APP_BASE_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
  };
}
