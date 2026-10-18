'use strict';

// One role for an Omerta account: owner, admin, moderator, or none.
// Owner comes from core.has_role(product 'omerta', Steam ID). mobs2r's only
// product_accounts row is product 'omerta', so other product names return false.
// ILLICIT_OWNER_IDS is consulted only when that call throws. A thrown has_role
// then grants owner solely for those uuids and no role to anyone else.
// players.is_admin and chat_moderators apply only after has_role succeeds.

const PRODUCT = 'omerta';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function ownerIds(env = process.env) {
  return new Set(String(env.ILLICIT_OWNER_IDS || '')
    .split(',')
    .map(part => part.trim().toLowerCase())
    .filter(part => UUID.test(part)));
}

function rank(role) {
  if (role === 'owner' || role === 'admin' || role === 'moderator') return role;
  return null;
}

// Core lookups must not abort the caller's transaction. A missing function or
// a missing EXECUTE privilege would otherwise poison account deletion and
// chat moderation, which both pass the open transaction client. A savepoint
// rolls the failure back. Outside a transaction the savepoint is skipped and
// the statement runs on its own.
async function coreQuery(db, sql, params) {
  const name = 'access_role_core';
  let savepoint = false;
  try {
    await db.query(`SAVEPOINT ${name}`);
    savepoint = true;
  } catch (err) {
    if (/aborted/i.test(String(err && err.message))) throw err;
  }
  try {
    const result = await db.query(sql, params);
    if (savepoint) await db.query(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (err) {
    if (savepoint) {
      await db.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await db.query(`RELEASE SAVEPOINT ${name}`);
    }
    throw err;
  }
}

async function accessRole(accountId, db, env = process.env) {
  if (!accountId || !db) return null;
  const local = await db.query(
    `SELECT p.is_admin,
            (m.can_moderate IS TRUE OR m.can_ban IS TRUE) AS moderator
     FROM players p
     LEFT JOIN chat_moderators m ON m.steam_id = p.steam_id
     WHERE p.steam_id = $1 AND p.deleted_at IS NULL
     LIMIT 1`,
    [String(accountId)]
  );
  if (!local.rows.length) return null;
  const isAdmin = local.rows[0].is_admin === true;
  const isModerator = local.rows[0].moderator === true;
  let coreOwner = false;
  let coreAdmin = false;
  let coreModerator = false;
  try {
    const core = await coreQuery(
      db,
      `SELECT core.has_role($1::text, $2::text, 'owner') AS owner,
              core.has_role($1::text, $2::text, 'admin') AS admin,
              core.has_role($1::text, $2::text, 'moderator') AS moderator`,
      [PRODUCT, String(accountId)]
    );
    coreOwner = core.rows[0]?.owner === true;
    coreAdmin = core.rows[0]?.admin === true;
    coreModerator = core.rows[0]?.moderator === true;
  } catch (err) {
    console.warn(`core.has_role failed for ${accountId}; denying every role except ILLICIT_OWNER_IDS: ${err.message}`);
    try {
      const mapped = await coreQuery(
        db,
        `SELECT illicit_id::text AS illicit_id
         FROM core.product_accounts
         WHERE product = $1 AND product_account_id = $2
         ORDER BY linked_at
         LIMIT 1`,
        [PRODUCT, String(accountId)]
      );
      const illicit = String(mapped.rows[0]?.illicit_id || '').toLowerCase();
      if (ownerIds(env).has(illicit)) return 'owner';
    } catch (mapErr) {
      console.warn(`core owner fallback failed for ${accountId}: ${mapErr.message}`);
    }
    return null;
  }
  if (coreOwner) return 'owner';
  if (isAdmin || coreAdmin) return 'admin';
  if (isModerator || coreModerator) return 'moderator';
  return null;
}

function accessRoleIsAdmin(role) {
  return rank(role) === 'owner' || rank(role) === 'admin';
}

module.exports = {
  PRODUCT,
  accessRole,
  accessRoleIsAdmin,
  ownerIds
};
