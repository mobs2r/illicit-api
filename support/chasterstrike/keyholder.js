'use strict';

// Shared by every Locked Launch game. Copy this file verbatim.
//
// resolveReliefAuthority({
//   db, chasterClient, wearerAccountId, approverAccountId, lockId, isAdmin
// })
//
// db.query(sql, params) returns { rows }.
// chasterClient.getLock(wearerAccountId, lockId) performs GET /locks/:id with the
// wearer's Chaster token and returns the raw JSON. It must not turn a missing
// keyholder into an empty object. chasterClient.staffRequest, when it is a
// function, is a staff credential path. This module never calls it and never
// reads the keyholder's stored token.
//
// isAdmin(accountId) is optional. Wire it to isReliefAdmin(accountId, db) from
// support/chasterstrike/is-relief-admin.js. That is true for the owner role or
// for players.is_admin on a row with deleted_at IS NULL. It is not true for
// every accessRole admin, because core.has_role treats core.accounts.is_staff
// as admin. When isAdmin is omitted, the fallback reads players.is_admin for a
// row with deleted_at IS NULL. A thrown isAdmin is not an admin.
//
// linkedChasterId(db, accountId) returns the account's single public.auth_identities
// provider_user_id for provider 'chaster', or null when the count is not exactly one.
//
// Success:
// {
//   ok: true,
//   authorized: boolean,
//   reason: string | null,
//   selfLock: boolean,
//   keyholderId: string | null,
//   wearerChasterId: string,
//   wearerAccountId: string,
//   approverRole: 'wearer' | 'keyholder' | 'staff' | null,
//   tokenAccountId: string | null,
//   staffPath: boolean
// }
// tokenAccountId is the wearer account for a self-lock and for staff. For a
// keyholder it is the approver's own account. Staff never receives the
// keyholder account. approverAccountId null classifies the lock only
// (authorized false, reason 'no_approver').
//
// Failure, which the caller records and does not apply:
// { ok: false, reason: string }

const LOCK_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

function failed(reason) {
  return { ok: false, reason };
}

async function linkedChasterId(db, accountId) {
  if (!db || !accountId) return null;
  const result = await db.query(
    `SELECT provider_user_id FROM public.auth_identities
     WHERE provider = 'chaster' AND account_id = $1
     LIMIT 2`,
    [accountId]
  );
  if (!result || result.rows.length !== 1) return null;
  const id = String(result.rows[0].provider_user_id || '').trim();
  return id || null;
}

async function accountIsAdmin(db, accountId, isAdmin) {
  if (typeof isAdmin === 'function') {
    try {
      return await isAdmin(accountId) === true;
    } catch {
      return false;
    }
  }
  try {
    const result = await db.query(
      'SELECT is_admin FROM public.players WHERE steam_id = $1 AND deleted_at IS NULL LIMIT 1',
      [accountId]
    );
    return result?.rows[0]?.is_admin === true;
  } catch {
    return false;
  }
}

function rawLock(payload) {
  const source = payload && (payload.lock || payload.data) ? payload.lock || payload.data : payload;
  return source && typeof source === 'object' ? source : null;
}

function lockUserId(lock) {
  const user = lock.user || lock.wearer;
  if (!user || typeof user !== 'object') return '';
  return String(user._id || user.id || '').trim();
}

function classifyKeyholder(lock) {
  if (!Object.prototype.hasOwnProperty.call(lock, 'keyholder')) return { ok: false, reason: 'keyholder_unverified' };
  if (lock.keyholder === null) return { ok: true, selfLock: true, keyholderId: null };
  const holder = lock.keyholder;
  if (!holder || typeof holder !== 'object' || Array.isArray(holder)) return { ok: false, reason: 'keyholder_unverified' };
  const keyholderId = typeof holder._id === 'string' ? holder._id.trim() : '';
  if (!keyholderId) return { ok: false, reason: 'keyholder_unverified' };
  return { ok: true, selfLock: false, keyholderId };
}

function granted(fields) {
  return {
    ok: true,
    authorized: true,
    reason: null,
    staffPath: false,
    ...fields
  };
}

async function resolveReliefAuthority({ db, chasterClient, wearerAccountId, approverAccountId, lockId, isAdmin } = {}) {
  if (!db || typeof db.query !== 'function' || !chasterClient || typeof chasterClient.getLock !== 'function') {
    return failed('missing_authority_input');
  }
  if (!wearerAccountId || !lockId) return failed('missing_authority_input');
  const cleanLockId = String(lockId).trim();
  if (!LOCK_ID_RE.test(cleanLockId)) return failed('invalid_lock');

  let wearerChasterId;
  try {
    wearerChasterId = await linkedChasterId(db, wearerAccountId);
  } catch {
    return failed('wearer_identity_unverified');
  }
  if (!wearerChasterId) return failed('wearer_identity_unverified');

  let payload;
  try {
    payload = await chasterClient.getLock(wearerAccountId, cleanLockId);
  } catch {
    return failed('lock_fetch_failed');
  }
  const lock = rawLock(payload);
  if (!lock) return failed('lock_mismatch');
  const fetchedId = String(lock._id || lock.id || '').trim();
  if (!fetchedId || fetchedId !== cleanLockId) return failed('lock_mismatch');
  if (lockUserId(lock) !== wearerChasterId) return failed('wearer_mismatch');

  const holder = classifyKeyholder(lock);
  if (!holder.ok) return holder;

  const base = {
    selfLock: holder.selfLock,
    keyholderId: holder.keyholderId,
    wearerChasterId,
    wearerAccountId
  };
  if (!approverAccountId) {
    return { ok: true, authorized: false, reason: 'no_approver', approverRole: null, tokenAccountId: null, staffPath: false, ...base };
  }

  if (holder.selfLock && approverAccountId === wearerAccountId) {
    return granted({ ...base, approverRole: 'wearer', tokenAccountId: wearerAccountId });
  }

  if (!holder.selfLock && approverAccountId === wearerAccountId) {
    return { ok: true, authorized: false, reason: 'approver_not_authorized', approverRole: null, tokenAccountId: null, staffPath: false, ...base };
  }

  if (!holder.selfLock) {
    let linked = null;
    try {
      linked = await linkedChasterId(db, approverAccountId);
    } catch {
      linked = null;
    }
    if (linked && linked === holder.keyholderId) {
      return granted({ ...base, approverRole: 'keyholder', tokenAccountId: approverAccountId });
    }
  }

  const staff = await accountIsAdmin(db, approverAccountId, isAdmin);
  if (staff) {
    return granted({
      ...base,
      approverRole: 'staff',
      tokenAccountId: wearerAccountId,
      staffPath: typeof chasterClient.staffRequest === 'function'
    });
  }
  return { ok: true, authorized: false, reason: 'approver_not_authorized', approverRole: null, tokenAccountId: null, staffPath: false, ...base };
}

module.exports = { resolveReliefAuthority, linkedChasterId };
