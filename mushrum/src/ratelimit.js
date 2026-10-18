export function createRateLimiter({ limit, windowMs, now = () => Date.now(), maxKeys = 10000 }) {
  const hits = new Map();
  return {
    allow(key, keyLimit = limit) {
      const cap = Number(keyLimit) > 0 ? Number(keyLimit) : limit;
      const t = now();
      if (hits.size > maxKeys) {
        const oldest = hits.keys().next().value;
        if (oldest !== undefined) hits.delete(oldest);
      }
      const slot = hits.get(key);
      if (!slot || t - slot.start >= windowMs) {
        hits.set(key, { start: t, count: 1 });
        return { ok: true, limit: cap, remaining: Math.max(0, cap - 1) };
      }
      if (slot.count >= cap) return { ok: false, limit: cap, remaining: 0 };
      slot.count += 1;
      return { ok: true, limit: cap, remaining: Math.max(0, cap - slot.count) };
    }
  };
}
