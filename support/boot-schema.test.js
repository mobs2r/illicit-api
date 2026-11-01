'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  MIGRATE_LOCK_TIMEOUT_MS,
  MIGRATE_STATEMENT_TIMEOUT_MS,
  migrationUrl,
  searchPathFor,
  PLAYER_SCHEMA_PROBE
} = require('./migrate');
const {
  HELD_MIGRATIONS,
  TAIL_MIGRATION_FILES,
  migrationFilesToRun,
  sqlFilesToRun,
  startupSqlWithTimeouts,
  STARTUP_LOCK_TIMEOUT,
  STARTUP_STATEMENT_TIMEOUT
} = require('./schema-bootstrap');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const bootstrap = fs.readFileSync(path.join(__dirname, 'schema-bootstrap.js'), 'utf8');
const DDL = /\b(CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE)\b/;

function functionBody(name, nextNeedle) {
  const start = server.indexOf(`async function ${name}(`);
  const end = server.indexOf(nextNeedle, start + 1);
  assert.ok(start >= 0, `${name} is missing`);
  assert.ok(end > start, `${nextNeedle} is missing after ${name}`);
  return server.slice(start, end);
}

test('boot checks do not run DDL', () => {
  const product = functionBody('verifyDatabaseProduct', 'async function ensureAuthSchemaReady(');
  const ready = functionBody('ensureAuthSchemaReady', 'async function verifyAccountIdColumnTypes(');
  const columns = functionBody('verifyAccountIdColumnTypes', 'function sensitiveValueKey(');
  const arcadeStart = server.indexOf('async function ensureArcadeEconomyTables(');
  const arcadeEnd = server.indexOf('\nensureArcadeEconomyTables();', arcadeStart);
  assert.ok(arcadeStart >= 0 && arcadeEnd > arcadeStart);
  const arcade = server.slice(arcadeStart, arcadeEnd);
  for (const [name, body] of [
    ['verifyDatabaseProduct', product],
    ['ensureAuthSchemaReady', ready],
    ['verifyAccountIdColumnTypes', columns],
    ['ensureArcadeEconomyTables', arcade]
  ]) {
    assert.doesNotMatch(body, DDL, name);
  }
  assert.match(product, /current_schema\(\)/);
  assert.match(product, /to_regclass\('players'\)/);
  assert.doesNotMatch(product, /public\.players/);
  assert.doesNotMatch(server, /ensureSessionTable\(/);
  assert.doesNotMatch(server, /applyBootDdl\(/);
});

test('migrate owns the boot DDL and chooses a schema from qualified probes', () => {
  assert.match(bootstrap, /CREATE TABLE/);
  assert.match(fs.readFileSync(path.join(__dirname, 'migrate.js'), 'utf8'), /applyBootDdl\(/);
  assert.equal(migrationUrl({}), '');
  assert.equal(migrationUrl({ POSTGRES_URL: 'postgres://fallback' }), 'postgres://fallback');
  assert.equal(migrationUrl({ SUPABASE_DB_URL: 'postgres://supabase', POSTGRES_URL: 'postgres://fallback' }), 'postgres://supabase');
  assert.equal(migrationUrl({ DATABASE_URL: 'postgres://app', SUPABASE_DB_URL: 'postgres://supabase' }), 'postgres://app');
  assert.equal(migrationUrl({
    MIGRATION_DATABASE_URL: 'postgres://owner',
    DATABASE_URL: 'postgres://app'
  }), 'postgres://owner');
  assert.equal(searchPathFor({ omerta_players: true, public_players: true }), 'omerta, public');
  assert.equal(searchPathFor({ public_players: true }), 'public, omerta');
  assert.equal(searchPathFor({ omerta_schema: true }), 'omerta, public');
  assert.equal(searchPathFor({}), 'public');
  assert.match(PLAYER_SCHEMA_PROBE, /to_regclass\('omerta\.players'\)/);
  assert.match(PLAYER_SCHEMA_PROBE, /to_regclass\('public\.players'\)/);
});

test('migrate ledger names every migration on disk and the PR 180 bot migrations', () => {
  const onDisk = fs.readdirSync(path.join(root, 'supabase/migrations')).filter(name => name.endsWith('.sql')).sort();
  assert.ok(onDisk.length > 0);
  const run = migrationFilesToRun();
  const runSet = new Set(run);
  const heldSet = new Set(HELD_MIGRATIONS);
  assert.equal(runSet.size, run.length, 'migrate list has a duplicate');
  assert.equal(heldSet.size, HELD_MIGRATIONS.length, 'HELD list has a duplicate');
  assert.match(bootstrap, /moves out of HELD only with owner approval/);
  for (const name of onDisk) {
    const inRun = runSet.has(name);
    const inHeld = heldSet.has(name);
    assert.equal(inRun || inHeld, true, `${name} is in neither the migrate list nor HELD`);
    assert.equal(inRun && inHeld, false, `${name} is in both the migrate list and HELD`);
  }
  for (const name of [...run, ...HELD_MIGRATIONS]) {
    assert.ok(onDisk.includes(name), `${name} is listed but not on disk`);
  }
  assert.ok(TAIL_MIGRATION_FILES.includes('20261018140000_bot_developer.sql'));
  assert.ok(TAIL_MIGRATION_FILES.includes('20261018200000_bot_admin_disable_and_ai_claims.sql'));
  const wallet = run.indexOf('20261009180423_gknuckle_bugz_wallet.sql');
  assert.equal(run[wallet + 1], '20261018050000_peen_fortress.sql');
  for (const held of [
    '20261018160000_mushrum_cloud.sql',
    '20261018170000_trust_enable_reads.sql',
    '20261018171000_trust_cases.sql'
  ]) {
    assert.equal(runSet.has(held), false, held);
    assert.equal(heldSet.has(held), true, held);
    assert.equal(TAIL_MIGRATION_FILES.includes(held), false, held);
  }
  assert.doesNotMatch(server, /20261018140000_bot_developer\.sql/);
  assert.doesNotMatch(server, /20261018200000_bot_admin_disable_and_ai_claims\.sql/);
  const applyStart = bootstrap.indexOf('async function applyMigrationFiles(');
  const applyEnd = bootstrap.indexOf('async function runOptionalAuthSchemaQuery(', applyStart);
  const applyBody = bootstrap.slice(applyStart, applyEnd);
  assert.match(applyBody, /BEGIN/);
  assert.match(applyBody, /COMMIT/);
  assert.match(applyBody, /is HELD and is not applied by migrate/);
});

test('migrate --dry-run prints the files it would apply and skips HELD', () => {
  const env = { ...process.env };
  delete env.MIGRATION_DATABASE_URL;
  delete env.DATABASE_URL;
  delete env.SUPABASE_DB_URL;
  delete env.POSTGRES_URL;
  const result = spawnSync(process.execPath, [path.join(__dirname, 'migrate.js'), '--dry-run'], {
    cwd: root,
    env,
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split('\n');
  assert.deepEqual(lines, [...sqlFilesToRun()]);
  assert.equal(lines[0], 'support/start-up.sql');
  assert.ok(lines.includes('supabase/migrations/20261018050000_peen_fortress.sql'));
  assert.ok(lines.includes('supabase/migrations/20261018140000_bot_developer.sql'));
  for (const held of HELD_MIGRATIONS) {
    assert.equal(lines.some(line => line.endsWith(held)), false, held);
    assert.equal(result.stderr.includes(held), false, held);
  }
});

test('start-up.sql transactions get lock and statement timeouts', () => {
  const startup = fs.readFileSync(path.join(root, 'support/start-up.sql'), 'utf8');
  assert.match(startup, /DELETE FROM/);
  assert.match(startup, /DROP TABLE IF EXISTS/);
  assert.match(startup, /\bUPDATE\b/);
  const begins = startup.match(/^BEGIN;/gm);
  assert.ok(begins && begins.length >= 1);
  const wrapped = startupSqlWithTimeouts(startup);
  assert.equal(wrapped.match(new RegExp(`SET LOCAL lock_timeout = '${STARTUP_LOCK_TIMEOUT}';`, 'g')).length, begins.length);
  assert.equal(wrapped.match(new RegExp(`SET LOCAL statement_timeout = '${STARTUP_STATEMENT_TIMEOUT}';`, 'g')).length, begins.length);
  assert.equal(STARTUP_LOCK_TIMEOUT, '5s');
  assert.equal(STARTUP_STATEMENT_TIMEOUT, '60s');
  assert.match(fs.readFileSync(path.join(__dirname, 'migrate.js'), 'utf8'), /MIGRATION_DATABASE_URL/);
  assert.equal(MIGRATE_LOCK_TIMEOUT_MS, 5000);
  assert.equal(MIGRATE_STATEMENT_TIMEOUT_MS, 60000);
  const migrateSource = fs.readFileSync(path.join(__dirname, 'migrate.js'), 'utf8');
  assert.match(migrateSource, /lock_timeout: MIGRATE_LOCK_TIMEOUT_MS/);
  assert.match(migrateSource, /statement_timeout: MIGRATE_STATEMENT_TIMEOUT_MS/);
  assert.match(startup, /acquired_at < TIMESTAMPTZ '2026-08-23 12:49:42-06'/);
  assert.match(startup, /fdad8ab/);
  const wearReset = startup.slice(startup.indexOf('randomized-wear vendor'), startup.indexOf('DO $$', startup.indexOf('randomized-wear vendor')));
  assert.match(wearReset, /acquired_at IS NULL OR acquired_at < TIMESTAMPTZ '2026-08-23 12:49:42-06'/);
});

function fakeDb({ failOn } = {}) {
  const log = [];
  let n = 0;
  const makeClient = id => ({
    query: async sql => {
      log.push({ on: id, sql: /^(BEGIN|COMMIT|ROLLBACK)$/.test(sql) ? sql : 'FILE' });
      if (failOn && sql !== 'ROLLBACK' && sql.includes(failOn)) throw new Error('boom');
    },
    release: () => log.push({ on: id, sql: 'release' })
  });
  return {
    log,
    // Each query straight on the pool would land on a new connection.
    query: async sql => { n += 1; log.push({ on: `pool-${n}`, sql }); },
    connect: async () => { n += 1; return makeClient(`client-${n}`); }
  };
}

test('migrate runs BEGIN, the file and COMMIT on one borrowed client, then releases it', async () => {
  const { applyMigrationFiles } = require('./schema-bootstrap');
  const file = TAIL_MIGRATION_FILES[0];
  const db = fakeDb();
  await applyMigrationFiles([file], db);
  assert.deepEqual(db.log.map(entry => entry.sql), ['BEGIN', 'FILE', 'COMMIT', 'release']);
  assert.equal(new Set(db.log.map(entry => entry.on)).size, 1);
  assert.match(db.log[0].on, /^client-/);
});

test('a failing migration rolls back on the same client and still releases it', async () => {
  const { applyMigrationFiles } = require('./schema-bootstrap');
  const file = TAIL_MIGRATION_FILES[0];
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase/migrations', file), 'utf8');
  const db = fakeDb({ failOn: sql.slice(0, 40) });
  await assert.rejects(applyMigrationFiles([file], db), /boom/);
  assert.deepEqual(db.log.map(entry => entry.sql), ['BEGIN', 'FILE', 'ROLLBACK', 'release']);
  assert.equal(new Set(db.log.map(entry => entry.on)).size, 1);
});

test('migrate uses a client it was handed as is and does not release it', async () => {
  const { applyMigrationFiles } = require('./schema-bootstrap');
  const db = fakeDb();
  const client = await db.connect();
  db.log.length = 0;
  let released = false;
  await applyMigrationFiles([TAIL_MIGRATION_FILES[0]], { query: client.query, release: () => { released = true; } });
  assert.deepEqual(db.log.map(entry => entry.sql), ['BEGIN', 'FILE', 'COMMIT']);
  assert.equal(released, false);
});
