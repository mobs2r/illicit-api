'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('peen fortress tables are locked down and the adult routes are wired', () => {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const migration = fs.readFileSync(path.join(__dirname, '../../supabase/migrations/20261017210200_peen_fortress.sql'), 'utf8');
  assert.equal(schema, migration);
  for (const table of ['peen_fortress_rules', 'peen_fortress_matches', 'peen_fortress_cursors', 'peen_fortress_bridge_events']) {
    assert.match(schema, new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`));
    assert.match(schema, new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon, authenticated`));
  }
  assert.equal((schema.match(/ENABLE ROW LEVEL SECURITY/g) || []).length, 4);
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  assert.match(server, /support\/tf2\/schema\.sql/);
  for (const route of [
    "app.get('/api/locked-launch/tf2/rules', requireUser, requireAdultAccess",
    "app.put('/api/locked-launch/tf2/rules', requireUser, requireAdultAccess",
    "app.get('/api/locked-launch/tf2/matches', requireUser, requireAdultAccess",
    "app.post('/api/locked-launch/tf2/demo', requireUser, requireAdultAccess",
    "app.post('/api/locked-launch/tf2/matches/:id/approve', requireUser, requireAdultAccess"
  ]) assert.match(server, new RegExp(route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(server, /peenFortressInterval/);
  const env = fs.readFileSync(path.join(__dirname, '../../.env.example'), 'utf8');
  for (const name of ['TF2_DISCOVERY_ENABLED', 'TF2_DEMO_PARSER_URL', 'TF2_DEMO_PARSER_TOKEN', 'TF2_MAX_DEMO_BYTES']) {
    assert.match(env, new RegExp(name));
  }
  assert.match(fs.readFileSync(path.join(__dirname, 'illicit-auto-record.cfg'), 'utf8'), /ds_autodelete 0/);
  assert.match(fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'), /services\/tf2-demo-parser\/Dockerfile/);
});
