'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  LOCK_TIMEOUT_MS,
  STATEMENT_TIMEOUT_MS,
  IDLE_IN_TRANSACTION_MS,
  chasterStrikeSyncLockKey,
  withChasterStrikeSyncLock
} = require('./steam-sync-lock');

function fakePool(claimed) {
  const client = {
    queries: [],
    released: false,
    async query(sql, params) {
      this.queries.push({ sql, params });
      if (String(sql).includes('pg_try_advisory_xact_lock')) return { rows: [{ claimed }] };
      return { rows: [] };
    },
    release() { this.released = true; }
  };
  return { connect: async () => client, client };
}

test('an overlapping sync skips without a session lock or an error', async () => {
  const pool = fakePool(false);
  let worked = false;
  const result = await withChasterStrikeSyncLock(pool, 'chaster:account', async () => { worked = true; });
  assert.equal(worked, false);
  assert.deepEqual(result, { skipped: true, discovered: [], hasMore: false });
  assert.equal(pool.client.released, true);
  const sql = pool.client.queries.map(query => query.sql).join('\n');
  assert.match(sql, /BEGIN/);
  assert.match(sql, /pg_try_advisory_xact_lock/);
  assert.doesNotMatch(sql, /pg_try_advisory_lock|pg_advisory_unlock/);
  assert.match(sql, /ROLLBACK/);
  assert.doesNotMatch(sql, /COMMIT/);
  assert.deepEqual(pool.client.queries.find(query => query.sql.includes('set_config')).params, [
    String(IDLE_IN_TRANSACTION_MS),
    String(STATEMENT_TIMEOUT_MS),
    String(LOCK_TIMEOUT_MS)
  ]);
  assert.deepEqual(pool.client.queries.find(query => query.sql.includes('pg_try_advisory_xact_lock')).params, [
    'chasterstrike-sync-v2:chaster:account'
  ]);
});

test('the lock is transaction scoped and a failure rolls back before the error hook', async () => {
  const pool = fakePool(true);
  const seen = [];
  await assert.rejects(
    withChasterStrikeSyncLock(pool, 'acct', async client => {
      seen.push('work');
      await client.query('SELECT steam');
      throw Object.assign(new Error('Steam cooled down'), { statusCode: 429 });
    }, async (client, error) => {
      seen.push(`hook:${error.statusCode}:${client.released === true}`);
      await client.query('UPDATE failure');
    }),
    error => error.statusCode === 429
  );
  assert.deepEqual(seen, ['work', 'hook:429:false']);
  const sql = pool.client.queries.map(query => query.sql);
  const rollbackAt = sql.findIndex(entry => entry === 'ROLLBACK');
  const updateAt = sql.findIndex(entry => entry === 'UPDATE failure');
  assert.ok(rollbackAt > -1 && updateAt > rollbackAt);
  assert.equal(sql.includes('COMMIT'), false);
  assert.equal(pool.client.released, true);
  assert.equal(chasterStrikeSyncLockKey('acct'), 'chasterstrike-sync-v2:acct');
});

test('a claimed sync commits the work and releases the same connection', async () => {
  const pool = fakePool(true);
  const result = await withChasterStrikeSyncLock(pool, 'acct', async () => ({ discovered: [{ id: '1' }], hasMore: false }));
  assert.equal(result.discovered.length, 1);
  assert.match(pool.client.queries.map(query => query.sql).join('\n'), /COMMIT/);
  assert.equal(pool.client.released, true);
});

test('Omerta no longer takes a session advisory lock for Chaster-Strike sync', () => {
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
  assert.equal(server.includes('pg_try_advisory_lock'), false);
  assert.equal(server.includes('pg_advisory_unlock'), false);
  assert.match(server, /withChasterStrikeSyncLock/);
  assert.match(server, /chasterStrikeSyncLockKey/);
  assert.equal(server.includes('already running for this account'), false);
  assert.match(html, /data\.skipped/);
});
