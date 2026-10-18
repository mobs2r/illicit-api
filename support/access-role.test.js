'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { accessRole, accessRoleIsAdmin } = require('./access-role');

const OWNER = '76561199041513241';
const ILLICIT = 'b306bd00-43e4-46a2-a6b2-919b192f6145';
const sqlOf = (sql) => String(sql).replace(/\s+/g, ' ');

function dbOf(handlers) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql: sqlOf(sql), params });
      for (const [pattern, handler] of handlers) {
        if (sqlOf(sql).includes(pattern)) return handler(params);
      }
      throw new Error(`unexpected query: ${sqlOf(sql)}`);
    }
  };
}

test('core owner outranks a local admin flag and a chat moderator', async () => {
  const db = dbOf([
    ['FROM players p', () => ({ rows: [{ is_admin: true, moderator: true }] })],
    ['core.has_role', () => ({ rows: [{ owner: true, admin: true, moderator: true }] })]
  ]);
  assert.equal(await accessRole(OWNER, db, { ILLICIT_OWNER_IDS: '' }), 'owner');
  assert.equal(accessRoleIsAdmin('owner'), true);
  assert.equal(db.calls.some(call => call.sql.includes('core.product_accounts')), false);
});

test('players.is_admin and chat_moderators still grant admin and moderator', async () => {
  const admin = dbOf([
    ['FROM players p', () => ({ rows: [{ is_admin: true, moderator: false }] })],
    ['core.has_role', () => ({ rows: [{ owner: false, admin: false, moderator: false }] })]
  ]);
  assert.equal(await accessRole('76561198000000001', admin, { ILLICIT_OWNER_IDS: ILLICIT }), 'admin');
  const moderator = dbOf([
    ['FROM players p', () => ({ rows: [{ is_admin: false, moderator: true }] })],
    ['core.has_role', () => ({ rows: [{ owner: false, admin: false, moderator: false }] })]
  ]);
  assert.equal(await accessRole('76561198000000002', moderator, { ILLICIT_OWNER_IDS: ILLICIT }), 'moderator');
  assert.equal(accessRoleIsAdmin('moderator'), false);
  assert.equal(admin.calls.some(call => call.sql.includes('core.product_accounts')), false);
});

test('the owner env list is used only when core.has_role throws', async () => {
  const down = dbOf([
    ['FROM players p', () => ({ rows: [{ is_admin: false, moderator: false }] })],
    ['core.has_role', () => { throw new Error('function core.has_role does not exist'); }],
    ['core.product_accounts', () => ({ rows: [{ illicit_id: ILLICIT }] })]
  ]);
  assert.equal(await accessRole(OWNER, down, { ILLICIT_OWNER_IDS: ` ${ILLICIT.toUpperCase()} ` }), 'owner');

  const listedButLive = dbOf([
    ['FROM players p', () => ({ rows: [{ is_admin: false, moderator: false }] })],
    ['core.has_role', () => ({ rows: [{ owner: false, admin: false, moderator: false }] })],
    ['core.product_accounts', () => { throw new Error('fallback must not run'); }]
  ]);
  assert.equal(await accessRole(OWNER, listedButLive, { ILLICIT_OWNER_IDS: ILLICIT }), null);

  const other = dbOf([
    ['FROM players p', () => ({ rows: [{ is_admin: true, moderator: false }] })],
    ['core.has_role', () => { throw new Error('function core.has_role does not exist'); }],
    ['core.product_accounts', () => ({ rows: [{ illicit_id: '11111111-1111-1111-1111-111111111111' }] })]
  ]);
  assert.equal(await accessRole(OWNER, other, { ILLICIT_OWNER_IDS: ILLICIT }), null);
});

test('a has_role error gives a non-owner no role even when local flags are set', async () => {
  const stranger = dbOf([
    ['FROM players p', () => ({ rows: [{ is_admin: true, moderator: true }] })],
    ['core.has_role', () => { throw new Error('function core.has_role(text, text, text) does not exist'); }],
    ['core.product_accounts', () => ({ rows: [{ illicit_id: '11111111-1111-1111-1111-111111111111' }] })]
  ]);
  assert.equal(await accessRole('76561198000000009', stranger, { ILLICIT_OWNER_IDS: ILLICIT }), null);
  assert.equal(stranger.calls[1].params[0], 'omerta');
});

