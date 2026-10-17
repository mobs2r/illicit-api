"use strict";

const http = require("http");
const crypto = require("crypto");
const { loadConfig } = require("./config");
const { createStore } = require("./cases/store");
const { createPool } = require("./db/pool");
const { createAdapter } = require("./db/adapter");
const { hashKind, passwordMatches, signSession, readSession, safeEqual } = require("./auth");
const { renderLogin, renderDetail, renderList, layout } = require("./admin/html");
const { scrub, log } = require("./log");

const CASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createServer({ config, store, db, matches = passwordMatches }) {
  const failures = new Map();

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

  function clientIp(req) {
    if (config.cookieSecure && req.headers["x-forwarded-for"]) {
      return String(req.headers["x-forwarded-for"]).split(",")[0].trim();
    }
    return req.socket.remoteAddress || "local";
  }

  function sessionFrom(req) {
    const raw = String(req.headers.cookie || "");
    const match = /(?:^|;\s*)tdesk=([^;]+)/.exec(raw);
    if (!match) return null;
    return readSession(config.adminHash, decodeURIComponent(match[1]));
  }

  function cookie(token) {
    const secure = config.cookieSecure ? "; Secure" : "";
    return `tdesk=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200${secure}`;
  }

  function bearer(req) {
    const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
    return match ? match[1].trim() : "";
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://desk.local");
      if (req.method === "GET" && url.pathname === "/healthz") {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        res.end("ok");
        return;
      }
      if (url.pathname === "/internal/cases") {
        if (!config.adminHash || !safeEqual(bearer(req), config.adminHash)) {
          send(res, 401, "no");
          return;
        }
        if (req.method === "GET") {
          const snapshot = await store.snapshot();
          res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify(snapshot));
          return;
        }
        if (req.method === "POST") {
          const body = JSON.parse(await readBody(req, 1_000_000) || "{}");
          await store.replace(body);
          res.writeHead(204, { "cache-control": "no-store" });
          res.end();
          return;
        }
      }

      if (req.method === "GET" && url.pathname === "/login") {
        send(res, 200, renderLogin(false));
        return;
      }
      if (req.method === "POST" && url.pathname === "/login") {
        const ip = clientIp(req);
        const block = failures.get(ip);
        if (block && block.until > Date.now()) {
          send(res, 429, renderLogin(true));
          return;
        }
        const form = new URLSearchParams(await readBody(req, 20_000));
        const ok = await matches(form.get("password") || "", config.adminHash);
        if (!ok) {
          const fails = (block && block.until > Date.now() ? block.fails : block && block.fails) || 0;
          const next = fails + 1;
          failures.set(ip, { fails: next, until: next >= 8 ? Date.now() + 10 * 60 * 1000 : 0 });
          send(res, 401, renderLogin(true));
          return;
        }
        failures.delete(ip);
        const token = signSession(config.adminHash, crypto.randomBytes(18).toString("base64url"), Date.now() + 12 * 3600 * 1000);
        send(res, 303, "", { location: "/cases", "set-cookie": cookie(token) });
        return;
      }

      const session = sessionFrom(req);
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
        send(res, 303, "", { location: "/login", "set-cookie": "tdesk=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0" });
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
            const result = await db.reviewTrust({ illicitId: row.illicitId, deskStatus: status, note });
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
}

function layoutMissing() {
  return layout("missing", "<p>that case is not in the bin</p>");
}

async function main() {
  const config = loadConfig();
  if (!hashKind(config.adminHash)) {
    log("error", { msg: "TRUST_ADMIN_HASH must be a bcrypt or argon2 hash" });
    process.exit(1);
  }
  const store = createStore(config.caseFile);
  let pool = null;
  let db = null;
  if (config.databaseUrl) {
    pool = createPool(config.databaseUrl);
    db = createAdapter(pool);
  }
  const server = createServer({ config, store, db });
  server.listen(config.port, "0.0.0.0", () => {
    log("info", { msg: "desk listening", port: config.port });
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      server.close(() => {
        if (pool) pool.end().finally(() => process.exit(0));
        else process.exit(0);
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

module.exports = { createServer };
