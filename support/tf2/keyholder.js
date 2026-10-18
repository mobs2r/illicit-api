'use strict';

// Lock authority for Peen Fortress. Replace this module with
// support/chasterstrike/keyholder.js when that shared helper lands.

async function optionalKeyholderLocks(load) {
  try {
    const rows = await load();
    return Array.isArray(rows) ? rows : [];
  } catch (_) {
    return [];
  }
}

function describeFetchedLock(lock, { isKeyholderLock = false, keyholderValue } = {}) {
  if (!lock) return lock;
  lock.verifiedKeyholder = isKeyholderLock === true;
  lock.keyholderAbsent = keyholderValue === null;
  if (!isKeyholderLock && lock.role === 'keyholder') lock.role = 'wearer';
  return lock;
}

function authority(locks, lockId, options = {}) {
  const lock = (Array.isArray(locks) ? locks : []).find(item => item && String(item.id) === String(lockId)) || null;
  const wearerId = String(lock?.wearerProfile?.id || '');
  const holderId = String(lock?.keyholderProfile?.id || '');
  const linkedChasterId = String(options.linkedChasterId || '');
  const verifiedKeyholder = lock?.verifiedKeyholder === true;
  const samePerson = Boolean(wearerId) && wearerId === linkedChasterId;
  const noSeparateKeyholder = lock?.keyholderAbsent === true || (lock?.role === 'wearer' && holderId !== '' && holderId === wearerId);
  const selfLock = Boolean(lock) && !verifiedKeyholder && samePerson && noSeparateKeyholder;
  const staff = options.staff === true;
  return {
    ok: staff || verifiedKeyholder || selfLock,
    staff,
    selfLock,
    verifiedKeyholder,
    lock
  };
}

function reliefTokenAccount(auth, actorAccountId) {
  if (!auth?.verifiedKeyholder && !auth?.selfLock) return null;
  const account = String(actorAccountId || '').trim();
  return account || null;
}

module.exports = { authority, describeFetchedLock, optionalKeyholderLocks, reliefTokenAccount };
