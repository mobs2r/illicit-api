"use strict";

const http = require("http");
const crypto = require("crypto");
const { loadConfig, secretLooksRandom } = require("./config");
const { createDbStore } = require("./cases/store");
const { createPool } = require("./db/pool");
const { createAdapter } = require("./db/adapter");
const { hashKind, passwordMatches, signSession, readSession, safeEqual, sessionHash } = require("./auth");
const { renderLogin, renderDetail, renderList, layout } = require("./admin/html");
const { signalsFrom } = require("./cases/store");
const { scrub, log } = require("./log");
const { isId64 } = require("./ids/steam");

const CASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID = CASE_ID;
const FAILURE_CAP = 1000;
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_GLOBAL_MAX = 30;
const LOGIN_IP_MAX = 8;

function header(req, name) {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0] || "";
  return value ? String(value) : "";
}

function proxyTrusted(remote, trustedProxy) {
  const setting = String(trustedProxy || "").trim();
  if (!setting) return false;
  if (setting === "1" || setting.toLowerCase() === "true" || setting.toLowerCase() === "railway") return true;
  const peers = setting.split(",").map((part) => part.trim()).filter(Boolean);
  return peers.includes(remote);
}

function clientIp(req, options = {}) {
  const remote = (req.socket && req.socket.remoteAddress) || "local";
  if (!proxyTrusted(remote, options.trustedProxy)) return remote;
  const forwarded = header(req, "x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((part) => part.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  const real = header(req, "x-real-ip").split(",")[0].trim();
  if (real) return real;
  return remote;
}

function loginBackoffMs(recentCount, threshold = LOGIN_GLOBAL_MAX) {
  if (recentCount < threshold) return 0;
  const steps = Math.min(recentCount - threshold, 5);
  return Math.min(30_000, 1000 * (2 ** steps));
}

function privateHost(req) {
  const name = header(req, "host").toLowerCase().split(":")[0];
  return name === "localhost" || name === "127.0.0.1" || name === "::1" || name.endsWith(".railway.internal");
}

function createMemorySessions() {
  const rows = new Map();
  return {
    async create({ sid, csrf, expiresAt }) {
      rows.set(sid, { sid, csrf, expiresAt });
    },
    async get(sid) {
      const row = rows.get(sid);
      if (!row) return null;
      if (Date.parse(row.expiresAt) <= Date.now()) {
        rows.delete(sid);
        return null;
      }
      return row;
    },
    async delete(sid) {
      rows.delete(sid);
    },
  };
}

function noteFailure(failures, ip, now, cap) {
  const block = failures.get(ip);
  const expired = Boolean(block && block.until && block.until <= now);
  const fails = !block || expired ? 1 : block.fails + 1;
  failures.delete(ip);
  failures.set(ip, { fails, until: fails >= LOGIN_IP_MAX ? now + 10 * 60 * 1000 : 0 });
  while (failures.size > cap) {
    const oldest = failures.keys().next().value;
    failures.delete(oldest);
  }
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error("too large");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    ...headers,
  });
  res.end(body);
}

function layoutMissing() {
  return layout("missing", "<p>that case is not in the bin</p>");
}

function bearer(req) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
  return match ? match[1].trim() : "";
}

