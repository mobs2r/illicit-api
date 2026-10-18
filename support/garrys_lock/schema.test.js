'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261018040000_garrys_lock_rules.sql'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const startup = fs.readFileSync(path.join(root, 'support/start-up.sql'), 'utf8');

test('Garry\'s Lock SQL stays in the chasterstrike schema and out of API boot', () => {
  assert.match(migration, /CREATE SCHEMA IF NOT EXISTS chasterstrike/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /CREATE POLICY omerta_app_all/);
  assert.match(migration, /FOR ALL TO omerta_app USING \(true\) WITH CHECK \(true\)/);
  assert.match(migration, /garrys_lock_participants/);
  assert.match(migration, /garrys_lock_consequences/);
  const statements = migration.replace(/--[^\n]*/g, '');
  assert.doesNotMatch(statements, /GRANT\s+BYPASSRLS/i);
  assert.doesNotMatch(statements, /FORCE ROW LEVEL SECURITY/i);
  assert.doesNotMatch(statements, /CREATE\s+ROLE/i);
  const boot = server.slice(server.indexOf('async function prepareAuthSchema'), server.indexOf('async function ensureAuthSchemaReady'));
  assert.doesNotMatch(boot, /20261018040000_garrys_lock_rules/);
  assert.doesNotMatch(boot, /garrys_lock_participants/);
  assert.doesNotMatch(startup, /garrys_lock_participants/);
  assert.doesNotMatch(startup, /garrys_lock_consequences/);
  assert.doesNotMatch(startup, /garrys_lock_servers/);
});
