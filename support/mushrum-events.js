'use strict';

// Fire-and-forget product events. Off unless both MUSHRUM_URL and
// MUSHRUM_API_KEY are set. Never throws, never blocks the caller, and never
// forwards chat bodies, emails, IP addresses, or names.

const SAFE_KEYS = new Set(['provider', 'route', 'method', 'channel', 'path', 'kind']);
const MUSHRUM_FETCH_TIMEOUT_MS = 10000;

function endpoint(base) {
  return `${String(base || '').replace(/\/+$/, '')}/v1/events`;
}

function createMushrumEvents(env = process.env, fetchImpl = global.fetch) {
  const base = String(env.MUSHRUM_URL || '').trim();
  const apiKey = String(env.MUSHRUM_API_KEY || '').trim();
  const enabled = Boolean(base && apiKey);
  const url = enabled ? endpoint(base) : '';
  let queue = [];
  let timer = null;
  const flushDelayMs = Number(env.MUSHRUM_FLUSH_MS) > 0 ? Number(env.MUSHRUM_FLUSH_MS) : 1000;
  const maxBatch = 25;

  function sanitize(event) {
    const name = String(event?.event || event?.name || '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{0,40}$/.test(name)) return null;
    const source = event?.properties && typeof event.properties === 'object' && !Array.isArray(event.properties)
      ? event.properties
      : {};
    const properties = {};
    for (const key of SAFE_KEYS) {
      if (!(key in source)) continue;
      const value = source[key];
      if (typeof value === 'boolean') properties[key] = value;
      else if (typeof value === 'number' && Number.isFinite(value)) properties[key] = value;
      else if (typeof value === 'string') {
        const clean = value.replace(/[\r\n\t]/g, ' ').trim().slice(0, 80);
        if (clean && !/@/.test(clean)) properties[key] = clean;
      }
    }
    return { event: name, product: 'omerta', ts: new Date().toISOString(), properties };
  }

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!enabled || !queue.length) return;
    const events = queue.splice(0, maxBatch);
    Promise.resolve().then(() => fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({ events }),
      signal: AbortSignal.timeout(MUSHRUM_FETCH_TIMEOUT_MS)
    })).catch(() => {});
    if (queue.length) schedule();
  }

  function schedule() {
    if (timer || !enabled) return;
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, flushDelayMs);
    timer.unref?.();
  }

  function track(event) {
    if (!enabled) return;
    try {
      const clean = sanitize(event);
      if (!clean) return;
      queue.push(clean);
      if (queue.length >= maxBatch) flush();
      else schedule();
    } catch (_) {
      // Analytics must not affect the request.
    }
  }

  return { track, flush, enabled, sanitize };
}

module.exports = { MUSHRUM_FETCH_TIMEOUT_MS, SAFE_KEYS, createMushrumEvents, endpoint };
