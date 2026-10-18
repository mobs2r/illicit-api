'use strict';

// Bot-desk master access is the same policy as support/access-role.js.
// Owner and admin may act. A thrown has_role grants owner only for Illicit
// UUIDs in ILLICIT_OWNER_IDS. players.is_admin is not an owner on that path.

const { accessRole, accessRoleIsAdmin } = require('./access-role');

function createBotAccess({ pool, env = process.env } = {}) {
  return {
    async canAdminBots(accountId) {
      if (!accountId || !pool) return false;
      return accessRoleIsAdmin(await accessRole(accountId, pool, env));
    }
  };
}

module.exports = { createBotAccess };
