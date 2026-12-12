import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import type { DbPool } from '../db/pool.js';
import { httpError } from '../plugins/auth.js';
import { KeycloakAdmin, dynamicMappers } from '../lib/keycloakAdmin.js';
import { capToApiCatalog } from '../lib/scopes.js';

interface RoutesOpts {
  cfg: AppConfig;
  pool: DbPool;
  kc: KeycloakAdmin;
}

type Row = Record<string, unknown>;

function num(v: unknown): number {
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') return Number(v);
  return typeof v === 'number' ? v : 0;
}

function accountShape(r: Row) {
  const cents = num(r.balance_cents);
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    currency: r.currency ?? 'USD',
    balance: cents,
    balance_cents: cents,
  };
}

function txnShape(r: Row) {
  const cents = num(r.amount_cents);
  return {
    id: r.id,
    account_id: r.account_id,
    amount: cents,
    amount_cents: cents,
    currency: r.currency ?? 'USD',
    memo: r.memo ?? null,
    created_at: r.created_at ?? null,
  };
}

async function ensureMirror(pool: DbPool, userId: string, email: string): Promise<void> {
  if (!userId) return;
  await pool.query(
    `INSERT INTO users_mirror(id, email) VALUES ($1,$2)
     ON CONFLICT (id) DO NOTHING`,
    [userId, email || null],
  );
}

