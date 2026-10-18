'use strict';

// Master access for the bot desk.
// core.has_role('omerta', steamId, 'admin') is the check once PR #188 is applied.
// Owner satisfies admin inside that function. If the function is missing or the
// call throws, fall back to players.is_admin and then ILLICIT_OWNER_IDS.
// Anything else is denied.

const PRODUCT = 'omerta';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STEAM = /^\d{17}$/;

function ownerIds(env = process.env) {
  return String(env.ILLICIT_OWNER_IDS || '')
    .split(',')
    .map(part => part.trim().toLowerCase())
    .filter(part => UUID.test(part) || STEAM.test(part));
}

function createBotAccess({ pool, env = process.env } = {}) {
  let roleReady;

  async function hasRoleFunction() {
    if (roleReady !== undefined) return roleReady;
    try {
      const found = await pool.query(`SELECT to_regprocedure('core.has_role(text,text,text)') AS proc`);
      roleReady = Boolean(found.rows[0]?.proc);
    } catch {
      return false;
    }
    return roleReady;
  }

  async function playerAdmin(accountId) {
    try {
      const row = (await pool.query('SELECT is_admin FROM players WHERE steam_id = $1', [accountId])).rows[0];
      return row?.is_admin === true;
    } catch {
      return false;
    }
  }

  async function listedOwner(accountId) {
    const ids = ownerIds(env);
    if (!ids.length) return false;
    const steam = String(accountId);
    if (ids.includes(steam)) return true;
    const uuids = ids.filter(id => UUID.test(id));
    if (!uuids.length) return false;
    try {
      const mapped = await pool.query(
        `SELECT illicit_id::text AS illicit_id FROM core.product_accounts
         WHERE product = $1 AND product_account_id = $2
         LIMIT 1`,
        [PRODUCT, steam]
      );
      const illicit = String(mapped.rows[0]?.illicit_id || '').toLowerCase();
      return Boolean(illicit) && uuids.includes(illicit);
    } catch {
      return false;
    }
  }

  async function canAdminBots(accountId) {
    if (!accountId || !pool) return false;
    const id = String(accountId);
    if (await hasRoleFunction()) {
      try {
        const role = await pool.query(
          `SELECT core.has_role($1::text, $2::text, 'admin') AS ok`,
          [PRODUCT, id]
        );
        if (role.rows[0]?.ok === true) return true;
        // A successful false does not consult ILLICIT_OWNER_IDS.
        // players.is_admin still counts, matching the role helper in #188.
        return playerAdmin(id);
      } catch {
        // core.has_role threw. Fall through and fail closed if both fallbacks miss.
      }
    }
    if (await playerAdmin(id)) return true;
    if (await listedOwner(id)) return true;
    return false;
  }

  return { canAdminBots };
}

module.exports = { createBotAccess, ownerIds, PRODUCT };
