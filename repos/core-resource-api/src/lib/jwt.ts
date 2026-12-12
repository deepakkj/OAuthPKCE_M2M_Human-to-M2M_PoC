import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';

export interface Actor {
  /** End user id: user_id claim (M2M) else sub (delegated). */
  userId: string;
  email: string;
  /** azp else client_id claim. */
  clientId: string;
  sub: string;
  scopes: string[];
  raw: JWTPayload;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export function jwksFor(issuer: string) {
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`));
    jwksCache.set(issuer, jwks);
  }
  return jwks;
}

export function parseActor(payload: JWTPayload): Actor {
  const scopeClaim = typeof payload.scope === 'string' ? payload.scope : '';
  const userIdClaim = payload.user_id;
  return {
    userId: String(userIdClaim ?? payload.sub ?? ''),
    email: typeof payload.email === 'string' ? payload.email : '',
    clientId: String(payload.azp ?? payload.client_id ?? ''),
    sub: String(payload.sub ?? ''),
    scopes: scopeClaim.split(/\s+/).filter(Boolean),
    raw: payload,
  };
}

/** Verify an access jwt: JWKS signature, exact iss, aud contains core-api, clockTolerance 30 (design §6). */
export async function verifyAccessJwt(issuer: string, jwtVal: string): Promise<Actor> {
  const { payload } = await jwtVerify(jwtVal, jwksFor(issuer), {
    issuer,
    audience: 'core-api',
    clockTolerance: 30,
  });
  return parseActor(payload);
}

/** Verify an ID jwt from the core-app login flow (aud = core client id). */
export async function verifyIdJwt(
  issuer: string,
  audience: string,
  jwtVal: string,
): Promise<JWTPayload> {
  const { payload } = await jwtVerify(jwtVal, jwksFor(issuer), {
    issuer,
    audience,
    clockTolerance: 30,
  });
  return payload;
}

/** Unverified decode — only for claims already obtained over a direct TLS/localhost exchange with Keycloak, or test stubs. */
export function decodeJwt(jwtVal: string): JWTPayload {
  const part = jwtVal.split('.')[1];
  if (!part) throw new Error('malformed jwt');
  const json = Buffer.from(part, 'base64url').toString('utf8');
  return JSON.parse(json) as JWTPayload;
}
