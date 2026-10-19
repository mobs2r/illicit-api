'use strict';

const CLASSIC_STATUS_SQL = `SELECT game_id, status FROM public.locked_launch_sessions
  WHERE game_id IN ('css','cs16') AND status IN ('created','active')
  AND (account_id = $1 OR account_id IN (
    SELECT account_id FROM public.auth_identities WHERE provider = 'steam' AND provider_user_id = $1))
  ORDER BY started_at DESC LIMIT 4`;

const LABELS = Object.freeze({
  css: 'Counter-Strike: Source',
  cs16: 'Counter-Strike 1.6'
});

function formatClassicStatus(rows) {
  const active = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row && (row.status === 'active' || row.status === 'created') && LABELS[row.game_id]) active.add(row.game_id);
  }
  return ['css', 'cs16'].filter(id => active.has(id)).map(id => `${LABELS[id]}: active Locked Launch session.`).join('\n');
}

async function classicSessionStatus(deps, steamId) {
  if (!deps?.pool?.query || !/^7656119\d{10}$/.test(String(steamId || ''))) return '';
  try {
    const result = await deps.pool.query(CLASSIC_STATUS_SQL, [steamId]);
    return formatClassicStatus(result?.rows);
  } catch {
    return '';
  }
}

module.exports = { CLASSIC_STATUS_SQL, formatClassicStatus, classicSessionStatus };