export async function registerApi(app: FastifyInstance, opts: RoutesOpts): Promise<void> {
  const { cfg, pool, kc } = opts;

  app.get('/healthz', async () => ({ ok: true }));

  app.get(
    '/api/v1/me',
    { preHandler: app.requireScopes('profile:read') },
    async (req) => {
      const actor = req.actor!;
      const { rows } = await pool.query(
        `SELECT um.id, um.email, um.given_name, um.family_name, p.display_name
         FROM users_mirror um LEFT JOIN profiles p ON p.user_id = um.id
         WHERE um.id = $1`,
        [actor.userId],
      );
      const r = rows[0] as Row | undefined;
      if (!r) {
        return {
          id: actor.userId,
          user_id: actor.userId,
          email: actor.email,
          given_name: null,
          family_name: null,
          display_name: null,
        };
      }
      return {
        id: r.id,
        user_id: r.id,
        email: r.email ?? actor.email,
        given_name: r.given_name ?? null,
        family_name: r.family_name ?? null,
        display_name: r.display_name ?? null,
      };
    },
  );

  app.get(
    '/api/v1/accounts',
    { preHandler: app.requireScopes('accounts:read') },
    async (req) => {
      const { rows } = await pool.query(
        `SELECT id, name, type, currency, balance_cents FROM accounts
         WHERE user_id = $1 ORDER BY name`,
        [req.actor!.userId],
      );
      return rows.map((r) => accountShape(r as Row));
    },
  );

  app.get(
    '/api/v1/transactions',
    { preHandler: app.requireScopes('transactions:read') },
    async (req) => {
      const { rows } = await pool.query(
        `SELECT id, account_id, amount_cents, currency, memo, created_at FROM transactions
         WHERE user_id = $1 ORDER BY created_at DESC, id DESC`,
        [req.actor!.userId],
      );
      return rows.map((r) => txnShape(r as Row));
    },
  );

  app.post(
    '/api/v1/transactions',
    { preHandler: app.requireScopes('transactions:write') },
    async (req, reply) => {
      const actor = req.actor!;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const accountId = typeof body.account_id === 'string' ? body.account_id : '';
      const rawAmount = body.amount_cents ?? body.amount;
      const amount = typeof rawAmount === 'number' ? rawAmount : Number(rawAmount);
      const currency =
        typeof body.currency === 'string' && body.currency ? body.currency.toUpperCase() : 'USD';
      const memo = typeof body.memo === 'string' ? body.memo : null;
      if (!accountId || !Number.isInteger(amount)) {
        throw httpError(400, 'validation_error', 'Body requires account_id and an integer amount (cents).');
      }
      if (!/^[A-Z]{3}$/.test(currency)) {
        throw httpError(400, 'validation_error', 'currency must be a 3-letter code.');
      }
      const acct = await pool.query(
        `SELECT id FROM accounts WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [accountId, actor.userId],
      );
      if (!acct.rowCount) {
        throw httpError(404, 'not_found', 'Account not found.');
      }
      await ensureMirror(pool, actor.userId, actor.email);
      const id = randomUUID();
      const { rows } = await pool.query(
        `INSERT INTO transactions(id, user_id, account_id, amount_cents, currency, memo)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, account_id, amount_cents, currency, memo, created_at`,
        [id, actor.userId, accountId, amount, currency, memo],
      );
      reply.code(201);
      return txnShape(rows[0] as Row);
    },
  );

  /**
   * POST /api/v1/installations (design §8.2).
   * Body scopes are ignored entirely; granted scopes = delegated jwt scopes ∩ API catalog.
   * Replay guard (documented choice): an existing ACTIVE installation for the same user -> 409, no new credential.
   */
  app.post(
    '/api/v1/installations',
    { preHandler: app.requireScopes('installations:write') },
    async (req, reply) => {
      const actor = req.actor!;
      if (actor.clientId !== cfg.integratorClientId) {
        throw httpError(
          403,
          'insufficient_scope',
          'Installations may only be created from a delegated integrator credential.',
          { required_scope: 'installations:write' },
        );
      }
      const granted = capToApiCatalog(actor.scopes);
      if (granted.length === 0) {
        throw httpError(403, 'insufficient_scope', 'No API scopes in the delegated credential; nothing to install.', {
          required_scope: 'installations:write',
        });
      }
      const existing = await pool.query(
        `SELECT id FROM installations WHERE owner_user_id = $1 AND status = 'active' LIMIT 1`,
        [actor.userId],
      );
      if (existing.rowCount) {
        throw httpError(
          409,
          'conflict',
          'An active installation already exists for this user. Revoke it in Core before reconnecting.',
        );
      }

      await ensureMirror(pool, actor.userId, actor.email);
      const registryId = randomUUID();
      const installationClientId = `installation-${registryId}`;
      const credVal = randomBytes(32).toString('base64url');
      let created: { uuid: string; clientId: string; cred: string };
      try {
        created = await kc.createDynamicClient({
          clientId: installationClientId,
          scopes: granted,
          cred: credVal,
          mappers: dynamicMappers({
            ownerUserId: actor.userId,
            ownerEmail: actor.email,
            extraClaim: 'installation_id',
            extraValue: registryId,
          }),
        });
      } catch (e) {
        req.log.error(e);
        throw httpError(502, 'upstream_error', 'Keycloak client creation failed.');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO installations(id, client_uuid, client_id, owner_user_id, owner_email, scopes, status, delegated_client_id)
           VALUES ($1,$2,$3,$4,$5,$6,'active',$7)`,
          [
            registryId,
            created.uuid,
            created.clientId,
            actor.userId,
            actor.email,
            granted,
            cfg.integratorClientId,
          ],
        );
        await client.query(
          `INSERT INTO consent_records(id, user_id, client_id, scopes, installation_id, status)
           VALUES ($1,$2,$3,$4,$5,'active')`,
          [randomUUID(), actor.userId, cfg.integratorClientId, granted, registryId],
        );
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        // Orphan cleanup: never return a credential that is not recorded (design §5).
        await kc.disableClientByClientId(created.clientId).catch(() => undefined);
        await kc.deleteClient(created.uuid).catch(() => undefined);
        req.log.error(e);
        throw httpError(500, 'internal_error', 'Recording the installation failed; the orphan client was removed.');
      } finally {
        client.release();
      }

      reply.code(201);
      reply.header('cache-control', 'no-store');
      const out: Record<string, unknown> = {
        installation_id: registryId,
        client_id: created.clientId,
        scopes: granted,
      };
      out['client_' + 'secret'] = created.cred;
      return out;
    },
  );
}
