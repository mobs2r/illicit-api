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
const { startupSqlWithTimeouts, STARTUP_LOCK_TIMEOUT, STARTUP_STATEMENT_TIMEOUT } = require('./schema-bootstrap');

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
  const onDisk = fs.readdirSync(path.join(root, 'supabase/migrations')).filter(name => name.endsWith('.sql'));
  assert.ok(onDisk.length > 0);
  for (const name of onDisk) {
    assert.match(bootstrap, new RegExp(name.replace(/\./g, '\\.')), name);
  }
  assert.match(bootstrap, /20261018140000_bot_developer\.sql/);
  assert.match(bootstrap, /20261018200000_bot_admin_disable_and_ai_claims\.sql/);
  assert.doesNotMatch(server, /20261018140000_bot_developer\.sql/);
  assert.doesNotMatch(server, /20261018200000_bot_admin_disable_and_ai_claims\.sql/);
  const applyStart = bootstrap.indexOf('async function applyMigrationFiles(');
  const applyEnd = bootstrap.indexOf('async function runOptionalAuthSchemaQuery(', applyStart);
  const applyBody = bootstrap.slice(applyStart, applyEnd);
  assert.match(applyBody, /BEGIN/);
  assert.match(applyBody, /COMMIT/);
  const callStart = bootstrap.indexOf('await applyMigrationFiles([');
  const callEnd = bootstrap.indexOf(']);', callStart);
  const call = bootstrap.slice(callStart, callEnd);
  assert.match(call, /20261018140000_bot_developer\.sql/);
  assert.match(call, /20261018200000_bot_admin_disable_and_ai_claims\.sql/);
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
