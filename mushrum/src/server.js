import { loadConfig } from './config.js';
import { createPool, createDb } from './db.js';
import { buildApp } from './app.js';
import { startInlineCron } from './jobs.js';

const config = loadConfig();
const reader = createPool(config.readerDatabaseUrl);
const writer = createPool(config.databaseUrl);
const db = createDb({ reader, writer, ownerIds: config.ownerIds });
const app = buildApp({ config, db, log: { level: 'info' } });

if (config.inlineCron && writer) {
  startInlineCron(db, app.log);
}

const close = async () => {
  await app.close();
  await db.close();
};
process.on('SIGTERM', close);
process.on('SIGINT', close);

await app.listen({ port: config.port, host: '0.0.0.0' });
