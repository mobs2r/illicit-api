'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261018052000_garrys_lock_rules.sql'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const startup = fs.readFileSync(path.join(root, 'support/start-up.sql'), 'utf8');

test('Garry\'s Lock SQL stays in the chasterstrike schema and out of API boot', () => {
  assert.match(migration, /CREATE SCHEMA IF NOT EXISTS chasterstrike/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /SET LOCAL lock_timeout = '3s'/);
  assert.match(migration, /SET LOCAL statement_timeout = '60s'/);
  assert.match(migration, /REVOKE ALL ON SCHEMA chasterstrike FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /CREATE POLICY omerta_app_all/);
  assert.match(migration, /DROP POLICY IF EXISTS omerta_app_all/);
  assert.match(migration, /FOR ALL TO omerta_app USING \(true\) WITH CHECK \(true\)/);
  assert.match(migration, /garrys_lock_participants/);
  assert.match(migration, /garrys_lock_consequences/);
  assert.match(migration, /garrys_lock_consequences_rule_id/);
  assert.match(migration, /garrys_lock_consequences_event_id/);
  assert.match(migration, /garrys_lock_consequences_event_fk/);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS idx_locked_launch_sessions_bridge_token ON public\.locked_launch_sessions\(bridge_token_hash\) WHERE bridge_token_hash IS NOT NULL/);
  assert.match(migration, /minutes > 0 AND minutes <= 1440/);
  assert.match(migration, /CREATE ROLE omerta_app NOLOGIN NOBYPASSRLS/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /GRANT USAGE, SELECT ON SEQUENCE chasterstrike\.garrys_lock_events_id_seq TO omerta_app/);
  assert.match(migration, /n\.nspname = 'chasterstrike'/);
  assert.match(migration, /RAISE EXCEPTION 'public\.locked_launch_sessions is required/);
  const statements = migration.replace(/--[^\n]*/g, '');
  assert.doesNotMatch(statements, /SECURITY DEFINER/i);
  assert.doesNotMatch(statements, /GRANT\s+BYPASSRLS/i);
  assert.doesNotMatch(statements, /ALL SEQUENCES/i);
  assert.doesNotMatch(statements, /cs2_app/i);
  const boot = server.slice(server.indexOf('async function prepareAuthSchema'), server.indexOf('async function ensureAuthSchemaReady'));
  assert.doesNotMatch(boot, /20261018040000_garrys_lock_rules/);
  assert.doesNotMatch(boot, /20261018052000_garrys_lock_rules/);
  assert.doesNotMatch(boot, /garrys_lock_participants/);
  assert.doesNotMatch(startup, /garrys_lock_participants/);
  assert.doesNotMatch(startup, /garrys_lock_consequences/);
  assert.doesNotMatch(startup, /garrys_lock_servers/);
});
