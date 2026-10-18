'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { noteCoreIdentity, syncCoreIdentity } = require('./core-identity');

function dbOf(handler) {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      calls.push({ sql, params });
      return handler(sql, params);
    }
  };
}

test('core identity does nothing unless the flag is exactly 1', async () => {
  const db = dbOf(async () => ({ rows: [] }));
  const result = await syncCoreIdentity(db, {
    productAccountId: 'account-1',
    provider: 'steam',
    externalId: 'steam-1'
  }, { CORE_IDENTITY: 'true' });
  assert.equal(result.skipped, true);
  assert.equal(db.calls.length, 0);
  noteCoreIdentity(db, { productAccountId: 'account-1' }, {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(db.calls.length, 0);
});

test('a flagged login resolves the core account and links the provider', async () => {
  const db = dbOf(async (sql) => {
    if (sql.includes('resolve_account')) return { rows: [{ account_id: '11111111-1111-1111-1111-111111111111' }] };
    return { rows: [] };
  });
  const result = await syncCoreIdentity(db, {
    productAccountId: 'account-1',
    provider: 'local',
    externalId: 'account-1'
  }, { CORE_IDENTITY: '1' });
  assert.equal(result.skipped, false);
  assert.equal(result.accountId, '11111111-1111-1111-1111-111111111111');
  assert.match(db.calls[0].sql, /core\.resolve_account/);
  assert.deepEqual(db.calls[0].params, ['omerta', 'account-1']);
  assert.match(db.calls[1].sql, /core\.link_external_id\(\$1::uuid, \$2::text, \$3::text, \$4::text\)/);
  assert.deepEqual(db.calls[1].params, ['11111111-1111-1111-1111-111111111111', 'local', 'account-1', 'omerta']);
});

test('a missing provider subject skips the link and a database error never throws', async () => {
  const quiet = dbOf(async () => ({ rows: [{ account_id: '11111111-1111-1111-1111-111111111111' }] }));
  const linked = await syncCoreIdentity(quiet, { productAccountId: 'account-1', provider: 'local' }, { CORE_IDENTITY: '1' });
  assert.equal(linked.skipped, false);
  assert.equal(quiet.calls.length, 1);

  const failing = dbOf(async () => { throw new Error('function core.resolve_account does not exist'); });
  const result = await syncCoreIdentity(failing, {
    productAccountId: 'account-1',
    provider: 'steam',
    externalId: 'steam-1'
  }, { CORE_IDENTITY: '1' });
  assert.equal(result.skipped, true);
  assert.match(result.error, /does not exist/);
});
