'use strict';
const INVALID_RESPONSE = 'Chaster returned an invalid extension response.';

function confirmedRepairs(rows, logs, lockId) {
  const used = new Set(rows.map(row => row.receipt?.id).filter(Boolean));
  const records = new Map();
  for (const log of logs) {
    if (typeof log?._id !== 'string' || !log._id || log.lock !== lockId || log.role !== 'extension' || log.prefix !== 'default' || log.type !== 'time_changed') continue;
    const duration = log.payload?.duration, time = Date.parse(log.createdAt);
    if (!Number.isSafeInteger(duration) || duration === 0 || !Number.isFinite(time) || used.has(log._id)) continue;
    if (records.has(log._id) && JSON.stringify(records.get(log._id)) !== JSON.stringify(log)) return [];
    records.set(log._id, log);
  }
  const candidates = [];
  for (const row of rows) {
    if (row.chaster_lock_id !== lockId || row.action_status !== 'failed' || row.action_error !== INVALID_RESPONSE || !Array.isArray(row.applied_actions) || row.applied_actions.length) continue;
    const action = row.planned_actions?.[0], started = new Date(row.relief_reserved_at).getTime();
    if (!row.relief_reserved_at || !Number.isFinite(started) || !['add_time', 'remove_time'].includes(action?.name) || !Number.isSafeInteger(action.seconds) || action.seconds <= 0) continue;
    const seconds = action.seconds * (action.name === 'add_time' ? 1 : -1);
    const matches = [...records.values()].filter(log => log.payload.duration === seconds && Date.parse(log.createdAt) >= started - 1000 && Date.parse(log.createdAt) <= started + 10000);
    if (matches.length === 1) candidates.push({ row, log: matches[0], action });
  }
  return candidates.filter(candidate => candidates.filter(other => other.log._id === candidate.log._id).length === 1);
}

function createHistoryReconciler({ pool, chasterApi, now = Date.now }) {
  const cooldown = new Map(), running = new Set();
  return async function reconcile({ sessionId, lockId, role }) {
    if (!sessionId || !lockId || !['wearer', 'keyholder'].includes(role) || running.has(lockId) || (cooldown.get(lockId) || 0) > now()) return 0;
    if (cooldown.size > 1000) for (const [key, until] of cooldown) if (until <= now()) cooldown.delete(key);
    cooldown.set(lockId, now() + 60000);
    running.add(lockId);
    try {
      const { rows } = await pool.query(`SELECT id, chaster_lock_id, action_status, action_error, planned_actions, applied_actions, relief_reserved_at, stats->'chasterReceipt' AS receipt
        FROM chasterstrike_demo_logs WHERE chaster_lock_id=$1 AND
        ((action_status='failed' AND action_error=$2 AND applied_actions='[]'::jsonb) OR stats ? 'chasterReceipt')
        ORDER BY relief_reserved_at DESC LIMIT 201`, [lockId, INVALID_RESPONSE]);
      if (rows.length > 200 || !rows.some(row => row.action_status === 'failed')) return 0;
      const logs = [];
      let lastId;
      for (let page = 0; page < 3; page++) {
        const response = await chasterApi(`/sessions/${encodeURIComponent(sessionId)}/logs/search`, { method: 'POST', body: { role, limit: 100, showOnlyExtensionActions: true, ...(lastId ? { lastId } : {}) } });
        if (!Array.isArray(response?.results)) return 0;
        logs.push(...response.results);
        if (response.hasMore === false) break;
        const next = response.results.at(-1)?._id;
        if (!next || next === lastId || page === 2) return 0;
        lastId = next;
      }
      let repaired = 0;
      for (const { row, log, action } of confirmedRepairs(rows, logs, lockId)) {
        const receipt = { id: log._id, sessionId, confirmedAt: log.createdAt, source: 'chaster-history', previousError: INVALID_RESPONSE };
        const partial = row.planned_actions.length > 1;
        const result = await pool.query(`UPDATE chasterstrike_demo_logs SET applied_actions=$1::jsonb, action_status=$2, action_error=$3, applied_at=$4,
          stats=jsonb_set(stats, '{chasterReceipt}', $5::jsonb, true)
          WHERE id=$6 AND chaster_lock_id=$7 AND action_status='failed' AND action_error=$8 AND applied_actions='[]'::jsonb
          RETURNING id`, [JSON.stringify([action]), partial ? 'partial' : 'applied', partial ? 'Only the first action is confirmed by Chaster history. Other actions were not retried.' : null, log.createdAt, JSON.stringify(receipt), row.id, lockId, INVALID_RESPONSE]);
        repaired += result.rowCount;
      }
      return repaired;
    } finally {
      running.delete(lockId);
    }
  };
}

module.exports = { INVALID_RESPONSE, confirmedRepairs, createHistoryReconciler };
