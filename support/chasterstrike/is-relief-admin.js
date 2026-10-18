'use strict';

// Shared by every Locked Launch game. Copy this file with keyholder.js.
//
// isReliefAdmin(accountId, db) is true when accessRole is exactly 'owner', or
// when public.players.is_admin is true on a row with deleted_at IS NULL.
// core.has_role treats core.accounts.is_staff as admin, and accessRoleIsAdmin
// follows that. This helper does not. Omerta cannot read core.account_roles
// because row level security denies it. A thrown lookup is not an admin.

const { accessRole } = require('../access-role');

async function isReliefAdmin(accountId, db) {
  if (!accountId || !db || typeof db.query !== 'function') return false;
  try {
    if (await accessRole(accountId, db) === 'owner') return true;
  } catch {
    // The players flag below is the remaining check.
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

module.exports = { isReliefAdmin };
