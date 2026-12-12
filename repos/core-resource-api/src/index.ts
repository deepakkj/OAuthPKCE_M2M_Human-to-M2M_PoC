import 'dotenv/config';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';

async function main(): Promise<void> {
  const cfg = loadConfig();
  const app = await buildApp({ cfg, logger: true });
  await app.listen({ port: cfg.port, host: '127.0.0.1' });
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
