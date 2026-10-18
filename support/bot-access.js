'use strict';

// Bot admin is narrower than accessRoleIsAdmin. core.has_role treats
// core.accounts.is_staff as admin, so a staff account must not receive bot
// overrides. The gate is core.has_role('omerta', steamId, 'owner'), or a
// players.is_admin row whose deleted_at is null. core.account_roles is not
// read. A thrown or missing has_role fails that side closed.

const PRODUCT = 'omerta';

function createBotAccess({ pool } = {}) {
  return {
    async canAdminBots(accountId) {
      if (!accountId || !pool) return false;
      const id = String(accountId);
      try {
        const local = await pool.query(
          `SELECT is_admin FROM players WHERE steam_id = $1 AND deleted_at IS NULL LIMIT 1`,
          [id]
        );
        if (local.rows[0]?.is_admin === true) return true;
      } catch {
        return false;
      }
      try {
        const role = await pool.query(
          `SELECT core.has_role($1::text, $2::text, 'owner') AS owner`,
          [PRODUCT, id]
        );
        return role.rows[0]?.owner === true;
      } catch {
        return false;
      }
    }
  };
}

module.exports = { createBotAccess, PRODUCT };
