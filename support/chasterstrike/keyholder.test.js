'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveReliefAuthority, linkedChasterId } = require('./keyholder');

function dbFor({ identities = [], admins = [] } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('provider_user_id = $2')) {
        const rows = identities.filter(row => row.account_id === params[0] && row.provider_user_id === params[1]);
        return { rows: rows.slice(0, 2) };
      }
      if (sql.includes('public.auth_identities')) {
        const rows = identities.filter(row => row.account_id === params[0]);
        return { rows: rows.slice(0, 2) };
      }
      if (sql.includes('public.players')) {
        return { rows: [{ is_admin: admins.includes(params[0]) }] };
      }
      throw new Error(`unexpected sql ${sql}`);
    }
  };
}

function client(lock, options = {}) {
  const calls = [];
  return {
    calls,
    async getLock(accountId, lockId) {
      calls.push({ accountId, lockId });
      if (options.fail) throw new Error('Chaster down');
      return lock;
    },
    ...(options.staffRequest ? { staffRequest: options.staffRequest } : {})
  };
}

const wearer = '76561197960290419';
const holderAccount = 'holder-omerta';
const lockId = 'lock-1';
const identities = [
  { account_id: wearer, provider_user_id: 'wearer-chaster' },
  { account_id: holderAccount, provider_user_id: 'holder-chaster' }
];

function heldLock(keyholder) {
  const lock = { _id: lockId, user: { _id: 'wearer-chaster' } };
  if (keyholder !== undefined) lock.keyholder = keyholder;
  return lock;
}

test('a null keyholder is a self-lock and the wearer may approve with their own token', async () => {
  const db = dbFor({ identities });
  const chaster = client(heldLock(null));
  const result = await resolveReliefAuthority({
    db, chasterClient: chaster, wearerAccountId: wearer, approverAccountId: wearer, lockId
  });
  assert.equal(result.ok, true);
  assert.equal(result.authorized, true);
  assert.equal(result.selfLock, true);
  assert.equal(result.keyholderId, null);
  assert.equal(result.approverRole, 'wearer');
  assert.equal(result.tokenAccountId, wearer);
  assert.deepEqual(chaster.calls, [{ accountId: wearer, lockId }]);
});

test('a keyholder approver must be the single linked Chaster user, and staff keep the wearer token', async () => {
  const db = dbFor({ identities, admins: ['staff-admin'] });
  const chaster = client(heldLock({ _id: 'holder-chaster' }), { staffRequest() {} });
  const keyholder = await resolveReliefAuthority({
    db, chasterClient: chaster, wearerAccountId: wearer, approverAccountId: holderAccount, lockId
  });
  assert.equal(keyholder.approverRole, 'keyholder');
  assert.equal(keyholder.tokenAccountId, holderAccount);
  assert.equal(keyholder.authorized, true);

  const wearerDecision = await resolveReliefAuthority({
    db, chasterClient: chaster, wearerAccountId: wearer, approverAccountId: wearer, lockId
  });
  assert.equal(wearerDecision.ok, true);
  assert.equal(wearerDecision.authorized, false);
  assert.equal(wearerDecision.reason, 'approver_not_authorized');
  assert.equal(wearerDecision.tokenAccountId, null);

  const staff = await resolveReliefAuthority({
    db, chasterClient: chaster, wearerAccountId: wearer, approverAccountId: 'staff-admin', lockId
  });
  assert.equal(staff.approverRole, 'staff');
  assert.equal(staff.tokenAccountId, wearer);
  assert.equal(staff.staffPath, true);
  assert.notEqual(staff.tokenAccountId, holderAccount);
});

test('missing, empty, and string keyholders are unverified, and identity must be exactly one row', async () => {
  const db = dbFor({ identities });
  for (const keyholder of [undefined, {}, 'holder-chaster', { username: 'Holder' }, { _id: '' }]) {
    const result = await resolveReliefAuthority({
      db, chasterClient: client(heldLock(keyholder)), wearerAccountId: wearer, approverAccountId: wearer, lockId
    });
    assert.equal(result.ok, false, JSON.stringify(keyholder));
    assert.equal(result.reason, 'keyholder_unverified');
  }
  const doubled = dbFor({ identities: identities.concat([{ account_id: wearer, provider_user_id: 'other-chaster' }]) });
  const ambiguous = await resolveReliefAuthority({
    db: doubled, chasterClient: client(heldLock(null)), wearerAccountId: wearer, approverAccountId: wearer, lockId
  });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.reason, 'wearer_identity_unverified');
  const none = await resolveReliefAuthority({
    db: dbFor(), chasterClient: client(heldLock(null)), wearerAccountId: wearer, approverAccountId: wearer, lockId
  });
  assert.equal(none.reason, 'wearer_identity_unverified');
});

test('a failed lock fetch and a wearer mismatch record nothing', async () => {
  const db = dbFor({ identities });
  const fetched = await resolveReliefAuthority({
    db, chasterClient: client(heldLock(null), { fail: true }), wearerAccountId: wearer, approverAccountId: wearer, lockId
  });
  assert.equal(fetched.reason, 'lock_fetch_failed');
  const mismatch = await resolveReliefAuthority({
    db,
    chasterClient: client({ _id: lockId, user: { _id: 'someone-else' }, keyholder: null }),
    wearerAccountId: wearer,
    approverAccountId: wearer,
    lockId
  });
  assert.equal(mismatch.reason, 'wearer_mismatch');
  const classifying = await resolveReliefAuthority({
    db, chasterClient: client(heldLock({ _id: 'holder-chaster' })), wearerAccountId: wearer, approverAccountId: null, lockId
  });
  assert.equal(classifying.ok, true);
  assert.equal(classifying.authorized, false);
  assert.equal(classifying.reason, 'no_approver');
  assert.equal(classifying.keyholderId, 'holder-chaster');
});

test('two keyholder identity rows do not authorize that approver', async () => {
  const db = dbFor({
    identities: identities.concat([{ account_id: holderAccount, provider_user_id: 'holder-chaster' }])
  });
  const result = await resolveReliefAuthority({
    db, chasterClient: client(heldLock({ _id: 'holder-chaster' })), wearerAccountId: wearer, approverAccountId: holderAccount, lockId
  });
  assert.equal(result.ok, true);
  assert.equal(result.authorized, false);
  assert.equal(await linkedChasterId(db, wearer), 'wearer-chaster');
  assert.equal(await linkedChasterId(db, 'missing'), null);
});
