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
  const coreCall = stranger.calls.find(call => call.sql.includes('core.has_role'));
  assert.equal(coreCall.params[0], 'omerta');
  assert.equal(stranger.calls.some(call => call.sql.includes('ORDER BY linked_at')), true);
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

// A failed statement inside BEGIN aborts every later statement until ROLLBACK
// or ROLLBACK TO SAVEPOINT. Account deletion and chat moderation pass that
// open client into accessRole.
function openTransaction(handlers) {
  let aborted = false;
  const calls = [];
  return {
    calls,
    aborted: () => aborted,
    async query(sql, params) {
      const text = sqlOf(sql);
      calls.push({ sql: text, params });
      if (text.startsWith('SAVEPOINT')) return { rows: [] };
      if (text.startsWith('ROLLBACK TO SAVEPOINT')) {
        aborted = false;
        return { rows: [] };
      }
      if (text.startsWith('RELEASE SAVEPOINT')) return { rows: [] };
      if (aborted) {
        throw new Error('current transaction is aborted, commands ignored until end of transaction block');
      }
      try {
        for (const [pattern, handler] of handlers) {
          if (text.includes(pattern)) return handler(params);
        }
        throw new Error(`unexpected query: ${text}`);
      } catch (err) {
        aborted = true;
        throw err;
      }
    }
  };
}

test('a has_role failure rolls back to a savepoint so the caller transaction continues', async () => {
  const missing = new Error('function core.has_role(text, text, text) does not exist');
  const deletion = openTransaction([
    ['FROM players p', () => ({ rows: [{ is_admin: true, moderator: false }] })],
    ['core.has_role', () => { throw missing; }],
    ['core.product_accounts', () => ({ rows: [{ illicit_id: '11111111-1111-1111-1111-111111111111' }] })],
    ['user_inventory', () => ({ rows: [{ count: 3 }] })]
  ]);
  assert.equal(await accessRole(OWNER, deletion, { ILLICIT_OWNER_IDS: ILLICIT }), null);
  const inventory = await deletion.query(
    'SELECT COALESCE(SUM(quantity), 0)::int AS count FROM user_inventory WHERE steam_id = $1',
    [OWNER]
  );
  assert.equal(inventory.rows[0].count, 3);
  assert.equal(deletion.aborted(), false);
  assert.equal(deletion.calls.some(call => call.sql.startsWith('ROLLBACK TO SAVEPOINT access_role_core')), true);

  const owner = openTransaction([
    ['FROM players p', () => ({ rows: [{ is_admin: false, moderator: false }] })],
    ['core.has_role', () => { throw missing; }],
    ['core.product_accounts', () => ({ rows: [{ illicit_id: ILLICIT }] })],
    ['follow-up', () => ({ rows: [{ ok: true }] })]
  ]);
  assert.equal(await accessRole(OWNER, owner, { ILLICIT_OWNER_IDS: ILLICIT }), 'owner');
  assert.equal((await owner.query('SELECT 1 AS ok FROM follow-up', [])).rows[0].ok, true);
  assert.equal(owner.aborted(), false);
});

test('a pool lookup skips the savepoint and still fail-closes', async () => {
  const autocommit = dbOf([
    ['FROM players p', () => ({ rows: [{ is_admin: true, moderator: true }] })],
    ['SAVEPOINT', () => { throw new Error('SAVEPOINT can only be used in transaction blocks'); }],
    ['core.has_role', () => { throw new Error('permission denied for function has_role'); }],
    ['core.product_accounts', () => ({ rows: [{ illicit_id: ILLICIT }] })]
  ]);
  assert.equal(await accessRole(OWNER, autocommit, { ILLICIT_OWNER_IDS: ILLICIT }), 'owner');
  assert.equal(autocommit.calls.some(call => call.sql.startsWith('ROLLBACK')), false);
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
  assert.match(sql, /Supabase CLI does not wrap migrations in a transaction/);
  assert.match(sql, /psql -1 -v ON_ERROR_STOP=1 -f supabase\/migrations\/20261018153000_core_account_roles\.sql/);
  assert.match(sql, /ALTER TABLE core\.account_roles OWNER TO postgres/);
  assert.match(sql, /ALTER FUNCTION core\.has_role\(text, text, text\) OWNER TO postgres/);
  assert.match(sql, /p_role IS NULL OR p_role NOT IN \('owner', 'admin', 'moderator'\)/);
  assert.match(sql, /ORDER BY pa\.linked_at/);
  assert.match(sql, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE core\.accounts, core\.product_accounts, core\.external_ids FROM core_api/);
  assert.match(sql, /GRANT SELECT ON TABLE core\.accounts, core\.product_accounts, core\.external_ids TO core_api/);
  assert.match(sql, /GRANT UPDATE \(status\) ON TABLE core\.accounts TO core_api/);
  assert.match(sql, /to_regprocedure\('core\.resolve_account\(text, text\)'\) IS NULL/);
  assert.match(sql, /RAISE EXCEPTION 'core\.resolve_account\(text, text\) is missing/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION core\.resolve_account\(text, text\) TO core_api/);
  assert.match(sql, /to_regprocedure\('core\.link_external_id\(uuid, text, text, text\)'\) IS NULL/);
  assert.match(sql, /RAISE EXCEPTION 'core\.link_external_id\(uuid, text, text, text\) is missing/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION core\.link_external_id\(uuid, text, text, text\) TO core_api/);
  const revokeAt = sql.indexOf('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE core.accounts');
  const linkCheckAt = sql.indexOf("to_regprocedure('core.link_external_id(uuid, text, text, text)')");
  assert.ok(linkCheckAt > 0 && linkCheckAt < revokeAt);
  assert.doesNotMatch(sql, /CREATE (OR REPLACE )?FUNCTION core\.\w*(set_staff|remap|link_product)/i);
  assert.match(sql, /REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE core\.account_roles FROM PUBLIC/);
  assert.match(sql, /rolname <> 'postgres'/);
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
  assert.match(privateRole, /rateLimit\(`private-access-role:\$\{keyId\}`, 60 \* 1000, 60\)/);
  assert.match(privateRole, /Too many access-role lookups/);
  assert.ok(privateRole.indexOf('rateLimit(') < privateRole.indexOf('Invalid SteamID64'));
  const deletion = server.slice(server.indexOf("app.delete('/api/me/account'"), server.indexOf("app.delete('/api/chaster/disconnect'"));
  assert.match(deletion, /leaves the core owner role in place/);
  assert.doesNotMatch(deletion, /DELETE FROM core\.account_roles/);
  assert.match(deletion, /is_admin = false/);
});
