"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { scrub } = require("../src/log");
const { connectionConfig } = require("../src/db/pool");
const { sessionHash, readSession } = require("../src/auth");
const { createAdapter } = require("../src/db/adapter");
const { loadConfig } = require("../src/config");
const { createMemoryStore, accountFromCases } = require("../src/cases/store");
const { createServer, clientIp, noteFailure, loginBackoffMs, requireDeskReviewer } = require("../src/server");
const { createHttp, MAX_BODY_BYTES } = require("../src/http/client");
const { createMemoryCache, createMemoryCursor } = require("../src/http/cache");
const { collectSourcebans } = require("../src/sources/sourcebans");

const STEAM = "76561198000000001";
const CASE_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";
const ILLICIT = "11111111-1111-4111-8111-111111111111";
const TOKEN = "t".repeat(43);

function response(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] || null },
    text: async () => body,
  };
}

function rawRequest({ port, method = "GET", path: urlPath = "/", headers = {}, body = "" }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      port,
      host: "127.0.0.1",
      method,
      path: urlPath,
      headers,
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

test("log scrubbing covers postgres and postgresql urls", () => {
  const line = scrub("postgres://u:secret@db/app postgresql://u:secret@db/app");
  assert.equal(line.includes("secret"), false);
  assert.match(line, /postgres:\/\/\[redacted\]/);
});

test("database tls strips every ssl query param and always pins the CA", () => {
  const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
  const { parse } = require("pg-connection-string");
  const variants = [
    "ssl=0",
    "ssl=1",
    "ssl=true",
    "ssl=false",
    "sslmode=disable",
    "sslmode=require",
    "sslmode=verify-full",
    "sslrootcert=/tmp/evil.pem",
    "sslcert=/tmp/client.pem",
    "sslkey=/tmp/client.key",
    "sslpassword=secret",
    "sslnegotiation=direct",
  ];
  assert.throws(() => connectionConfig("postgresql://trust_checker@db.supabase.co:5432/postgres?sslmode=disable", ""));
  for (const variant of variants) {
    const key = variant.slice(0, variant.indexOf("="));
    const pinned = connectionConfig(
      `postgresql://trust_checker:secret@db.supabase.co:5432/postgres?${variant}&application_name=desk`,
      pem,
    );
    const url = new URL(pinned.connectionString);
    assert.equal(url.searchParams.has(key), false, variant);
    assert.equal([...url.searchParams.keys()].some((name) => /^ssl/i.test(name)), false, variant);
    assert.equal(url.searchParams.get("application_name"), "desk");
    assert.equal(pinned.ssl.rejectUnauthorized, true);
    assert.equal(pinned.ssl.ca, pem);
    assert.equal(pinned.connectionString.includes("secret"), true);
    const parsed = parse(pinned.connectionString);
    assert.equal(parsed.ssl, undefined, variant);
    assert.equal(parsed[key], undefined, variant);
    const keyword = connectionConfig(`host=db user=trust_checker dbname=postgres ${variant}`, pem);
    assert.equal(new RegExp(`(^|\\s)${key}=`, "i").test(keyword.connectionString), false, variant);
    assert.equal(keyword.ssl.rejectUnauthorized, true);
    assert.match(keyword.connectionString, /host=db/);
  }
  const combined = [
    "ssl=0",
    "SSLMODE=disable",
    "sslrootcert=/tmp/evil.pem",
    "sslcert=/tmp/client.pem",
    "sslkey=/tmp/client.key",
    "sslpassword=pw",
    "sslnegotiation=direct",
  ].join("&");
  const all = connectionConfig(
    `postgresql://trust_checker:secret@db.supabase.co:5432/postgres?${combined}&application_name=desk`,
    pem.replace(/\n/g, "\\n"),
  );
  assert.equal(all.ssl.ca, pem);
  assert.equal(all.ssl.rejectUnauthorized, true);
  assert.equal([...new URL(all.connectionString).searchParams.keys()].some((name) => /^ssl/i.test(name)), false);
  assert.equal(parse(all.connectionString).ssl, undefined);
  const file = path.join(os.tmpdir(), `trust-ca-${process.pid}.pem`);
  fs.writeFileSync(file, pem);
  try {
    const fromFile = connectionConfig("postgresql://trust_checker@localhost/postgres?ssl=0&sslmode=require", file);
    assert.equal(fromFile.ssl.rejectUnauthorized, true);
    assert.equal(fromFile.ssl.ca, pem);
    assert.equal(fromFile.connectionString.includes("sslmode"), false);
    assert.equal(fromFile.connectionString.includes("ssl=0"), false);
  } finally {
    fs.unlinkSync(file);
  }
});

test("forwarded addresses are ignored until a trusted proxy is configured", () => {
  const req = {
    headers: { "x-real-ip": "203.0.113.9", "x-forwarded-for": "1.1.1.1, 198.51.100.2" },
    socket: { remoteAddress: "10.0.0.1" },
  };
  assert.equal(clientIp(req), "10.0.0.1");
  assert.equal(clientIp(req, { trustedProxy: "1" }), "198.51.100.2");
  assert.equal(clientIp({
    headers: { "x-real-ip": "203.0.113.9" },
    socket: { remoteAddress: "10.0.0.1" },
  }, { trustedProxy: "railway" }), "203.0.113.9");
  assert.equal(clientIp(req, { trustedProxy: "10.0.0.1" }), "198.51.100.2");
  assert.equal(clientIp(req, { trustedProxy: "10.0.0.9" }), "10.0.0.1");
  assert.equal(loginBackoffMs(1, 2), 0);
  assert.equal(loginBackoffMs(2, 2), 1000);
  assert.equal(loginBackoffMs(3, 2), 2000);
  assert.equal(loginBackoffMs(30, 2), 30_000);
  const failures = new Map();
  noteFailure(failures, "a", 0, 2);
  noteFailure(failures, "b", 0, 2);
  noteFailure(failures, "c", 0, 2);
  assert.equal(failures.size, 2);
  assert.equal(failures.has("a"), false);
});

test("a login flood slows down and still accepts the next attempt", async () => {
  const sleeps = [];
  const server = createServer({
    config: {
      adminHash: "$2b$04$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuuabcdefghijk",
      sessionSecret: "s".repeat(32),
      cookieSecure: false,
      failureMapCap: 2,
      loginGlobalMax: 2,
    },
    store: createMemoryStore(),
    matches: async () => false,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const statuses = [];
    for (const ip of ["203.0.113.1", "203.0.113.2", "203.0.113.3"]) {
      const response = await rawRequest({
        port,
        method: "POST",
        path: "/login",
        headers: {
          host: "127.0.0.1",
          "content-type": "application/x-www-form-urlencoded",
          "x-real-ip": ip,
        },
        body: "password=nope",
      });
      statuses.push(response.status);
    }
    assert.deepEqual(statuses, [401, 401, 401]);
    assert.deepEqual(sleeps, [1000]);
    assert.equal(server.loginFailures.size, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("fetches time out, cap the body, and recheck every redirect hop", async () => {
  const calls = [];
  const httpClient = createHttp({
    cache: createMemoryCache(() => 0),
    userAgent: "IllicitTrustChecker/0.1 (+trust-desk@example.com)",
    now: () => 0,
    sleep: async () => {},
    fetch: async (url, opts) => {
      calls.push({ url, redirect: opts.redirect, signal: Boolean(opts.signal) });
      if (url.endsWith("/robots.txt")) return response(200, "User-agent: *\nAllow: /hop\nDisallow: /secret\n");
      if (url.endsWith("/start")) return response(302, "", { location: "https://evil.example/steal" });
      if (url.endsWith("/hop")) return response(302, "", { location: "/secret" });
      if (url.endsWith("/huge")) return response(200, "x".repeat(MAX_BODY_BYTES + 1));
      return response(200, "ok");
    },
  });
  const offHost = await httpClient.get("https://bans.example/start", { accept: "text/html", failClosed: true });
  assert.equal(offHost.reason, "host_not_allowed");
  assert.equal(calls.some((call) => call.url.includes("evil.example")), false);
  const blockedHop = await httpClient.get("https://bans.example/hop", { accept: "text/html", failClosed: true });
  assert.equal(blockedHop.reason, "robots");
  assert.equal(calls.some((call) => call.url.endsWith("/secret")), false);
  const huge = await httpClient.get("https://bans.example/huge", { accept: "text/html", failClosed: true });
  assert.equal(huge.reason, "body_too_large");
  assert.equal(calls.every((call) => call.redirect === "manual" && call.signal), true);
});

test("sourcebans skips later id formats after one match and leaves status out of the ref", async () => {
  const calls = [];
  const hit = `<table class="listtable"><tr><td class="listtable_1_permanent">Permanent</td><td>STEAM_0:1:19867136</td><td>aimbot</td></tr></table>`;
  const empty = "<table class=\"listtable\"><tr><td>No bans found</td></tr></table>";
  let n = 0;
  const result = await collectSourcebans({
    config: { fetchLimit: 20 },
    http: {
      async get(url) {
        calls.push(url);
        n += 1;
        return { ok: true, body: n === 1 ? empty : hit };
      },
    },
    cache: createMemoryCache(() => 0),
    cursor: createMemoryCursor(),
    targets: [{ steamId64: STEAM }],
    banSources: [{ source_key: "sb_houseofclimb", enabled: true, base_url: "https://bans.houseofclimb.com" }],
  });
  assert.equal(calls.length, 2);
  assert.equal(result.fresh[0].bans.length, 1);
  assert.equal(result.fresh[0].bans[0].externalRef, "sb:nodate:perm:admin_cheating");
});

test("a decided case is not overwritten and account memory comes from case rows", async () => {
  const store = createMemoryStore();
  await store.savePending({
    id: CASE_ID,
    illicitId: ILLICIT,
    steamId64: STEAM,
    score: 65,
    band: "normal",
    signals: [{ sourceKey: "steam_api", category: "vac", status: "active", externalRef: "vac" }],
  });
  await store.decide(CASE_ID, { status: "confirmed", note: "keep this flag" });
  const ignored = await store.savePending({
    id: CASE_ID,
    illicitId: ILLICIT,
    steamId64: STEAM,
    score: 1,
    band: "review",
    signals: [{ sourceKey: "steam_api", category: "vac", status: "active", externalRef: "replaced" }],
  });
  assert.equal(ignored.ignored, true);
  const kept = await store.get(CASE_ID);
  assert.equal(kept.status, "confirmed");
  assert.equal(kept.note, "keep this flag");
  assert.equal(kept.signals[0].externalRef, "vac");
  const added = await store.savePending({
    id: OTHER_ID,
    illicitId: ILLICIT,
    steamId64: STEAM,
    score: 40,
    band: "watch",
    signals: [{ sourceKey: "gokz", category: "economy", status: "active", externalRef: "econ" }],
  });
  assert.equal(added.created.id, OTHER_ID);
  assert.equal((await store.get(CASE_ID)).status, "confirmed");
  const account = accountFromCases(await store.list());
  assert.equal(account.openCaseId, OTHER_ID);
  assert.deepEqual(account.confirmedRefs, ["vac"]);
  assert.equal(account.seenRefs.includes("econ"), true);
});

test("the desk does not ingest cases", async () => {
  const store = createMemoryStore();
  await store.savePending({
    id: CASE_ID,
    illicitId: ILLICIT,
    steamId64: STEAM,
    score: 65,
    band: "normal",
    signals: [{ sourceKey: "steam_api", category: "vac", status: "active", externalRef: "vac" }],
  });
  await store.decide(CASE_ID, { status: "dismissed", note: "not this one" });
  const server = createServer({
    config: { adminHash: "unused", sessionSecret: "s".repeat(32), cookieSecure: false },
    store,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const posted = await rawRequest({
      port,
      method: "POST",
      path: "/internal/cases",
      headers: {
        host: "desk.railway.internal",
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        cases: [{
          id: CASE_ID,
          illicitId: ILLICIT,
          steamId64: STEAM,
          status: "confirmed",
          score: 1,
          band: "review",
          note: "overwrite",
          signals: [{ sourceKey: "steam_api", category: "vac", status: "active", externalRef: "nope", reason: "aimbot" }],
        }],
      }),
    });
    assert.equal(posted.status, 404);
    const kept = await store.get(CASE_ID);
    assert.equal(kept.status, "dismissed");
    assert.equal(kept.note, "not this one");
    assert.equal(JSON.stringify(kept).includes("aimbot"), false);
    assert.equal(require("../src/server").createPrivateServer, undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("cursor advance is transactional and review_trust gets the desk admin", async () => {
  const queries = [];
  const client = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes("for update")) return { rows: [{ position: 2 }] };
      return { rows: [] };
    },
    release() {},
  };
  const calls = [];
  const pool = {
    async connect() {
      return client;
    },
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("has_function_privilege")) return { rows: [{ ok: true }], rowCount: 1 };
      if (sql.includes("select core.review_trust")) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const db = createAdapter(pool);
  const window = await db.cursor.take("steam", ["a", "b", "c", "d", "e"], 2);
  assert.deepEqual(window, ["c", "d"]);
  assert.equal(queries.some((query) => query.sql === "begin"), true);
  assert.equal(queries.some((query) => query.sql === "commit"), true);
  assert.match(db.sql.insertPending, /where core\.trust_cases\.status = 'pending'/i);
  assert.match(db.sql.insertPending, /signals, breakdown/i);
  assert.equal(/\bnote\b/i.test(db.sql.insertPending), false);
  assert.equal(/\baudit\b/i.test(db.sql.insertPending), false);
  assert.match(db.sql.decideCase, /and status = 'pending'/i);
  assert.match(db.sql.refreshPending, /and status = 'pending'/i);
  const applied = await db.reviewTrust({
    illicitId: ILLICIT,
    deskStatus: "confirmed",
    note: "flag stands",
    reviewerId: ILLICIT,
  });
  assert.equal(applied.applied, true);
  const review = calls.find((call) => call.sql.includes("select core.review_trust"));
  assert.equal(review.params[1], ILLICIT);
  assert.equal(review.params[2], "confirmed");
});

test("shipped sql checks ban source kinds and grants the desk review", () => {
  const reads = fs.readFileSync(path.join(__dirname, "..", "..", "supabase", "migrations", "20261018170000_trust_enable_reads.sql"), "utf8");
  const cases = fs.readFileSync(path.join(__dirname, "..", "..", "supabase", "migrations", "20261018171000_trust_cases.sql"), "utf8");
  for (const sql of [reads, cases]) {
    assert.match(sql, /^SET LOCAL lock_timeout = '3s';\nSET LOCAL statement_timeout = '60s';/);
    assert.equal(/\bbegin\s*;/i.test(sql), false);
    assert.equal(/\bcommit\s*;/i.test(sql), false);
  }
  const checkAt = reads.indexOf("ban_sources.kind must allow");
  const insertAt = reads.indexOf("insert into core.ban_sources");
  assert.ok(checkAt > 0 && checkAt < insertAt);
  assert.match(reads, /'''other'''/);
  assert.match(reads, /'''sourcebans'''/);
  assert.match(cases, /grant execute on function %s to trust_desk/);
  const created = cases.indexOf("create or replace function core.review_trust");
  const dropped = cases.indexOf("drop function if exists core.review_trust(uuid, uuid, text, text, numeric, text)");
  const granted = cases.indexOf("grant execute on function core.review_trust(uuid, uuid, text, text, numeric, text, boolean) to trust_desk");
  assert.ok(created > 0 && created < dropped && dropped < granted);
  assert.match(cases, /if exists \(select 1 from pg_roles where rolname = 'trust_desk'\) then\n\s+grant execute on function core\.review_trust\(uuid, uuid, text, text, numeric, text, boolean\) to trust_desk;/);
  assert.equal(/grant execute on function core\.review_trust\(uuid, uuid, text, text, numeric, text, boolean\) to (?!trust_desk\b)\w+/i.test(cases), false);
  assert.match(cases, /search_path = core, pg_temp/);
  assert.match(cases, /appeal_trust\(uuid,text\)/);
  assert.match(cases, /service_role/);
  assert.match(cases, /core_api/);
  assert.match(cases, /session_hash/);
  assert.match(cases, /revoke all on function/i);
  assert.match(cases, /using \(status = 'pending'\)/i);
  assert.match(cases, /with check \(status = 'pending'\)/);
  assert.equal(/grant execute on function %s to trust_checker/.test(cases), false);
  assert.equal(/grant delete on core\.trust_cases/i.test(cases), false);
  const workflow = fs.readFileSync(path.join(__dirname, "..", "..", ".github", "workflows", "trust-checker.yml"), "utf8");
  assert.match(workflow, /cd trust-checker && npm test/);
  assert.match(workflow, /permissions:\s*contents:\s*read/);
  assert.match(workflow, /actions\/checkout@11d5960a326750d5838078e36cf38b85af677262/);
  assert.match(workflow, /actions\/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020/);
  assert.equal(/uses:\s*actions\/(?:checkout|setup-node)@v\d/.test(workflow), false);
  assert.match(cases, /revoke update on core\.trust_cases from trust_desk/i);
  assert.match(cases, /grant update \(status, note, audit\) on core\.trust_cases to trust_desk/i);
  assert.equal(/grant select, update on core\.trust_cases to trust_desk/i.test(cases), false);
  assert.match(cases, /grant update \(\s*steam_id64, score, band, db_score, signals, breakdown, updated_at\s*\) on core\.trust_cases to trust_checker/i);
  assert.match(cases, /revoke insert, update on core\.trust_cases from trust_checker/i);
  assert.match(cases, /appeal_trust_for_product must be security definer/);
  assert.match(cases, /POST \/v1\/sharing\/appeal/);
  assert.match(cases, /core\.review_trust stays trust_desk only/);
  assert.match(cases, /new\.updated_at := now\(\)/);
  assert.match(cases, /audit can only be appended/);
  assert.match(cases, /execute function core\.trust_cases_guard\(\)/);
  assert.equal(cases.match(/create or replace function core\.review_trust/g).length, 1);
  assert.equal(cases.match(/create or replace function core\.trust_reviewer_is_admin/g).length, 1);
  assert.match(cases, /to_regprocedure\('core\.has_role\(text,text,text\)'\)/);
  assert.match(cases, /core\.has_role\('omerta', account_id, 'admin'\)/);
  assert.equal(/has_role\(text,\s*uuid,\s*text\)/.test(cases), false);
  assert.match(cases, /raise warning 'core\.has_role\(text,text,text\) is missing; trust_reviewer_is_admin is using is_staff'/);
  assert.match(cases, /select is_staff into allowed/);
  const missingRole = cases.indexOf("to_regprocedure('core.has_role(text,text,text)') is null");
  const staffFallback = cases.indexOf("select is_staff into allowed");
  const roleCall = cases.indexOf("core.has_role('omerta', account_id, 'admin')");
  assert.ok(missingRole > 0 && missingRole < staffFallback && staffFallback < roleCall);
  const wrapperAt = cases.indexOf("appeal_trust_for_product must be security definer");
  const tableAt = cases.indexOf("create table if not exists core.trust_cases");
  assert.ok(wrapperAt > 0 && wrapperAt < tableAt);
  const adminCreate = cases.indexOf("create or replace function core.trust_reviewer_is_admin");
  const adminRevoke = cases.indexOf("revoke all on function core.trust_reviewer_is_admin(uuid) from public");
  const reviewCreate = cases.indexOf("create or replace function core.review_trust");
  const reviewRevoke = cases.indexOf("revoke all on function core.review_trust(uuid, uuid, text, text, numeric, text, boolean) from public");
  assert.ok(adminCreate < adminRevoke && adminRevoke < reviewCreate && reviewCreate < reviewRevoke);
  assert.match(cases, /revoke all on function core\.trust_reviewer_is_admin\(uuid\) from anon/);
  assert.match(cases, /revoke all on function core\.trust_reviewer_is_admin\(uuid\) from authenticated/);
  assert.match(cases, /revoke all on function core\.review_trust\(uuid, uuid, text, text, numeric, text, boolean\) from anon/);
  assert.match(cases, /revoke all on function core\.review_trust\(uuid, uuid, text, text, numeric, text, boolean\) from authenticated/);
  assert.match(cases, /revoke all on function %s from trust_desk/);
  assert.equal(/grant execute on function core\.appeal_trust\([^)]*\) to trust_desk/i.test(cases), false);
  assert.match(cases, /grant insert \(\s*id, illicit_id, steam_id64, status, score, band, db_score, signals, breakdown\s*\) on core\.trust_cases to trust_checker/i);
  const insertGrant = /grant insert \(([^)]*)\) on core\.trust_cases to trust_checker/i.exec(cases);
  assert.ok(insertGrant);
  assert.equal(/\bnote\b/i.test(insertGrant[1]), false);
  assert.equal(/\baudit\b/i.test(insertGrant[1]), false);
  assert.match(cases, /supabase migration up \/ db push/);
  assert.match(cases, /psql -1 -v ON_ERROR_STOP=1/);
  assert.match(cases, /omerta-based checkout/);
  assert.match(reads, /supabase migration up \/ db push/);
  const gate = cases.indexOf("if not core.trust_reviewer_is_admin(p_reviewer)");
  const status = cases.indexOf("bad review status");
  assert.ok(gate > 0 && gate < status);
  assert.match(cases, /raise exception 'reviewer is not staff'/);
  assert.match(cases, /'review_trust', 'appeal_trust', 'trust_reviewer_is_admin'/);
  const example = fs.readFileSync(path.join(__dirname, "..", ".env.example"), "utf8");
  assert.match(example, /TRUST_DESK_ADMIN_ID=b306bd00-43e4-46a2-a6b2-919b192f6145/);
  const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");
  assert.match(readme, /b306bd00-43e4-46a2-a6b2-919b192f6145/);
  assert.match(readme, /Omerta session/);
  assert.equal(loadConfig.DESK_OWNER_ID, undefined);
});

test("review_trust keeps a manual override when the desk passes none", () => {
  const sql = fs.readFileSync(path.join(__dirname, "..", "..", "supabase", "migrations", "20261018171000_trust_cases.sql"), "utf8");
  const start = sql.indexOf("create or replace function core.review_trust");
  const end = sql.indexOf("drop function if exists core.review_trust(uuid, uuid, text, text, numeric, text)");
  const body = sql.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.match(body, /p_clear_override boolean default false/);
  assert.match(body, /p_status not in \('cleared','confirmed','pending','none'\)/);
  assert.match(body, /when p_clear_override then null/);
  assert.match(body, /when p_override is not null then p_override/);
  assert.match(body, /else override_score/);
  assert.match(body, /when p_override_reason is not null then p_override_reason/);
  assert.match(body, /else override_reason/);
  assert.equal(/override_score = p_override/.test(body), false);
  assert.equal(/override_reason = p_override_reason/.test(body), false);
  const kept = (existing, passed, clear) => {
    if (clear) return null;
    if (passed != null) return passed;
    return existing;
  };
  assert.equal(kept(42, null, false), 42);
  assert.equal(kept("manual", null, false), "manual");
  assert.equal(kept(42, 7, false), 7);
  assert.equal(kept(42, null, true), null);
  assert.equal(kept(42, 7, true), null);
});

test("the desk requires TRUST_DESK_ADMIN_ID and refuses a reviewer who is not admin", async () => {
  assert.equal(loadConfig({}).deskAdminId, "");
  assert.equal(loadConfig({ TRUST_DESK_ADMIN_ID: "  " }).deskAdminId, "");
  assert.equal(loadConfig({ TRUST_DESK_ADMIN_ID: ILLICIT }).deskAdminId, ILLICIT);
  assert.equal(require("../src/config").DESK_OWNER_ID, undefined);

  const owner = "b306bd00-43e4-46a2-a6b2-919b192f6145";
  const calls = [];
  const db = {
    async reviewerIsAdmin(id) {
      calls.push(id);
      return id === owner;
    },
  };
  await requireDeskReviewer(db, owner);
  assert.deepEqual(calls, [owner]);
  await assert.rejects(
    () => requireDeskReviewer(db, ILLICIT),
    /TRUST_DESK_ADMIN_ID is not an omerta admin/,
  );
  await assert.rejects(
    () => requireDeskReviewer({
      async reviewerIsAdmin() {
        throw new Error("function core.trust_reviewer_is_admin does not exist");
      },
    }, owner),
    /could not verify TRUST_DESK_ADMIN_ID/,
  );
});

test("an expired address lock starts over and sessions are stored as hashes", async () => {
  const locked = new Map();
  for (let i = 0; i < 8; i += 1) noteFailure(locked, "203.0.113.8", 0, 100);
  const until = locked.get("203.0.113.8").until;
  noteFailure(locked, "203.0.113.8", until, 100);
  assert.equal(locked.get("203.0.113.8").fails, 1);
  assert.equal(locked.get("203.0.113.8").until, 0);

  const rows = new Map();
  const stored = [];
  const sessions = {
    async create(row) {
      stored.push(row.sid);
      rows.set(row.sid, row);
    },
    async get(sid) {
      return rows.get(sid) || null;
    },
    async delete(sid) {
      rows.delete(sid);
    },
  };
  const server = createServer({
    config: { adminHash: "unused", sessionSecret: "s".repeat(32), cookieSecure: false },
    store: createMemoryStore(),
    sessions,
    matches: async (password) => password === "desk-test-pass",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const login = await rawRequest({
      port,
      method: "POST",
      path: "/login",
      headers: { host: "127.0.0.1", "content-type": "application/x-www-form-urlencoded" },
      body: "password=desk-test-pass",
    });
    assert.equal(login.status, 303);
    const cookie = /tdesk=([^;]+)/.exec(login.headers["set-cookie"]);
    const parsed = readSession("s".repeat(32), decodeURIComponent(cookie[1]));
    assert.equal(stored.length, 1);
    assert.equal(stored[0], sessionHash(parsed.sid));
    assert.notEqual(stored[0], parsed.sid);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
