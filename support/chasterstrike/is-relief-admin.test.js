'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isReliefAdmin } = require('./is-relief-admin');

function dbFor({ owner = false, coreAdmin = false, playerAdmin = false, deleted = false, roleThrows = false } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql) {
      calls.push(sql);
      if (/SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT/.test(sql)) return { rows: [] };
      if (sql.includes('core.has_role')) return { rows: [{ owner, admin: coreAdmin, moderator: false }] };
      if (sql.includes('core.product_accounts')) return { rows: [] };
      if (sql.includes('chat_moderators')) {
        if (roleThrows) throw new Error('players down');
        if (deleted) return { rows: [] };
        return { rows: [{ is_admin: playerAdmin, moderator: false }] };
      }
      if (sql.includes('public.players')) {
        if (deleted) return { rows: [] };
        return { rows: [{ is_admin: playerAdmin }] };
      }
      throw new Error(`unexpected sql ${sql}`);
    }
  };
}

test('relief admin is the owner role or players.is_admin, not core staff', async () => {
  assert.equal(await isReliefAdmin('owner', dbFor({ owner: true, playerAdmin: false })), true);
  const staff = dbFor({ coreAdmin: true, playerAdmin: false });
  assert.equal(await isReliefAdmin('staff', staff), false);
  assert.equal(staff.calls.some(sql => sql.includes('core.account_roles')), false);
  assert.equal(await isReliefAdmin('player-admin', dbFor({ playerAdmin: true })), true);
  assert.equal(await isReliefAdmin('moderator', dbFor({ coreAdmin: false, playerAdmin: false })), false);
  assert.equal(await isReliefAdmin('deleted', dbFor({ playerAdmin: true, deleted: true })), false);
  assert.equal(await isReliefAdmin('', dbFor({ owner: true })), false);
});

test('the players.is_admin fallback ignores deleted rows and survives a role failure', async () => {
  const db = dbFor({ playerAdmin: true });
  assert.equal(await isReliefAdmin('player-admin', db), true);
  const adminSql = db.calls.find(sql => sql.includes('public.players'));
  assert.match(adminSql, /deleted_at IS NULL/);
  assert.equal(await isReliefAdmin('player-admin', dbFor({ playerAdmin: true, roleThrows: true })), true);
  assert.equal(await isReliefAdmin('player-admin', dbFor({ playerAdmin: true, roleThrows: true, deleted: true })), false);
});
