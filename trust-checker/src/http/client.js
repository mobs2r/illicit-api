"use strict";

const { parseRobots, isAllowed } = require("./robots");
const { createHostGate, withBackoff } = require("./limit");
const { parseJsonPreserveIds } = require("./json");

const DAY = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const API_HOSTS = new Set(["api.steampowered.com", "kztimerglobal.com"]);
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const DENY_PARTS = [
  "lazypurple.com",
  "edan.gg",
  "gamrs.co",
  "csiservers",
  "skial",
  "vandam",
];

function hostDenied(host) {
  const name = String(host || "").toLowerCase().split(":")[0];
  return DENY_PARTS.some((part) => name === part || name.endsWith(`.${part}`) || name.includes(part));
}

function hostPermitted(host, originalHost, allowHosts) {
  const name = String(host || "").toLowerCase();
  if (!name || hostDenied(name)) return false;
  if (Array.isArray(allowHosts) && allowHosts.length) {
    return allowHosts.some((item) => String(item).toLowerCase() === name);
  }
  return name === String(originalHost || "").toLowerCase();
}

function isCloudflareChallenge(status, headers, body) {
  const text = String(body || "").slice(0, 800).toLowerCase();
  const mitigated = headers.get("cf-mitigated");
  if (mitigated) return true;
  const markers = text.includes("cf-browser-verification")
    || text.includes("just a moment")
    || text.includes("attention required");
  if (!markers) return false;
  const server = String(headers.get("server") || "").toLowerCase();
  return status === 403 || status === 503 || server.includes("cloudflare") || markers;
}

function retryAfterSeconds(response) {
  const raw = response.headers.get("retry-after");
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

async function readCapped(response, limit = MAX_BODY_BYTES) {
  const reader = response.body && typeof response.body.getReader === "function"
    ? response.body.getReader()
    : null;
  if (!reader) {
    const text = typeof response.text === "function" ? await response.text() : "";
    if (Buffer.byteLength(text) > limit) return { ok: false, reason: "body_too_large" };
    return { ok: true, text };
  }
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      try { await reader.cancel(); } catch { /* body already closed */ }
      return { ok: false, reason: "body_too_large" };
    }
    chunks.push(Buffer.from(value));
  }
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") };
}

async function discard(response) {
  try {
    if (response.body && typeof response.body.cancel === "function") await response.body.cancel();
    else if (typeof response.text === "function") await response.text();
  } catch { /* ignore a body we are not keeping */ }
}

