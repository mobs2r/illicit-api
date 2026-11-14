import { loadConfig } from './config.js';
import { createPool, createDb } from './db.js';
import { runTrustRollup } from './jobs.js';

const config = loadConfig();
const writer = createPool(config.databaseUrl);
const db = createDb({ reader: null, writer });
const days = await runTrustRollup(db);
console.log(JSON.stringify({ ok: true, days }));
await db.close();