function createServer({ config, store, db, sessions, matches = passwordMatches, now = Date.now, sleep }) {
  const failures = new Map();
  const attempts = [];
  const sessionStore = sessions || createMemorySessions();
  const failureCap = config.failureMapCap || FAILURE_CAP;
  const globalMax = config.loginGlobalMax || LOGIN_GLOBAL_MAX;
  const windowMs = config.loginWindowMs || LOGIN_WINDOW_MS;
  const pause = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  function attemptDelay(at) {
    while (attempts.length && attempts[0] <= at - windowMs) attempts.shift();
    const delay = loginBackoffMs(attempts.length, globalMax);
    attempts.push(at);
    return delay;
  }

  function cookie(token) {
    const secure = config.cookieSecure ? "; Secure" : "";
    return `tdesk=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200${secure}`;
  }

  async function sessionFrom(req) {
    const raw = String(req.headers.cookie || "");
    const match = /(?:^|;\s*)tdesk=([^;]+)/.exec(raw);
    if (!match) return null;
    const parsed = readSession(config.sessionSecret, decodeURIComponent(match[1]), now());
    if (!parsed) return null;
    const row = await sessionStore.get(sessionHash(parsed.sid));
    if (!row || row.csrf !== parsed.csrf) return null;
    return parsed;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://desk.local");
      if (req.method === "GET" && url.pathname === "/healthz") {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        res.end("ok");
        return;
      }
      if (url.pathname === "/internal" || url.pathname.startsWith("/internal/")) {
        send(res, 404, layoutMissing());
        return;
      }
      if (req.method === "GET" && url.pathname === "/login") {
        send(res, 200, renderLogin(false));
        return;
      }
      if (req.method === "POST" && url.pathname === "/login") {
        const at = now();
        const ip = clientIp(req, { trustedProxy: config.trustedProxy });
        const delay = attemptDelay(at);
        if (delay > 0) await pause(delay);
        const block = failures.get(ip);
        if (block && block.until > at) {
          send(res, 429, renderLogin(true));
          return;
        }
        const form = new URLSearchParams(await readBody(req, 20_000));
        const ok = await matches(form.get("password") || "", config.adminHash);
        if (!ok) {
          noteFailure(failures, ip, at, failureCap);
          send(res, 401, renderLogin(true));
          return;
        }
        failures.delete(ip);
        const sid = crypto.randomBytes(16).toString("base64url");
        const csrf = crypto.randomBytes(18).toString("base64url");
        const exp = at + 12 * 3600 * 1000;
        await sessionStore.create({ sid: sessionHash(sid), csrf, expiresAt: new Date(exp).toISOString() });
        const token = signSession(config.sessionSecret, sid, csrf, exp);
        send(res, 303, "", { location: "/cases", "set-cookie": cookie(token) });
        return;
      }

      const session = await sessionFrom(req);
      if (!session) {
        send(res, 303, "", { location: "/login" });
        return;
      }
      if (req.method === "POST" && url.pathname === "/logout") {
        const form = new URLSearchParams(await readBody(req, 20_000));
        if (!safeEqual(form.get("csrf") || "", session.csrf)) {
          send(res, 400, "bad token");
          return;
        }
        await sessionStore.delete(sessionHash(session.sid));
        send(res, 303, "", {
          location: "/login",
          "set-cookie": "tdesk=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
        });
        return;
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/cases")) {
        send(res, 200, renderList(await store.list(), session.csrf));
        return;
      }
      const detail = /^\/cases\/([0-9a-f-]{36})$/i.exec(url.pathname);
      if (detail && CASE_ID.test(detail[1]) && req.method === "GET") {
        const row = await store.get(detail[1]);
        if (!row) {
          send(res, 404, layoutMissing());
          return;
        }
        send(res, 200, renderDetail(row, session.csrf, url.searchParams.get("saved")));
        return;
      }
      if (detail && CASE_ID.test(detail[1]) && req.method === "POST") {
        const form = new URLSearchParams(await readBody(req, 20_000));
        if (!safeEqual(form.get("csrf") || "", session.csrf)) {
          send(res, 400, "bad token");
          return;
        }
        const status = form.get("status");
        const note = String(form.get("note") || "").trim();
        if (!["confirmed", "dismissed", "disputed"].includes(status) || note.length < 3) {
          send(res, 400, "need a note");
          return;
        }
        const row = await store.decide(detail[1], { status, note });
        if (!row) {
          send(res, 404, layoutMissing());
          return;
        }
        let saved = "desk";
        if (db) {
          try {
            const result = await db.reviewTrust({
              illicitId: row.illicitId,
              deskStatus: status,
              note,
              reviewerId: config.deskAdminId,
            });
            if (result.applied) saved = "db";
          } catch (error) {
            log("error", { msg: "review skipped", detail: error.message });
          }
        }
        send(res, 303, "", { location: `/cases/${row.id}?saved=${saved}` });
        return;
      }
      send(res, 404, layoutMissing());
    } catch (error) {
      const status = error.status || 500;
      log("error", { msg: "desk error", detail: error.message });
      send(res, status, status === 413 ? "too large" : "desk error");
    }
  });
  server.loginFailures = failures;
  return server;
}

