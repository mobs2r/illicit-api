'use strict';

const { applyBootDdl, HELD_MIGRATIONS, sqlFilesToRun } = require('./schema-bootstrap');

// Qualified names are required here. They choose the schema that already owns
// Omerta's players table during the public -> omerta move. Unqualified lookup
// would follow search_path and could not tell the two apart.
const PLAYER_SCHEMA_PROBE = `
  SELECT to_regclass('omerta.players') IS NOT NULL AS omerta_players,
         to_regclass('public.players') IS NOT NULL AS public_players,
         EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'omerta') AS omerta_schema
`;

// Session startup parameters, in milliseconds. They cover every statement on
// the migrate connection, including the DDL that follows start-up.sql.
const MIGRATE_LOCK_TIMEOUT_MS = 5000;
const MIGRATE_STATEMENT_TIMEOUT_MS = 60000;

function migrationUrl(env = process.env) {
  // Railway runs `npm start` only. The pre-deploy command is `npm run migrate`,
  // and that command needs this owner URL. DATABASE_URL stays the app role.
  return env.MIGRATION_DATABASE_URL || env.DATABASE_URL || env.SUPABASE_DB_URL || env.POSTGRES_URL || '';
}

function searchPathFor(row = {}) {
  if (row.omerta_players) return 'omerta, public';
  if (row.public_players) return 'public, omerta';
  if (row.omerta_schema) return 'omerta, public';
  return 'public';
}

async function selectSearchPath(client) {
  const { rows } = await client.query(PLAYER_SCHEMA_PROBE);
  const searchPath = searchPathFor(rows[0]);
  await client.query("SELECT set_config('search_path', $1, false)", [searchPath]);
  return searchPath;
}

function sessionTtlDays(env) {
  return Math.max(1, Math.min(365, parseInt(env.WEB_SESSION_TTL_DAYS, 10) || 1));
}

function webfishingTokenTtlDays(env) {
  return Math.max(7, Math.min(365, parseInt(env.WEBFISHING_TOKEN_TTL_DAYS, 10) || 180));
}

async function migrate(env = process.env) {
  const { Pool } = require('pg');
  const connectionString = migrationUrl(env);
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL or DATABASE_URL is required');
  const pool = new Pool({
    connectionString,
    ssl: env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    max: 1,
    connectionTimeoutMillis: 10000,
    lock_timeout: MIGRATE_LOCK_TIMEOUT_MS,
    statement_timeout: MIGRATE_STATEMENT_TIMEOUT_MS
  });
  const client = await pool.connect();
  try {
    const searchPath = await selectSearchPath(client);
    console.log(`migrate search_path=${searchPath}`);
    await applyBootDdl(client, {
      sessionTtlDays: sessionTtlDays(env),
      webfishingTokenTtlDays: webfishingTokenTtlDays(env)
    });
    console.log('migrate complete');
  } finally {
    client.release();
    await pool.end();
  }
}

function printDryRun() {
  for (const file of sqlFilesToRun()) console.log(file);
}

if (require.main === module) {
  if (process.argv.includes('--dry-run')) {
    printDryRun();
  } else {
    migrate().catch((err) => {
      console.error('migrate failed:', err.message);
      process.exitCode = 1;
    });
  }
}

module.exports = {
  HELD_MIGRATIONS,
  MIGRATE_LOCK_TIMEOUT_MS,
  MIGRATE_STATEMENT_TIMEOUT_MS,
  PLAYER_SCHEMA_PROBE,
  migrate,
  migrationUrl,
  printDryRun,
  searchPathFor,
  selectSearchPath,
  sqlFilesToRun
};
