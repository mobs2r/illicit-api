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
  ai: { ms: 60_000, max: 20 },
  handshake: { ms: 60_000, max: 30 }
};

// One statement. A lost race updates nothing and RETURNING is empty, so the cap cannot be passed.
const COUNTER_SQL = `INSERT INTO chat_bot_counters (bot_id, channel, kind, window_start, hits)
  SELECT $1, $2, $3, date_trunc($4, NOW()), 1
  WHERE $5::int > 0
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

// The spend bump and the claim row commit together. The claim keeps that window.
const CLAIM_SQL = `WITH bump AS (
  INSERT INTO chat_bot_counters (bot_id, channel, kind, window_start, hits)
  SELECT $1, '*', 'ai_spend', date_trunc('day', NOW()), $2 WHERE $2 <= $3
  ON CONFLICT (bot_id, channel, kind, window_start)
  DO UPDATE SET hits = chat_bot_counters.hits + EXCLUDED.hits
  WHERE chat_bot_counters.hits + EXCLUDED.hits <= $3
  RETURNING window_start
)
INSERT INTO chat_bot_ai_claims (bot_id, window_start, cents)
SELECT $1, window_start, $2 FROM bump
RETURNING id, window_start`;

const MARK_SENT_SQL = `UPDATE chat_bot_ai_claims SET status = 'sent' WHERE id = $1 AND status = 'held'`;

// $2 is true only for a first-party rejection that arrived before generation.
const REFUND_SQL = `WITH c AS (
  UPDATE chat_bot_ai_claims SET status = 'refunded', settled_at = NOW()
  WHERE id = $1 AND (status = 'held' OR (status = 'sent' AND $2::boolean))
  RETURNING bot_id, window_start, cents
)
UPDATE chat_bot_counters k
SET hits = GREATEST(k.hits - c.cents, 0)
FROM c
WHERE k.bot_id = c.bot_id AND k.channel = '*' AND k.kind = 'ai_spend' AND k.window_start = c.window_start
RETURNING k.hits`;

const SETTLE_SQL = `UPDATE chat_bot_ai_claims SET status = 'settled', settled_at = NOW() WHERE id = $1 AND status IN ('held', 'sent')`;

const SWEEP_CLAIMS_SQL = `UPDATE chat_bot_ai_claims SET status = 'settled', settled_at = NOW()
  WHERE status IN ('held', 'sent') AND created_at < NOW() - INTERVAL '10 minutes'`;

function applyCounterClaim(store, args) {
  const [botId, channel, kind, window, max] = args;
  const key = `${botId}|${channel}|${kind}|${window}`;
  const current = store.get(key) || 0;
  if (!(Number(max) > 0) || current >= max) return { rows: [] };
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

function claimStore(store) {
  if (!store.claims) store.claims = [];
  if (!store.counters) store.counters = new Map();
  return store;
}

function applyClaimSpend(store, args, windowStart) {
  const kept = claimStore(store);
  const [botId, cents, cap] = args;
  const amount = Number(cents);
  const limit = Number(cap);
  if (!(amount > 0) || amount > limit) return { rows: [] };
  const key = `${botId}|*|ai_spend|${windowStart}`;
  const next = (kept.counters.get(key) || 0) + amount;
  if (next > limit) return { rows: [] };
  kept.counters.set(key, next);
  const id = `${botId}:${kept.claims.length + 1}:${windowStart}`;
  kept.claims.push({
    id,
    bot_id: botId,
    window_start: windowStart,
    cents: amount,
    status: 'held',
    created_at: Date.now()
  });
  return { rows: [{ id, window_start: windowStart }] };
}

function applyMarkSent(store, args) {
  const claim = claimStore(store).claims.find(row => row.id === args[0] && row.status === 'held');
  if (!claim) return { rows: [] };
  claim.status = 'sent';
  return { rows: [{ id: claim.id }] };
}

function applyRefund(store, args) {
  const kept = claimStore(store);
  const claim = kept.claims.find(row => row.id === args[0]);
  const zeroUsage = args[1] === true;
  if (!claim) return { rows: [] };
  const allowed = claim.status === 'held' || (claim.status === 'sent' && zeroUsage);
  if (!allowed) return { rows: [] };
  claim.status = 'refunded';
  claim.settled_at = Date.now();
  const key = `${claim.bot_id}|*|ai_spend|${claim.window_start}`;
  const hits = Math.max((kept.counters.get(key) || 0) - claim.cents, 0);
  kept.counters.set(key, hits);
  return { rows: [{ hits }] };
}

function applySettle(store, args) {
  const claim = claimStore(store).claims.find(row => row.id === args[0] && (row.status === 'held' || row.status === 'sent'));
  if (!claim) return { rows: [] };
  claim.status = 'settled';
  claim.settled_at = Date.now();
  return { rows: [{ id: claim.id }] };
}

function applyClaimSweep(store, at = Date.now()) {
  const kept = claimStore(store);
  const cutoff = at - 10 * 60 * 1000;
  for (const claim of kept.claims) {
    if ((claim.status === 'held' || claim.status === 'sent') && claim.created_at < cutoff) {
      claim.status = 'settled';
      claim.settled_at = at;
    }
  }
  return kept.claims;
}

function createLimiter({ now = () => Date.now(), limits = {} } = {}) {
  const rules = { ...DEFAULTS };
  for (const [kind, rule] of Object.entries(limits)) {
    if (!rule || !Number.isFinite(rule.max) || !Number.isFinite(rule.ms) || rule.ms <= 0) continue;
    rules[kind] = { ms: rule.ms, max: rule.max };
  }
  const buckets = new Map();
  function sweep(at = now()) {
    for (const [id, bucket] of buckets) {
      if (at >= bucket.start + bucket.ms) buckets.delete(id);
    }
  }
  function allow(key, kind) {
    const rule = rules[kind] || DEFAULTS.send;
    const t = now();
    const start = Math.floor(t / rule.ms) * rule.ms;
    buckets.delete(`${key}|${kind}|${start - rule.ms}`);
    if (buckets.size > 10_000) sweep(t);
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
  const timer = setInterval(() => sweep(), 60_000);
  timer.unref?.();
  return { allow, rules, size: () => buckets.size, sweep };
}

module.exports = {
  createLimiter,
  overLimit,
  DEFAULTS,
  COUNTER_SQL,
  SPEND_SQL,
  CLAIM_SQL,
  MARK_SENT_SQL,
  REFUND_SQL,
  SETTLE_SQL,
  SWEEP_CLAIMS_SQL,
  applyCounterClaim,
  applySpendClaim,
  applyClaimSpend,
  applyMarkSent,
  applyRefund,
  applySettle,
  applyClaimSweep
};
