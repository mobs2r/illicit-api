'use strict';

const DEFAULTS = {
  send: { ms: 60_000, max: 20 },
  room_send: { ms: 60_000, max: 8 },
  read: { ms: 60_000, max: 60 },
  react: { ms: 60_000, max: 30 },
  command: { ms: 60_000, max: 20 },
  webhook: { ms: 60_000, max: 30 }
};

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

module.exports = { createLimiter, overLimit, DEFAULTS };
