import 'dotenv/config';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const cfg = loadConfig();
const app = buildApp({ config: cfg, logger: true });

await app.listen({ port: cfg.port, host: '127.0.0.1' });
app.log.info(
  'user-app-a listening on http://127.0.0.1:' +
    cfg.port +
    ' client_id=' +
    (cfg.clientId || '(not configured)'),
);
