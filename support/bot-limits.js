'use strict';

const DEFAULTS = {
  send: { ms: 60_000, max: 20 },
  room_send: { ms: 60_000, max: 8 },
  read: { ms: 60_000, max: 60 },
  react: { ms: 60_000, max: 30 },
  command: { ms: 60_000, max: 20 },
  edit: { ms: 60_000, max: 20 },
  delete: { ms: 60_000, max: 20 },
  webhook: { ms: 60_000, max: 30 },
  ai: { ms: 60_000, max: 20 }
};

// One statement. A lost race updates nothing and RETURNING is empty, so the cap cannot be passed.
const COUNTER_SQL = `INSERT INTO chat_bot_counters (bot_id, channel, kind, window_start, hits)
  VALUES ($1, $2, $3, date_trunc($4, NOW()), 1)
  ON CONFLICT (bot_id, channel, kind, window_start)
  DO UPDATE SET hits = chat_bot_counters.hits + 1
  WHERE chat_bot_counters.hits < $5
  RETURNING hits`;

function applyCounterClaim(store, args) {
  const [botId, channel, kind, window, max] = args;
  const key = `${botId}|${channel}|${kind}|${window}`;
  const current = store.get(key) || 0;
  if (current >= max) return { rows: [] };
  const hits = current + 1;
  store.set(key, hits);
  return { rows: [{ hits }] };
}

function overLimit(counts = {}, limits = {}) {
  const minute = Number(limits.perMinute ?? 20);
  const day = Number(limits.perDay ?? 400);
  return Number(counts.minute) >= minute || Number(counts.day) >= day;
}

function createLimiter({ now = () => Date.now(), limits = {} } = {}) {
  const rules = { ...DEFAULTS };
  for (const [kind, rule] of Object.entries(limits)) {
    if (!rule || !Number.isFinite(rule.max) || !Number.isFinite(rule.ms)) continue;
    rules[kind] = { ms: rule.ms, max: rule.max };
  }
  const hits = [];
  function allow(key, kind) {
    const rule = rules[kind] || DEFAULTS.send;
    const t = now();
    for (let index = hits.length - 1; index >= 0; index -= 1) {
      if (t - hits[index].t >= 24 * 60 * 60 * 1000) hits.splice(index, 1);
    }
    const recent = hits.filter(hit => hit.key === key && hit.kind === kind && t - hit.t < rule.ms && t >= hit.t);
    if (recent.length >= rule.max) return false;
    hits.push({ key, kind, t });
    return true;
  }
  return { allow, rules };
}

module.exports = { createLimiter, overLimit, DEFAULTS, COUNTER_SQL, applyCounterClaim };