function createHttp({ fetch, cache, userAgent, now = Date.now, sleep, minIntervalMs = 5000 }) {
  const gate = createHostGate({
    intervalMs: minIntervalMs,
    now,
    sleep: sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  });
  const blocked = new Set();
  const pause = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  function fetchOnce(url, accept) {
    return fetch(url, {
      headers: { "user-agent": userAgent, accept: accept || "*/*" },
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  }

  async function loadRobots(host) {
    const key = `robots:${host}`;
    const cached = await cache.get(key);
    if (cached) return cached;
    await gate.wait(host);
    let response;
    try {
      let current = new URL(`https://${host}/robots.txt`);
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        if (current.protocol !== "https:" || !hostPermitted(current.host, host)) {
          throw new Error("robots_redirect");
        }
        response = await fetchOnce(current.toString(), "text/plain");
        if (!REDIRECT.has(response.status)) break;
        const location = response.headers.get("location");
        await discard(response);
        if (!location || hop === MAX_REDIRECTS) throw new Error("robots_redirect");
        current = new URL(location, current);
        response = null;
      }
    } catch {
      const missing = { state: "unknown" };
      await cache.set(key, missing, DAY);
      return missing;
    }
    if (!response || !response.ok) {
      const missing = { state: "unknown" };
      await cache.set(key, missing, DAY);
      return missing;
    }
    const capped = await readCapped(response);
    if (!capped.ok) {
      const missing = { state: "unknown" };
      await cache.set(key, missing, DAY);
      return missing;
    }
    const parsed = { state: "ok", groups: parseRobots(capped.text) };
    await cache.set(key, parsed, DAY);
    return parsed;
  }

  function allowed(robots, host, urlPath) {
    if (robots.state === "unknown") return API_HOSTS.has(host);
    return isAllowed(robots.groups, urlPath, userAgent);
  }

  async function get(url, { cacheKey, ttlMs, accept, failClosed = false, allowHosts } = {}) {
    let start;
    try {
      start = new URL(url);
    } catch {
      return { ok: false, reason: "bad_url" };
    }
    if (start.protocol !== "https:") return { ok: false, reason: "https_only" };
    if (!hostPermitted(start.host, start.host, allowHosts)) return { ok: false, reason: "host_not_allowed" };
    if (blocked.has(start.host)) return { ok: false, reason: "cloudflare_blocked" };
    const robots = await loadRobots(start.host);
    if (!allowed(robots, start.host, start.pathname)) {
      return { ok: false, reason: robots.state === "unknown" && failClosed ? "robots_unavailable" : "robots" };
    }
    if (cacheKey) {
      const hit = await cache.get(cacheKey);
      if (hit != null) return { ok: true, fromCache: true, body: hit };
    }
    const result = await withBackoff(async () => {
      let current = new URL(start.toString());
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        if (current.protocol !== "https:") return { retry: false, ok: false, reason: "https_only" };
        if (!hostPermitted(current.host, start.host, allowHosts)) {
          return { retry: false, ok: false, reason: "host_not_allowed" };
        }
        if (blocked.has(current.host)) return { retry: false, ok: false, reason: "cloudflare_blocked" };
        if (hop > 0) {
          const hopRobots = await loadRobots(current.host);
          if (!allowed(hopRobots, current.host, current.pathname)) {
            const reason = hopRobots.state === "unknown" && failClosed ? "robots_unavailable" : "robots";
            return { retry: false, ok: false, reason };
          }
        }
        await gate.wait(current.host);
        let response;
        try {
          response = await fetchOnce(current.toString(), accept);
        } catch (error) {
          const name = error && error.name;
          const reason = name === "TimeoutError" || name === "AbortError" ? "timeout" : "network";
          return { retry: true, ok: false, reason };
        }
        if (REDIRECT.has(response.status)) {
          const location = response.headers.get("location");
          await discard(response);
          if (!location || hop === MAX_REDIRECTS) return { retry: false, ok: false, reason: "redirect" };
          current = new URL(location, current);
          continue;
        }
        const capped = await readCapped(response);
        if (!capped.ok) return { retry: false, ok: false, reason: capped.reason };
        if (isCloudflareChallenge(response.status, response.headers, capped.text)) {
          blocked.add(current.host);
          return { retry: false, ok: false, reason: "cloudflare_blocked" };
        }
        if (response.status === 429 || response.status >= 500) {
          return { retry: true, ok: false, reason: `http_${response.status}`, retryAfter: retryAfterSeconds(response) };
        }
        if (!response.ok) return { retry: false, ok: false, reason: `http_${response.status}` };
        return { retry: false, ok: true, text: capped.text };
      }
      return { retry: false, ok: false, reason: "redirect" };
    }, {
      sleep: pause,
      retryAfter: (item) => item.retryAfter,
    });
    if (!result.ok) return { ok: false, reason: result.reason };
    let body = result.text;
    if (accept && accept.includes("json")) {
      try {
        body = parseJsonPreserveIds(result.text);
      } catch {
        return { ok: false, reason: "bad_json" };
      }
    }
    if (cacheKey) await cache.set(cacheKey, body, ttlMs);
    return { ok: true, fromCache: false, body };
  }

  return {
    get,
    blocked,
    API_HOSTS,
  };
}

module.exports = {
  createHttp,
  isCloudflareChallenge,
  API_HOSTS,
  hostPermitted,
  hostDenied,
  readCapped,
  MAX_BODY_BYTES,
  FETCH_TIMEOUT_MS,
};
