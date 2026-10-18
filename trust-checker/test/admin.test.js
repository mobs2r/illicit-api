"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { createServer } = require("../src/server");
const { createMemoryStore } = require("../src/cases/store");
const { renderDetail, renderList } = require("../src/admin/html");

const STEAM = "76561198000000001";
const CASE_ID = "22222222-2222-4222-8222-222222222222";
const ILLICIT = "11111111-1111-4111-8111-111111111111";

async function hashPassword(password) {
  const { bcrypt } = require("hash-wasm");
  return bcrypt({
    password,
    salt: crypto.randomBytes(16),
    costFactor: 4,
    outputType: "encoded",
  });
}

test("the desk page hides foreign writeups and does not ban", async () => {
  const poisoned = {
    id: CASE_ID,
    createdAt: "2026-01-01T00:00:00.000Z",
    band: "normal",
    score: 65,
    dbScore: 40,
    status: "pending",
    steamId64: STEAM,
    note: "",
    reason: "aimbot in the spawn",
    signals: [{
      sourceKey: "steam_api",
      category: "vac",
      status: "active",
      durationClass: "perm",
      reason: "aimbot in the spawn",
    }],
    breakdown: [{ sourceKey: "steam_api", category: "vac", status: "active", durationClass: "perm", contribution: 15 }],
    audit: [{ at: "2026-01-01T00:00:00.000Z", action: "queued" }],
  };
  const list = renderList([poisoned], "csrf-token");
  const detail = renderDetail(poisoned, "csrf-token", null);
  assert.equal(list.includes(STEAM), false);
  assert.equal(list.includes("aimbot"), false);
  assert.equal(detail.includes(STEAM), true);
  assert.equal(detail.includes("aimbot"), false);
  assert.match(detail, /None of these ban anyone/);
  assert.match(detail, /FLAG ONLY/);
});

test("login, confirm, and logout invalidate the session", async () => {
  const store = createMemoryStore();
  await store.savePending({
    id: CASE_ID,
    illicitId: ILLICIT,
    steamId64: STEAM,
    score: 65,
    band: "normal",
    dbScore: null,
    signals: [{ sourceKey: "steam_api", category: "vac", status: "active", durationClass: "perm", externalRef: "vac" }],
    breakdown: [],
  });
  const adminHash = await hashPassword("desk-test-pass");
  const server = createServer({
    config: {
      adminHash,
      sessionSecret: "s".repeat(32),
      cookieSecure: false,
      deskAdminId: "",
      ingestToken: "t".repeat(32),
    },
    store,
    db: null,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await fetch(`${base}/healthz`);
    assert.equal(await health.text(), "ok");
    const locked = await fetch(`${base}/cases`, { redirect: "manual" });
    assert.equal(locked.status, 303);
    assert.equal(locked.headers.get("location"), "/login");
    const wrong = await fetch(`${base}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=nope",
    });
    assert.equal(wrong.status, 401);
    const login = await fetch(`${base}/login`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=desk-test-pass",
    });
    assert.equal(login.status, 303);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const list = await fetch(`${base}/cases`, { headers: { cookie } });
    const listHtml = await list.text();
    assert.equal(list.status, 200);
    assert.equal(listHtml.includes(STEAM), false);
    const csrf = /name="csrf" value="([^"]+)"/.exec(listHtml)[1];
    const detail = await fetch(`${base}/cases/${CASE_ID}`, { headers: { cookie } });
    const detailHtml = await detail.text();
    assert.equal(detailHtml.includes(STEAM), true);
    const note = "<script>alert(1)</script>";
    const saved = await fetch(`${base}/cases/${CASE_ID}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf, status: "confirmed", note }).toString(),
    });
    assert.equal(saved.status, 303);
    assert.match(saved.headers.get("location"), /saved=desk/);
    const after = await fetch(`${base}/cases/${CASE_ID}`, { headers: { cookie } });
    const afterHtml = await after.text();
    assert.match(afterHtml, /confirmed/);
    assert.equal(afterHtml.includes("<script>alert"), false);
    assert.match(afterHtml, /&lt;script&gt;/);
    const ingest = await fetch(`${base}/internal/cases`, {
      headers: { authorization: `Bearer ${adminHash}` },
    });
    assert.equal(ingest.status, 404);
    const withToken = await fetch(`${base}/internal/cases`, {
      headers: { authorization: `Bearer ${"t".repeat(32)}` },
    });
    assert.equal(withToken.status, 404);
    const csrfOut = /name="csrf" value="([^"]+)"/.exec(afterHtml)[1];
    const logout = await fetch(`${base}/logout`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: csrfOut }).toString(),
    });
    assert.equal(logout.status, 303);
    const replay = await fetch(`${base}/cases`, { headers: { cookie }, redirect: "manual" });
    assert.equal(replay.status, 303);
    assert.equal(replay.headers.get("location"), "/login");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
