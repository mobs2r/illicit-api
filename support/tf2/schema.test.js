'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('peen fortress tables are locked down and the adult routes are wired', () => {
  assert.equal(fs.existsSync(path.join(__dirname, 'schema.sql')), false);
  const migration = fs.readFileSync(path.join(__dirname, '../../supabase/migrations/20261018050000_peen_fortress.sql'), 'utf8');
  assert.match(migration, /^SET LOCAL lock_timeout = '3s';\nSET LOCAL statement_timeout = '60s';/);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS peen_fortress_bridge_events_session ON chasterstrike\.peen_fortress_bridge_events\(session_id\)/);
  assert.doesNotMatch(migration, /cs2_app/);
  assert.match(migration, /'awaiting_approval', 'applying', 'applied'/);
  assert.match(migration, /CREATE SCHEMA IF NOT EXISTS chasterstrike/);
  for (const table of ['peen_fortress_rules', 'peen_fortress_matches', 'peen_fortress_cursors', 'peen_fortress_bridge_events', 'peen_fortress_session_rules', 'peen_fortress_verified_sources']) {
    assert.match(migration, new RegExp(`ALTER TABLE chasterstrike\\.${table} ENABLE ROW LEVEL SECURITY`));
    assert.match(migration, new RegExp(`ALTER TABLE chasterstrike\\.${table} FORCE ROW LEVEL SECURITY`));
    assert.match(migration, new RegExp(`REVOKE ALL ON chasterstrike\\.${table} FROM PUBLIC, anon, authenticated`));
    assert.match(migration, new RegExp(`CREATE POLICY omerta_app_all ON chasterstrike\\.${table}\\s+FOR ALL TO omerta_app USING \\(true\\) WITH CHECK \\(true\\)`));
  }
  assert.equal((migration.match(/ENABLE ROW LEVEL SECURITY/g) || []).length, 6);
  assert.equal((migration.match(/FORCE ROW LEVEL SECURITY/g) || []).length, 6);
  assert.match(migration, /'apply_unknown'/);
  assert.match(migration, /'apply_failed'/);
  assert.match(migration, /GRANT USAGE ON SCHEMA chasterstrike TO omerta_app/);
  assert.match(migration, /NOLOGIN NOBYPASSRLS/);
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  assert.doesNotMatch(server, /support\/tf2\/schema\.sql/);
  for (const route of [
    "app.get('/api/locked-launch/tf2/rules', requireUser, requireAdultAccess",
    "app.put('/api/locked-launch/tf2/rules', requireUser, requireAdultAccess",
    "app.get('/api/locked-launch/tf2/matches', requireUser, requireAdultAccess",
    "app.post('/api/locked-launch/tf2/demo', requireUser, requireAdultAccess",
    "app.post('/api/locked-launch/tf2/matches/:id/approve', requireUser, requireAdultAccess",
    "app.post('/api/locked-launch/tf2/sources/verify', requireUser, requireAdultAccess"
  ]) assert.match(server, new RegExp(route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(server, /peenFortressInterval/);
  const env = fs.readFileSync(path.join(__dirname, '../../.env.example'), 'utf8');
  for (const name of ['TF2_DISCOVERY_ENABLED', 'TF2_DEMO_PARSER_URL', 'TF2_DEMO_PARSER_TOKEN', 'TF2_MAX_DEMO_BYTES']) {
    assert.match(env, new RegExp(name));
  }
  assert.match(fs.readFileSync(path.join(__dirname, 'illicit-auto-record.cfg'), 'utf8'), /ds_autodelete 0/);
  assert.match(fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'), /services\/tf2-demo-parser\/Dockerfile/);
  const service = fs.readFileSync(path.join(__dirname, 'service.js'), 'utf8');
  assert.match(server, /tf2\/sources\/verify', requireUser, requireAdultAccess, \(req, res\) => peenFortress\.verifySource/);
  assert.doesNotMatch(server, /tf2\/sources\/verify', requireUser, requireAdultAccess, requireStaffOperator/);
  const factory = server.slice(server.indexOf('const peenFortress'), server.indexOf('const strikeCommands'));
  assert.doesNotMatch(factory, /isAdmin:/);
  assert.match(factory, /isReliefAdmin: accountId => isReliefAdmin\(accountId, pool\)/);
  assert.doesNotMatch(service, /deps\.isAdmin/);
  assert.match(service, /chaster_lock_id = \$3/);
  assert.match(service, /action_status NOT IN \('apply_unknown', 'apply_failed'\)/);
  assert.match(service, /INTERVAL '5 minutes'/);
  assert.match(service, /60 \* 1000/);
  assert.match(service, /approverRole !== 'staff'/);
  assert.match(service, /isReliefAdmin/);
  assert.match(service, /Only an admin can verify a TF2 source/);
  assert.match(service, /chasterstrike\.peen_fortress_matches/);
  assert.doesNotMatch(service, /(?<!chasterstrike\.)peen_fortress_/);
});