test('a deleted account and a failed fallback do not invent a role', async () => {
  const deleted = dbOf([
    ['FROM players p', () => ({ rows: [] })]
  ]);
  assert.equal(await accessRole(OWNER, deleted, { ILLICIT_OWNER_IDS: ILLICIT }), null);
  assert.equal(deleted.calls.length, 1);
  const broken = dbOf([
    ['FROM players p', () => ({ rows: [{ is_admin: false, moderator: false }] })],
    ['core.has_role', () => { throw new Error('down'); }],
    ['core.product_accounts', () => { throw new Error('down'); }]
  ]);
  assert.equal(await accessRole(OWNER, broken, { ILLICIT_OWNER_IDS: ILLICIT }), null);
});

test('the migration is the role source and Omerta only reads it', () => {
  const root = path.join(__dirname, '..');
  const sql = fs.readFileSync(path.join(root, 'supabase/migrations/20261018153000_core_account_roles.sql'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS core\.account_roles/);
  assert.match(sql, /CHECK \(role IN \('owner', 'admin', 'moderator'\)\)/);
  assert.match(sql, /COALESCE\(product, '\*'\)/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /SET search_path = core, pg_temp/);
  assert.match(sql, /FROM core\.product_accounts pa/);
  assert.doesNotMatch(sql, /INSERT INTO core\.product_accounts/i);
  assert.match(sql, /a\.illicit_id = illicit/);
  assert.doesNotMatch(sql, /a\.id = illicit/);
  assert.match(sql, /REFERENCES core\.accounts\(illicit_id\) ON DELETE CASCADE/);
  assert.match(sql, /illicit_id uuid primary key, created_at timestamptz, status text, is_staff boolean/);
  assert.match(sql, /SET LOCAL lock_timeout = '3s'/);
  assert.match(sql, /SET LOCAL statement_timeout = '60s'/);
  assert.doesNotMatch(sql, /^\s*BEGIN\s*;/m);
  assert.doesNotMatch(sql, /^\s*COMMIT\s*;/m);
  assert.match(sql, /product IN \(\s*'omerta', 'atlantis', 'codcity', 'gknuckle', 'cs2', 'vandambash', 'vandamebash'/);
  assert.match(sql, /Re-grant EXECUTE to trust_desk once that role is created/);
  assert.match(sql, /a\.is_staff IS TRUE/);
  assert.match(sql, /ar\.role = 'owner'/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE POLICY account_roles_owner_only/);
  assert.match(sql, /USING \(false\)/);
  assert.match(sql, /WITH CHECK \(false\)/);
  assert.match(sql, /b306bd00-43e4-46a2-a6b2-919b192f6145/);
  assert.match(sql, /ON CONFLICT \(illicit_id, role, \(COALESCE\(product, '\*'\)\)\) DO NOTHING/);
  for (const role of ['omerta_app', 'codcity_app', 'gknuckle_app', 'core_api', 'mushrum_reader', 'trust_checker', 'trust_desk']) {
    assert.match(sql, new RegExp(role));
  }
  assert.match(sql, /pg_roles WHERE rolname = target/);
  assert.doesNotMatch(server, /20261018153000_core_account_roles\.sql/);

  const staff = server.slice(server.indexOf('async function requireStaffOperator'), server.indexOf('async function requireAdultAccess'));
  assert.match(staff, /accessRole\(req\.steamId, pool\)/);
  assert.match(staff, /role === 'owner' \|\| role === 'admin'/);
  assert.match(staff, /is_admin/);
  const adult = server.slice(server.indexOf('async function accountHasAdultAccess('), server.indexOf('function sanitizeProfileNameColor('));
  assert.doesNotMatch(adult, /accessRole|has_role|ILLICIT_OWNER|is_admin/);
  assert.match(server, /isAdmin: async steamId => accessRoleIsAdmin\(await accessRole\(steamId, pool\)\)/);
  assert.match(server, /createChatModeration\(pool, \{ accessRole \}\)/);
  const privateRole = server.slice(server.indexOf("Resolves core.has_role with product 'omerta'"), server.indexOf("app.get('/api/private/balance/:steamId'"));
  assert.match(privateRole, /requireApiKey/);
  assert.match(privateRole, /product 'omerta'/);
  assert.match(privateRole, /has_role\('codcity', steamId\) is false/);
  const deletion = server.slice(server.indexOf("app.delete('/api/me/account'"), server.indexOf("app.delete('/api/chaster/disconnect'"));
  assert.match(deletion, /leaves the core owner role in place/);
  assert.doesNotMatch(deletion, /DELETE FROM core\.account_roles/);
  assert.match(deletion, /is_admin = false/);
});
