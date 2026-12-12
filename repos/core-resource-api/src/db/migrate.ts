import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, type DbPool } from './pool.js';

export function migrationsDir(): string {
  // src/db/migrate.ts (tsx) and dist/db/migrate.js (built) both sit two levels below repo root.
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, '..', '..', 'db', 'migrations');
}

export async function runMigrations(pool: DbPool): Promise<string[]> {
  const dir = migrationsDir();
  const files = (await readdir(dir)).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
  const applied: string[] = [];
  for (const f of files) {
    const sql = await readFile(join(dir, f), 'utf8');
    await pool.query(sql);
    applied.push(f);
  }
  return applied;
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL ?? 'postgres://localhost:5432/core';
  const pool = createPool(url);
  try {
    const applied = await runMigrations(pool);
    console.log(`migrations applied (idempotent): ${applied.join(', ') || '(none)'}`);
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