function createPrivateServer({ config, store }) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://desk.local");
      if (req.method === "GET" && url.pathname === "/healthz") {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        res.end("ok");
        return;
      }
      if (!privateHost(req) || url.pathname !== "/internal/cases") {
        send(res, 404, "no");
        return;
      }
      if (!secretLooksRandom(config.ingestToken) || !safeEqual(bearer(req), config.ingestToken)) {
        send(res, 401, "no");
        return;
      }
      if (req.method === "GET") {
        const pending = (await store.list()).filter((row) => row.status === "pending");
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ cases: pending }));
        return;
      }
      if (req.method === "POST") {
        const body = JSON.parse(await readBody(req, 1_000_000) || "{}");
        const incoming = Array.isArray(body.cases) ? body.cases.slice(0, 100) : [];
        const results = [];
        for (const row of incoming) {
          if (!UUID.test(String(row.illicitId || "")) || !isId64(row.steamId64)) {
            results.push({ ignored: true });
            continue;
          }
          results.push(await store.savePending({
            id: row.id,
            illicitId: row.illicitId,
            steamId64: row.steamId64,
            score: row.score,
            band: row.band,
            dbScore: row.dbScore,
            signals: signalsFrom(row.signals),
            breakdown: row.breakdown || [],
          }));
        }
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({
          results: results.map((item) => ({
            id: item.id || null,
            created: Boolean(item.created),
            ignored: Boolean(item.ignored),
          })),
        }));
        return;
      }
      send(res, 404, "no");
    } catch (error) {
      const status = error.status || 400;
      log("error", { msg: "private ingest error", detail: error.message });
      send(res, status, "no");
    }
  });
}

function listen(server, port) {
  return new Promise((resolve) => {
    server.listen(port, "0.0.0.0", () => resolve(server.address().port));
  });
}

async function requireDeskReviewer(db, reviewerId) {
  let allowed = false;
  try {
    allowed = await db.reviewerIsAdmin(reviewerId);
  } catch (error) {
    const failure = new Error("could not verify TRUST_DESK_ADMIN_ID");
    failure.cause = error;
    throw failure;
  }
  if (!allowed) throw new Error("TRUST_DESK_ADMIN_ID is not an omerta admin");
}

async function main() {
  const config = loadConfig();
  if (!hashKind(config.adminHash)) {
    log("error", { msg: "TRUST_ADMIN_HASH must be a bcrypt or argon2 hash" });
    process.exit(1);
  }
  if (!secretLooksRandom(config.sessionSecret)) {
    log("error", { msg: "TRUST_SESSION_SECRET must be at least 32 characters" });
    process.exit(1);
  }
  if (!UUID.test(config.deskAdminId)) {
    log("error", { msg: "TRUST_DESK_ADMIN_ID must be the desk admin account uuid" });
    process.exit(1);
  }
  if (!config.deskDatabaseUrl) {
    log("error", { msg: "TRUST_DESK_DATABASE_URL is required" });
    process.exit(1);
  }
  if (!config.dbCaCert) {
    log("error", { msg: "TRUST_DB_CA_CERT is required" });
    process.exit(1);
  }
  if (config.privatePort && config.privatePort === config.port) {
    log("error", { msg: "TRUST_PRIVATE_PORT must be a different port from PORT" });
    process.exit(1);
  }
  if (config.privatePort && !secretLooksRandom(config.ingestToken)) {
    log("error", { msg: "TRUST_INGEST_TOKEN must be at least 32 characters when the private port is set" });
    process.exit(1);
  }
  const pool = createPool(config.deskDatabaseUrl, config.dbCaCert, "trust_desk");
  const db = createAdapter(pool);
  try {
    await requireDeskReviewer(db, config.deskAdminId);
  } catch (error) {
    log("error", { msg: error.message });
    await pool.end();
    process.exit(1);
  }
  const store = createDbStore(db);
  const server = createServer({ config, store, db, sessions: db.sessions });
  const privateServer = config.privatePort
    ? createPrivateServer({ config, store })
    : null;
  await listen(server, config.port);
  if (privateServer) await listen(privateServer, config.privatePort);
  log("info", { msg: "desk listening", port: config.port, privatePort: config.privatePort || null });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      server.close(() => {
        const finish = () => pool.end().finally(() => process.exit(0));
        if (privateServer) privateServer.close(finish);
        else finish();
      });
    });
  }
}

if (require.main === module) {
  main().catch((error) => {
    log("error", { msg: scrub(error.message) });
    process.exit(1);
  });
}

module.exports = {
  createServer,
  createPrivateServer,
  createMemorySessions,
  clientIp,
  proxyTrusted,
  loginBackoffMs,
  privateHost,
  noteFailure,
  requireDeskReviewer,
};
