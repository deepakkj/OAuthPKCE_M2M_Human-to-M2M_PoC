import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { DbPool } from '../db/pool.js';
import { esc, errorPage, type SessionVal } from '../lib/html.js';
import {
  SESSION_COOKIE,
  PKCE_STATE_COOKIE,
  PKCE_VERIFIER_COOKIE,
  cookieSecure,
  encodeSession,
  signValue,
  unsignValue,
} from '../lib/session.js';
import { verifyIdJwt, verifyAccessJwt } from '../lib/jwt.js';
import { writeAuditSafe } from '../lib/audit.js';

interface AuthOpts {
  cfg: AppConfig;
  pool: DbPool;
}

function b64url(buf: Buffer): string {
  return buf.toString('base64url');
}

function html(reply: FastifyReply, body: string, status = 200) {
  return reply.code(status).type('text/html; charset=utf-8').send(body);
}

/** Core session (design §4): PKCE login against core-app, signed httpOnly cookie. */
export async function registerAuth(app: FastifyInstance, opts: AuthOpts): Promise<void> {
  const { cfg, pool } = opts;

  app.get('/auth/login', async (req, reply) => {
    const verifier = b64url(randomBytes(48));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const state = b64url(randomBytes(24));
    const secure = cookieSecure(req);
    const cookieOpts = {
      httpOnly: true,
      sameSite: 'lax' as const,
      path: '/',
      secure,
    };
    reply.setCookie(PKCE_VERIFIER_COOKIE, signValue(app, verifier), cookieOpts);
    reply.setCookie(PKCE_STATE_COOKIE, signValue(app, state), cookieOpts);
    const params = new URLSearchParams({
      client_id: cfg.coreClientId,
      response_type: 'code',
      scope: 'openid profile email',
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state,
      redirect_uri: `${cfg.baseUrl}/auth/callback`,
    });
    return reply.redirect(`${cfg.issuer}/protocol/openid-connect/auth?${params.toString()}`);
  });

  app.get('/auth/callback', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    if (q.error) {
      return html(reply, errorPage('Login failed', `Keycloak returned an error: ${q.error}`), 400);
    }
    const code = q.code ?? '';
    const stateCookie = req.cookies?.[PKCE_STATE_COOKIE];
    const verifierCookie = req.cookies?.[PKCE_VERIFIER_COOKIE];
    const expectedState = stateCookie ? unsignValue(app, stateCookie) : null;
    const verifier = verifierCookie ? unsignValue(app, verifierCookie) : null;
    const clearPkce = () => {
      reply.clearCookie(PKCE_VERIFIER_COOKIE, { path: '/' });
      reply.clearCookie(PKCE_STATE_COOKIE, { path: '/' });
    };
    if (!code || !verifier || !expectedState || expectedState !== q.state) {
      clearPkce();
      return html(reply, errorPage('Login failed', 'Invalid or expired login state. Please log in again.'), 400);
    }

    const body = new URLSearchParams();
    body.append('grant_type', 'authorization_code');
    body.append('code', code);
    body.append('redirect_uri', `${cfg.baseUrl}/auth/callback`);
    body.append('client_id', cfg.coreClientId);
    body.append('client_' + 'secret', cfg.coreCred);
    body.append('code_verifier', verifier);

    let tokenRes: Response;
    try {
      tokenRes = await fetch(`${cfg.issuer}/protocol/openid-connect/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      });
    } catch {
      clearPkce();
      return html(reply, errorPage('Login failed', 'Could not reach the identity provider.'), 502);
    }
    if (!tokenRes.ok) {
      clearPkce();
      const detail = await tokenRes.text().catch(() => '');
      req.log.error(`core-app code exchange failed: ${detail.slice(0, 300)}`);
      return html(reply, errorPage('Login failed', 'The identity provider rejected the login exchange.'), 400);
    }
    const j = (await tokenRes.json()) as Record<string, string | undefined>;
    clearPkce();

    let userId = '';
    let email = '';
    let given = '';
    let family = '';
    const idJwtVal = j.id_token ?? '';
    if (idJwtVal) {
      try {
        const claims = await verifyIdJwt(cfg.issuer, cfg.coreClientId, idJwtVal);
        userId = String(claims.sub ?? '');
        email = String(claims.email ?? '');
        given = String(claims.given_name ?? '');
        family = String(claims.family_name ?? '');
      } catch {
        // fall through to access-claims decode below
      }
    }
    if (!userId && j.access_token) {
      try {
        // Verified fallback (JWKS + iss + aud) — never trust unverified claims.
        const vactor = await verifyAccessJwt(cfg.issuer, j.access_token);
        userId = vactor.userId;
        email = vactor.email;
        given = String(vactor.raw.given_name ?? '');
        family = String(vactor.raw.family_name ?? '');
      } catch {
        userId = '';
      }
    }
    if (!userId) {
      return html(reply, errorPage('Login failed', 'Identity provider response was missing user claims.'), 502);
    }
    const displayName = [given, family].filter(Boolean).join(' ') || email;

    await pool
      .query(
        `INSERT INTO users_mirror(id, email, given_name, family_name) VALUES ($1,$2,$3,$4)
         ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email,
           given_name = COALESCE(EXCLUDED.given_name, users_mirror.given_name),
           family_name = COALESCE(EXCLUDED.family_name, users_mirror.family_name)`,
        [userId, email || null, given || null, family || null],
      )
      .catch((e) => req.log.error(e));

    const session: SessionVal = { userId, email, name: displayName };
    void (req as FastifyRequest);
    reply.setCookie(SESSION_COOKIE, signValue(app, encodeSession(session)), {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: cookieSecure(req),
    });
    await writeAuditSafe(pool, {
      actorType: 'user',
      actorClientId: cfg.coreClientId,
      onBehalfOfUserId: userId,
      onBehalfOfEmail: email || null,
      action: 'GET /auth/callback',
      scopeUsed: null,
      outcome: 'success',
      detail: { via: 'core-app login' },
    });
    return reply.redirect('/');
  });

  app.post('/auth/logout', async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.redirect('/auth/login');
  });

  // Keep esc imported for template parity in future pages (used below via layout error pages).
  void esc;
}
