import 'dotenv/config';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { PgRepo, createPool } from './db/pool.js';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
const repo = new PgRepo(pool);
const app = await buildApp({ config, repo });

await app.listen({ port: config.port, host: '127.0.0.1' });
console.log(`integrator-app-b listening on http://localhost:${config.port}`);

async function shutdown(): Promise<void> {
  await app.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
