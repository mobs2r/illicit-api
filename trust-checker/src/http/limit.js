"use strict";

function createHostGate({ intervalMs = 5000, now = Date.now, sleep }) {
  const nextAt = new Map();
  return {
    async wait(host) {
      const key = String(host || "").toLowerCase();
      const t = now();
      const at = nextAt.get(key) || 0;
      const delay = Math.max(0, at - t);
      nextAt.set(key, Math.max(at, t) + intervalMs);
      if (delay > 0) await sleep(delay);
    },
  };
}

async function withBackoff(run, { attempts = 3, sleep, baseMs = 1000, retryAfter }) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    last = await run(attempt);
    if (!last || !last.retry) return last;
    if (attempt === attempts - 1) return last;
    const hinted = Number(retryAfter ? retryAfter(last) : 0);
    const wait = hinted > 0 && hinted <= 60
      ? hinted * 1000
      : Math.min(30000, baseMs * (2 ** attempt));
    await sleep(wait);
  }
  return last;
}

module.exports = { createHostGate, withBackoff };
