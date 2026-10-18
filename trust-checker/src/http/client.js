"use strict";

const { parseRobots, isAllowed } = require("./robots");
const { createHostGate, withBackoff } = require("./limit");
const { parseJsonPreserveIds } = require("./json");

const DAY = 24 * 60 * 60 * 1000;
const API_HOSTS = new Set(["api.steampowered.com", "kztimerglobal.com"]);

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

function createHttp({ fetch, cache, userAgent, now = Date.now, sleep, minIntervalMs = 5000 }) {
  const gate = createHostGate({
    intervalMs: minIntervalMs,
    now,
    sleep: sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  });
  const blocked = new Set();

  async function loadRobots(host) {
    const key = `robots:${host}`;
    const cached = cache.get(key);
    if (cached) return cached;
    await gate.wait(host);
    let response;
    try {
      response = await fetch(`https://${host}/robots.txt`, {
        headers: { "user-agent": userAgent, accept: "text/plain" },
        redirect: "follow",
      });
    } catch {
      const missing = { state: "unknown" };
      cache.set(key, missing, DAY);
      return missing;
    }
    if (!response.ok) {
      const missing = { state: "unknown" };
      cache.set(key, missing, DAY);
      return missing;
    }
    const text = await response.text();
    const parsed = { state: "ok", groups: parseRobots(text) };
    cache.set(key, parsed, DAY);
    return parsed;
  }

  function allowed(robots, host, urlPath) {
    if (robots.state === "unknown") return API_HOSTS.has(host);
    return isAllowed(robots.groups, urlPath, userAgent);
  }

  async function get(url, { cacheKey, ttlMs, accept, failClosed = false } = {}) {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return { ok: false, reason: "https_only" };
    const host = parsed.host;
    if (blocked.has(host)) return { ok: false, reason: "cloudflare_blocked" };
    const robots = await loadRobots(host);
    if (!allowed(robots, host, parsed.pathname)) {
      return { ok: false, reason: robots.state === "unknown" && failClosed ? "robots_unavailable" : "robots" };
    }
    if (cacheKey) {
      const hit = cache.get(cacheKey);
      if (hit != null) return { ok: true, fromCache: true, body: hit };
    }
    await gate.wait(host);
    const result = await withBackoff(async () => {
      let response;
      try {
        response = await fetch(url, {
          headers: { "user-agent": userAgent, accept: accept || "*/*" },
          redirect: "follow",
        });
      } catch {
        return { retry: true, ok: false, reason: "network" };
      }
      const text = await response.text();
      if (isCloudflareChallenge(response.status, response.headers, text)) {
        blocked.add(host);
        return { retry: false, ok: false, reason: "cloudflare_blocked" };
      }
      if (response.status === 429 || response.status >= 500) {
        return { retry: true, ok: false, reason: `http_${response.status}`, retryAfter: retryAfterSeconds(response) };
      }
      if (!response.ok) return { retry: false, ok: false, reason: `http_${response.status}` };
      return { retry: false, ok: true, text };
    }, {
      sleep: sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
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
    if (cacheKey) cache.set(cacheKey, body, ttlMs);
    return { ok: true, fromCache: false, body };
  }

  return {
    get,
    blocked,
    API_HOSTS,
  };
}

module.exports = { createHttp, isCloudflareChallenge, API_HOSTS };
