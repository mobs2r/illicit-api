'use strict';
const { messageFor, DEFAULTS } = require('./notifications');
const HELP = '!status: connection and processing status\n!last: latest analyzed match\n!help: commands\nCommands never change your lock. Discreet mode and hidden time are respected.';
const CANDIDATES = `SELECT s.session_id,s.lock_id,s.chaster_user_id,s.account_id
  FROM chasterstrike_extension_sessions s
  WHERE s.status='active' AND s.deleted_at IS NULL AND (
    s.chaster_user_id IN (SELECT chaster_user_id FROM chasterstrike_steam_identities WHERE steam_id=$1)
    OR s.account_id=$1 OR s.account_id IN (SELECT account_id FROM auth_identities WHERE provider='steam' AND provider_user_id=$1)
    OR s.session_id IN (SELECT session_id FROM chasterstrike_card_preferences WHERE steam_id=$1))
  ORDER BY s.updated_at DESC LIMIT 10`;
const LATEST = `SELECT id,map_name,stats,action_status,applied_actions,analyzed_at FROM chasterstrike_demo_logs
  WHERE chaster_lock_id=$1 AND player_steam_id=$2 AND source_type='share_code'
  AND stats->'automation'->>'extensionSessionId'=$3 ORDER BY analyzed_at DESC,id DESC LIMIT 1`;
function createCommands(deps) {
  let running = false;
  async function answer(command, steamId, resolverReady) {
    if (!/^7656119\d{10}$/.test(steamId || '')) return 'Open the extension and reconnect Steam.';
    if (!['last','status'].includes(command)) return HELP;
    const candidates = await deps.pool.query(CANDIDATES, [steamId]);
    const valid = [];
    for (const row of candidates.rows) {
      const remote = await deps.chasterApi(`/sessions/${encodeURIComponent(row.session_id)}`);
      const live = remote?.session || remote;
      const lock = live?.lock;
      if (String(lock?._id || '') !== row.lock_id || String(lock?.user?._id || '') !== row.chaster_user_id || lock.status !== 'locked') continue;
      const wearerSteam=await deps.steamIdentity(row.chaster_user_id,row.lock_id);
      const recipient=wearerSteam===steamId ? row.chaster_user_id : lock.keyholder?._id && await deps.steamIdentity(lock.keyholder._id,row.lock_id)===steamId ? lock.keyholder._id : null;
      if(!recipient)continue;
      valid.push({ row, lock, recipient, wearerSteam });
      if (valid.length > 1) return 'More than one active session is linked. Open the extension on the lock you want to inspect.';
    }
    if (!valid.length) return 'No active linked session found. Open Chaster-Strike from your Chaster lock and connect this Steam account in Settings.';
    const { row, lock, recipient, wearerSteam } = valid[0];
    const result = await deps.pool.query('SELECT enabled,discreet,performance FROM chasterstrike_card_preferences WHERE session_id=$1 AND chaster_user_id=$2 AND steam_id=$3', [row.session_id,recipient,steamId]);
    const prefs = { ...DEFAULTS, ...result.rows[0] };
    if (command === 'last') {
      const logs = await deps.pool.query(LATEST,[row.lock_id,wearerSteam,row.session_id]);
      if (!logs.rows[0]) return 'No analyzed match yet for this session. Send !status to check match history and processing.';
      if(deps.cards)return deps.cards.issue({sessionId:row.session_id,recipient,steamId,analysisId:logs.rows[0].id,purpose:'command'});
      if (prefs.discreet) return 'Your latest match report is available in the extension. Turn off Private in Settings to receive details here; hidden Chaster time stays private.';
      return messageFor(logs.rows[0],prefs,lock);
    }
    const connection = await deps.pool.query('SELECT connection_status,last_sync_at FROM chasterstrike_steam_connections WHERE account_id=$1 AND steam_id=$2', [row.account_id,wearerSteam]);
    const history = connection.rows[0];
    const lines = ['Steam: connected.',`Match history: ${!history ? 'not connected. Open Settings and save your Steam codes.' : history.connection_status === 'ready' ? 'connected.' : history.connection_status === 'rate_limited' ? 'Steam rate limit; retrying automatically.' : 'needs attention. Recheck your Steam codes in Settings.'}`,
      `Resolver: ${resolverReady ? 'ready' : 'reconnecting; matches may be delayed'}.`,
      `Automatic reports: ${prefs.enabled ? 'on' : 'off'}. Discreet: ${prefs.discreet ? 'on' : 'off'}.`];
    if (!prefs.discreet && lock.displayRemainingTime === true && lock.hideTimeLogs === false) {
      const queue = await deps.pool.query(`SELECT
        COUNT(*) FILTER (WHERE status='queued')::int AS queued,
        COUNT(*) FILTER (WHERE status='analyzing')::int AS processing,
        COUNT(*) FILTER (WHERE status='failed')::int AS failed
        FROM chasterstrike_share_codes WHERE account_id=$1 AND steam_id=$2`,[row.account_id,steamId]);
      const counts = queue.rows[0] || {};
      lines.push(`Processing: ${Number(counts.queued) || 0} queued; ${Number(counts.processing) || 0} downloading/analyzing; ${Number(counts.failed) || 0} failed.`);
      const problem = await deps.pool.query(`SELECT last_error FROM chasterstrike_share_codes
        WHERE account_id=$1 AND steam_id=$2 AND status IN ('queued','failed') AND last_error IS NOT NULL
        ORDER BY last_attempt_at DESC NULLS LAST LIMIT 1`,[row.account_id,steamId]);
      const error = problem.rows[0]?.last_error || '';
      if (/size limit|larger than/i.test(error)) lines.push('Blocked: replay exceeds the server size limit. An operator must adjust it before retrying.');
      else if (/decompress|pars/i.test(error)) lines.push('Last attempt: demo could not be processed. Check the extension for details.');
      else if (error) lines.push('Last attempt: upstream service unavailable. Queued matches will retry automatically.');
      const last = await deps.pool.query(LATEST,[row.lock_id,steamId,row.session_id]);
      lines.push(last.rows[0] ? 'A match report is available. Send !last.' : 'No analyzed match yet for this session.');
    }
    lines.push('Commands do not change your lock.');
    return lines.join('\n');
  }
  async function tick() {
    if (running || !deps.enabled()) return;
    running = true;
    try {
      const batch = await deps.transport('/commands/poll',{});
      if (!Array.isArray(batch.commands) || !batch.commands.length) return;
      await deps.ensureSchema();
      await Promise.all(batch.commands.slice(0,10).map(async job => {
        if (!/^[a-f0-9-]{36}$/.test(String(job.id || ''))) return;
        let message;
        try { message = await answer(job.command,job.steamId,batch.resolverReady === true); }
        catch { message = 'Your report could not be verified right now. Please retry shortly or open the extension.'; }
        await deps.transport('/commands/reply',{ id:job.id,...(typeof message==='string'?{message}:message) }).catch(() => {});
      }));
    } finally { running = false; }
  }
  return { answer, tick };
}
module.exports = { createCommands, CANDIDATES, LATEST };
