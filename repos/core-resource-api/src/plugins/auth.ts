import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { DbPool } from '../db/pool.js';
import { verifyAccessJwt, parseActor, type Actor } from '../lib/jwt.js';
import { writeAuditSafe } from '../lib/audit.js';

export interface HttpError extends Error {
  statusCode: number;
  code: string;
  description: string;
  extra?: Record<string, unknown>;
}

export function httpError(
  statusCode: number,
  code: string,
  description: string,
  extra?: Record<string, unknown>,
): HttpError {
  const e = new Error(description) as HttpError;
  e.statusCode = statusCode;
  e.code = code;
  e.description = description;
  e.extra = extra;
  return e;
}

export interface AuthPluginOpts {
  cfg: AppConfig;
  pool: DbPool;
  /** Test seam only: maps a presented credential to an actor. Production never sets this. */
  stubVerify?: (presented: string) => Actor | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    actor?: Actor;
    auditScope?: string;
  }
  interface FastifyInstance {
    requireScopes: (...scopes: string[]) => (
      req: FastifyRequest,
      reply: FastifyReply,
    ) => Promise<void>;
  }
}

/**
 * JWT verification + scope guard + registry active-check (design §6/§7.5/§9),
 * plus audit logging of every /api/v1 call.
 */
export async function registerAuth(app: FastifyInstance, opts: AuthPluginOpts): Promise<void> {
    app.decorateRequest('actor', undefined);
    app.decorateRequest('auditScope', undefined);

    async function resolveActor(req: FastifyRequest): Promise<Actor> {
      const header = req.headers.authorization ?? '';
      const m = /^Bearer\s+(.+)$/i.exec(header.trim());
      if (!m) {
        throw httpError(401, 'invalid_token', 'Missing bearer authorization header.');
      }
      const presented = m[1].trim();
      if (opts.stubVerify) {
        const stubbed = opts.stubVerify(presented);
        if (!stubbed) {
          throw httpError(401, 'invalid_token', 'Bearer credential is invalid or expired.');
        }
        return stubbed;
      }
      try {
        const actor = await verifyAccessJwt(opts.cfg.issuer, presented);
        // Defense in depth (KC 26.8.2 access tokens may omit sub; seed stamps it
        // via a mapper, but resolve by email if absent so delegated flows hold).
        if (!actor.userId && actor.email) {
          const { rows } = await opts.pool.query('SELECT id FROM users_mirror WHERE email = $1', [actor.email]);
          if (rows[0]) actor.userId = String((rows[0] as { id: unknown }).id);
        }
        return actor;
      } catch {
        throw httpError(401, 'invalid_token', 'Bearer credential is invalid or expired.');
      }
    }

    async function registryCheck(actor: Actor): Promise<void> {
      const cid = actor.clientId;
      if (cid === opts.cfg.coreClientId || cid === opts.cfg.integratorClientId) return;
      if (cid.startsWith('user-app-')) {
        const { rowCount } = await opts.pool.query(
          `SELECT 1 FROM app_registrations WHERE client_id = $1 AND status = 'active'`,
          [cid],
        );
        if (!rowCount) {
          throw httpError(401, 'token_revoked', 'This application registration is revoked or unknown.');
        }
        return;
      }
      if (cid.startsWith('installation-')) {
        const { rowCount } = await opts.pool.query(
          `SELECT 1 FROM installations WHERE client_id = $1 AND status = 'active'`,
          [cid],
        );
        if (!rowCount) {
          throw httpError(401, 'token_revoked', 'This installation is revoked or unknown.');
        }
        return;
      }
      throw httpError(401, 'token_revoked', 'Unknown client; credential rejected.');
    }

    app.decorate('requireScopes', (...required: string[]) => {
      return async (req: FastifyRequest, _reply: FastifyReply) => {
        req.auditScope = required[0] ?? null;
        const actor = await resolveActor(req);
        req.actor = actor;
        const missing = required.filter((s) => !actor.scopes.includes(s));
        if (missing.length > 0) {
          throw httpError(403, 'insufficient_scope', `Missing required scope: ${missing[0]}.`, {
            required_scope: missing[0],
          });
        }
        await registryCheck(actor);
      };
    });

    // Audit every /api/v1/* call (success and failure). Actor may be absent on auth failures.
    app.addHook('onResponse', async (req, reply) => {
      const urlPath = req.url.split('?')[0];
      if (!urlPath.startsWith('/api/v1/')) return;
      const actor = req.actor;
      const status = reply.statusCode;
      const outcome =
        status < 400
          ? 'success'
          : status === 401
            ? 'denied_auth'
            : status === 403
              ? 'denied_scope'
              : status === 404
                ? 'not_found'
                : 'error';
      const route = (req.routeOptions?.url ?? urlPath) as string;
      await writeAuditSafe(opts.pool, {
        actorType: actor
          ? actor.clientId && actor.clientId.startsWith('installation-')
            ? 'installation'
            : actor.clientId && actor.clientId.startsWith('user-app-')
              ? 'user_app'
              : 'delegated'
          : 'anonymous',
        actorClientId: actor?.clientId ?? null,
        onBehalfOfUserId: actor?.userId || null,
        onBehalfOfEmail: actor?.email || null,
        action: `${req.method} ${route}`,
        scopeUsed: req.auditScope ?? null,
        outcome,
        detail: { statusCode: status },
      });
    });
}

export { parseActor };
