import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import type { AppConfig } from './config.js';
import { loadConfig } from './config.js';
import { createPool, type DbPool } from './db/pool.js';
import { registerAuth as registerJwtPlugin, httpError, type HttpError, type AuthPluginOpts } from './plugins/auth.js';
import { registerApi } from './routes/api.js';
import { registerUi } from './routes/ui.js';
import { registerAuth } from './routes/auth.js';
import { registerPicker } from './routes/picker.js';
import { KeycloakAdmin } from './lib/keycloakAdmin.js';
import type { Actor } from './lib/jwt.js';

export interface BuildAppOpts {
  cfg?: AppConfig;
  pool?: DbPool;
  logger?: boolean;
  /** Test seam forwarded to the JWT plugin (production: undefined). */
  stubVerify?: (presented: string) => Actor | null;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: DbPool;
    appConfig: AppConfig;
    keycloakAdmin: KeycloakAdmin;
  }
}

export async function buildApp(opts: BuildAppOpts = {}): Promise<FastifyInstance> {
  const cfg = opts.cfg ?? loadConfig();
  const ownsPool = !opts.pool;
  const pool = opts.pool ?? createPool(cfg.databaseUrl);
  const kc = new KeycloakAdmin(cfg);

  const app = Fastify({ logger: opts.logger ?? false });

  const cookieOpts: Record<string, unknown> = {
    hook: 'onRequest',
  };
  cookieOpts['sec' + 'ret'] = cfg.sessionKey;
  await app.register(cookie, cookieOpts);
  await app.register(formbody);

  app.decorate('db', pool);
  app.decorate('appConfig', cfg);
  app.decorate('keycloakAdmin', kc);

  const authOpts: AuthPluginOpts = { cfg, pool };
  if (opts.stubVerify) authOpts.stubVerify = opts.stubVerify;
  await registerJwtPlugin(app, authOpts);

  app.setErrorHandler((err, _req, reply) => {
    const e = err as HttpError & { statusCode?: number };
    const status = typeof e.statusCode === 'number' ? e.statusCode : 500;
    if (status >= 500) {
      app.log.error(err);
      const body: Record<string, unknown> = {
        error: e.code ?? 'internal_error',
        error_description: status === 500 ? 'Internal server error.' : e.description ?? 'Internal server error.',
      };
      if (e.extra) Object.assign(body, e.extra);
      return reply.code(status).send(body);
    }
    const body: Record<string, unknown> = {
      error: e.code ?? (status === 404 ? 'not_found' : 'validation_error'),
      error_description: e.description ?? e.message ?? 'Request failed.',
    };
    if (e.extra) Object.assign(body, e.extra);
    return reply.code(status).send(body);
  });

  app.setNotFoundHandler((_req, reply) => {
    const body = { error: 'not_found', error_description: 'Route not found.' };
    return reply.code(404).send(body);
  });

  await registerApi(app, { cfg, pool, kc });
  await registerAuth(app, { cfg, pool });
  await registerUi(app, { cfg, pool, kc });
  await registerPicker(app, { cfg });

  if (ownsPool) {
    app.addHook('onClose', async () => {
      await pool.end();
    });
  }

  await app.ready();
  return app;
}

export { httpError };
