"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createHostGate, withBackoff } = require("../src/http/limit");
const { createHttp } = require("../src/http/client");
const { createCache } = require("../src/http/cache");

function response(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] || null },
    text: async () => body,
  };
}

test("one host waits five seconds and another host does not", async () => {
  let now = 0;
  const sleeps = [];
  const gate = createHostGate({
    intervalMs: 5000,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  });
  await gate.wait("bans.example");
  await gate.wait("bans.example");
  await gate.wait("api.example");
  assert.deepEqual(sleeps, [5000]);
});

test("server errors back off and a cloudflare challenge is not retried", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust-limit-"));
  const sleeps = [];
  const calls = [];
  const challenge = fs.readFileSync(path.join(__dirname, "..", "fixtures", "cloudflare-challenge.html"), "utf8");
  const http = createHttp({
    cache: createCache(dir, () => 0),
    userAgent: "IllicitTrustChecker/0.1 (+trust-desk@example.com)",
    now: () => 0,
    sleep: async (ms) => sleeps.push(ms),
    fetch: async (url) => {
      calls.push(url);
      if (url.endsWith("/robots.txt")) return response(200, "User-agent: *\nAllow: /\n");
      if (url.includes("flaky")) return response(503, "nope");
      return response(403, challenge, { server: "cloudflare" });
    },
  });
  const blocked = await http.get("https://bans.example/challenge", { accept: "text/html", failClosed: true });
  assert.equal(blocked.reason, "cloudflare_blocked");
  const again = await http.get("https://bans.example/again", { accept: "text/html", failClosed: true });
  assert.equal(again.reason, "cloudflare_blocked");
  assert.equal(calls.filter((url) => url.includes("challenge") || url.includes("again")).length, 1);

  const flaky = await http.get("https://api.steampowered.com/flaky", { accept: "text/html" });
  assert.equal(flaky.reason, "http_503");
  assert.equal(calls.filter((url) => url.includes("flaky")).length, 3);
  assert.ok(sleeps.some((ms) => ms >= 1000));
});

test("a disallow in robots skips the page fetch", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust-robots-"));
  const calls = [];
  const http = createHttp({
    cache: createCache(dir, () => 0),
    userAgent: "IllicitTrustChecker/0.1 (+trust-desk@example.com)",
    now: () => 0,
    sleep: async () => {},
    fetch: async (url) => {
      calls.push(url);
      if (url.endsWith("/robots.txt")) {
        return response(200, fs.readFileSync(path.join(__dirname, "..", "fixtures", "robots-steamhistory.txt"), "utf8"));
      }
      return response(200, "nope");
    },
  });
  const result = await http.get("https://steamhistory.net/api/v1/bans", {
    accept: "application/json",
    failClosed: true,
  });
  assert.equal(result.reason, "robots");
  assert.deepEqual(calls, ["https://steamhistory.net/robots.txt"]);
});

test("results cache for seven days and robots for a day", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust-cache-"));
  let now = 0;
  const cache = createCache(dir, () => now);
  await cache.set("page", { ok: true }, 7 * 24 * 60 * 60 * 1000);
  await cache.set("robots:host", { state: "ok" }, 24 * 60 * 60 * 1000);
  assert.deepEqual(await cache.get("page"), { ok: true });
  now = 24 * 60 * 60 * 1000 + 1;
  assert.equal(await cache.get("robots:host"), null);
  assert.deepEqual(await cache.get("page"), { ok: true });
  now = 7 * 24 * 60 * 60 * 1000 + 1;
  assert.equal(await cache.get("page"), null);
});
