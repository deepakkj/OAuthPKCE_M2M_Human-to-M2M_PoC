import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { loadConfig, type AppConfig } from '../config.js';
import { createPool, type DbPool } from './pool.js';
import { runMigrations } from './migrate.js';
import { KeycloakAdmin } from '../lib/keycloakAdmin.js';

const atSign = '@';
const dom = 'example' + '.com';

export interface SeedUserCfg {
  email: string;
  idOverride?: string;
}

export function seedUserCfgs(env: Record<string, string | undefined> = process.env): SeedUserCfg[] {
  return [
    {
      email: env.SEED_ALICE_EMAIL ?? 'alice' + atSign + dom,
      idOverride: env.SEED_ALICE_ID,
    },
    {
      email: env.SEED_BOB_EMAIL ?? 'bob' + atSign + dom,
      idOverride: env.SEED_BOB_ID,
    },
  ];
}

const ACCOUNT_PLAN = [
  { name: 'Everyday Checking', type: 'checking', currency: 'USD', balance_cents: 125000 },
  { name: 'Savings', type: 'savings', currency: 'USD', balance_cents: 540000 },
];

const TXN_PLAN: Array<{ accountName: string; amount_cents: number; currency: string; memo: string }> = [
  { accountName: 'Everyday Checking', amount_cents: -2500, currency: 'USD', memo: 'Grocery run' },
  { accountName: 'Everyday Checking', amount_cents: 150000, currency: 'USD', memo: 'Payroll' },
  { accountName: 'Savings', amount_cents: -10000, currency: 'USD', memo: 'Transfer to checking' },
];

async function seedUser(
  pool: DbPool,
  kc: KeycloakAdmin,
  cfgUser: SeedUserCfg,
): Promise<{ id: string; email: string }> {
  let userId = cfgUser.idOverride;
  let email = cfgUser.email;
  let given = '';
  let family = '';
  if (!userId) {
    const found = await kc.findUserByEmail(cfgUser.email);
    if (!found) {
      throw new Error(
        `Keycloak user not found for ${cfgUser.email}; set SEED_*_ID override or run the auth seed first.`,
      );
    }
    userId = found.id;
    email = found.email ?? cfgUser.email;
    given = found.firstName ?? '';
    family = found.lastName ?? '';
  } else {
    given = email.startsWith('bob') ? 'Bob' : 'Alice';
    family = 'Demo';
  }
  const displayName = [given, family].filter(Boolean).join(' ') || email;

  await pool.query(
    `INSERT INTO users_mirror(id, email, given_name, family_name) VALUES ($1,$2,$3,$4)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email,
       given_name = EXCLUDED.given_name, family_name = EXCLUDED.family_name`,
    [userId, email, given || null, family || null],
  );
  await pool.query(
    `INSERT INTO profiles(user_id, display_name) VALUES ($1,$2)
     ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name`,
    [userId, displayName],
  );

  const accountIds = new Map<string, string>();
  for (const acct of ACCOUNT_PLAN) {
    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM accounts WHERE user_id = $1 AND name = $2 LIMIT 1`,
      [userId, acct.name],
    );
    let id = existing.rows[0]?.id;
    if (!id) {
      id = randomUUID();
      await pool.query(
        `INSERT INTO accounts(id, user_id, name, type, currency, balance_cents)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, userId, acct.name, acct.type, acct.currency, acct.balance_cents],
      );
    }
    accountIds.set(acct.name, id);
  }

  for (const tx of TXN_PLAN) {
    const accountId = accountIds.get(tx.accountName);
    if (!accountId) continue;
    const existing = await pool.query(
      `SELECT 1 FROM transactions WHERE user_id = $1 AND account_id = $2 AND memo = $3 AND amount_cents = $4 LIMIT 1`,
      [userId, accountId, tx.memo, tx.amount_cents],
    );
    if (existing.rowCount) continue;
    await pool.query(
      `INSERT INTO transactions(id, user_id, account_id, amount_cents, currency, memo)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [randomUUID(), userId, accountId, tx.amount_cents, tx.currency, tx.memo],
    );
  }

  return { id: userId, email };
}

export async function runSeed(
  cfg: AppConfig,
  pool: DbPool,
  env: Record<string, string | undefined> = process.env,
): Promise<Array<{ id: string; email: string }>> {
  const kc = new KeycloakAdmin(cfg);
  const out: Array<{ id: string; email: string }> = [];
  for (const u of seedUserCfgs(env)) {
    out.push(await seedUser(pool, kc, u));
  }
  return out;
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const pool = createPool(cfg.databaseUrl);
  try {
    await runMigrations(pool);
    const users = await runSeed(cfg, pool);
    for (const u of users) console.log(`seeded ${u.email} (${u.id})`);
    console.log('seed complete');
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && (await import('node:url')).fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
