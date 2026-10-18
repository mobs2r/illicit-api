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

// Adds N cents in one statement. A lost race updates nothing, so parallel calls cannot pass the cap.
const SPEND_SQL = `INSERT INTO chat_bot_counters (bot_id, channel, kind, window_start, hits)
  VALUES ($1, $2, $3, date_trunc($4, NOW()), $5)
  ON CONFLICT (bot_id, channel, kind, window_start)
  DO UPDATE SET hits = chat_bot_counters.hits + EXCLUDED.hits
  WHERE chat_bot_counters.hits + EXCLUDED.hits <= $6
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

function applySpendClaim(store, args) {
  const [botId, channel, kind, window, cents, cap] = args;
  const key = `${botId}|${channel}|${kind}|${window}`;
  const next = (store.get(key) || 0) + Number(cents);
  if (next > Number(cap)) return { rows: [] };
  store.set(key, next);
  return { rows: [{ hits: next }] };
}

function createLimiter({ now = () => Date.now(), limits = {} } = {}) {
  const rules = { ...DEFAULTS };
  for (const [kind, rule] of Object.entries(limits)) {
    if (!rule || !Number.isFinite(rule.max) || !Number.isFinite(rule.ms) || rule.ms <= 0) continue;
    rules[kind] = { ms: rule.ms, max: rule.max };
  }
  const buckets = new Map();
  function allow(key, kind) {
    const rule = rules[kind] || DEFAULTS.send;
    const t = now();
    const start = Math.floor(t / rule.ms) * rule.ms;
    for (const [id, bucket] of buckets) {
      if (t - bucket.start >= bucket.ms) buckets.delete(id);
    }
    const id = `${key}|${kind}|${start}`;
    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = { count: 0, start, ms: rule.ms };
      buckets.set(id, bucket);
    }
    if (bucket.count >= rule.max) return false;
    bucket.count += 1;
    return true;
  }
  return { allow, rules, size: () => buckets.size };
}

module.exports = { createLimiter, overLimit, DEFAULTS, COUNTER_SQL, SPEND_SQL, applyCounterClaim, applySpendClaim };
