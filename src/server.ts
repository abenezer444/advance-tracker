import { Pool } from 'pg';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { applySchema } from './store.ts';

const config = loadConfig(process.env);
const pool = new Pool({ connectionString: config.databaseUrl });
await applySchema(pool);

const app = createApp({ pool, behindAfterDays: config.behindAfterDays, now: () => new Date() });
app.listen(config.port, () => {
  console.log(`advance tracker listening on port ${config.port}`);
});
