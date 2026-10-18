'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261018051000_chasterstrike_classic_counterstrike.sql'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const service = fs.readFileSync(path.join(__dirname, 'service.js'), 'utf8');

test('classic CS tables live in the chasterstrike schema and are not created at boot', () => {
  assert.match(migration, /CREATE SCHEMA IF NOT EXISTS chasterstrike/);
  for (const table of ['locked_launch_servers', 'locked_launch_rules', 'locked_launch_optins', 'locked_launch_judgements']) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS chasterstrike\\.${table}`));
    assert.match(migration, new RegExp(`'${table}'`));
  }
  assert.match(migration, /table_name \|\| '_app'/);
  assert.equal((migration.match(/ENABLE ROW LEVEL SECURITY/g) || []).length, 1);
  assert.equal((migration.match(/FORCE ROW LEVEL SECURITY/g) || []).length, 1);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE, DELETE ON chasterstrike\.%I TO omerta_app/);
  assert.match(migration, /FOR ALL TO omerta_app USING \(true\) WITH CHECK \(true\)/);
  assert.match(migration, /REVOKE ALL ON chasterstrike\.%I FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /NOBYPASSRLS/);
  assert.match(migration, /SET LOCAL lock_timeout = '3s'/);
  assert.match(migration, /idx_locked_launch_servers_account[\s\S]*locked_launch_servers\(account_id\)/);
  assert.match(migration, /PRIMARY KEY \(account_id, game_id\)/);
  assert.match(migration, /session_id text PRIMARY KEY REFERENCES public\.locked_launch_sessions/);
  assert.match(migration, /UNIQUE \(session_id, event_key\)/);
  assert.doesNotMatch(migration, /cs2_app/);
  assert.doesNotMatch(server, /20261018051000_chasterstrike_classic_counterstrike/);
  assert.doesNotMatch(server, /20261018040000_chasterstrike_classic_counterstrike/);
  const prepare = server.slice(server.indexOf('async function prepareAuthSchema('), server.indexOf('async function ensureAuthSchemaReady('));
  assert.doesNotMatch(prepare, /chasterstrike\.locked_launch_servers|classic_counterstrike/);
  assert.doesNotMatch(service, /CREATE TABLE|ensureSchema|prepareAuthSchema/);
  assert.match(service, /chasterstrike\.locked_launch_judgements/);
});
