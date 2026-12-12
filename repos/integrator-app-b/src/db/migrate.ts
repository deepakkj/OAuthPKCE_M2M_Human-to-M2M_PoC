import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool } from './pool.js';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? 'postgres://localhost:5432/integrator';
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = path.join(here, '..', '..', 'db', 'migrations');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const pool = createPool(databaseUrl);
  try {
    for (const file of files) {
      const sql = await readFile(path.join(dir, file), 'utf8');
      await pool.query(sql);
      console.log(`migrated ${file}`);
    }
    console.log(`db:migrate done (${files.length} file(s))`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`db:migrate failed - ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
