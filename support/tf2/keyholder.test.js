'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { authority, describeFetchedLock, optionalKeyholderLocks, reliefTokenAccount } = require('./keyholder');

test('a failed keyholder search does not hide a matching self-lock', async () => {
  const rows = await optionalKeyholderLocks(async () => { throw new Error('keyholder search down'); });
  assert.deepEqual(rows, []);
  const lock = describeFetchedLock(
    { id: 'lock-1', role: 'keyholder', wearerProfile: { id: 'same' }, keyholderProfile: {} },
    { isKeyholderLock: false, keyholderValue: null }
  );
  assert.equal(lock.role, 'wearer');
  assert.equal(lock.verifiedKeyholder, false);
  assert.equal(lock.keyholderAbsent, true);
  const self = authority([lock], 'lock-1', { linkedChasterId: 'same' });
  assert.equal(self.selfLock, true);
  assert.equal(self.ok, true);
  assert.equal(authority([lock], 'lock-1', { linkedChasterId: 'other' }).ok, false);
  assert.equal(authority([lock], 'lock-1', {}).ok, false);
  const staff = authority([lock], 'lock-1', { staff: true });
  assert.equal(staff.ok, true);
  assert.equal(reliefTokenAccount(staff, '76561198000000001'), null);
  assert.equal(reliefTokenAccount(self, '76561198024494988'), '76561198024494988');
});
