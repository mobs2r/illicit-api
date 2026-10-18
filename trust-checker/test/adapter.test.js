"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createAdapter } = require("../src/db/adapter");

function fakePool(handlers) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      const handler = handlers.find((item) => sql.includes(item.match));
      if (!handler) return { rows: [], rowCount: 0 };
      return handler.reply(params);
    },
  };
}

test("the adapter calls only the documented functions and never stores a writeup", async () => {
  const pool = fakePool([
    { match: "has_table_privilege", reply: () => ({ rows: [{ ok: false }], rowCount: 1 }) },
    { match: "has_function_privilege", reply: () => ({ rows: [{ ok: false }], rowCount: 1 }) },
    { match: "record_external_ban", reply: () => ({ rows: [{ id: 4 }], rowCount: 1 }) },
    { match: "mark_external_bans_removed", reply: () => ({ rows: [{ removed: 1 }], rowCount: 1 }) },
    { match: "compute_trust", reply: () => ({ rows: [{ score: "61.5" }], rowCount: 1 }) },
    { match: "from core.external_ids", reply: () => ({ rows: [
      { illicit_id: "11111111-1111-4111-8111-111111111111", external_id: "76561198000000001" },
      { illicit_id: "11111111-1111-4111-8111-111111111111", external_id: "not-a-steam-id" },
    ], rowCount: 2 }) },
  ]);
  const db = createAdapter(pool);
  assert.match(db.sql.record, /core\.record_external_ban/);
  assert.match(db.sql.markRemoved, /core\.mark_external_bans_removed\(\$1::text, \$2::text, \$3::timestamptz\)/);
  assert.match(db.sql.compute, /core\.compute_trust\(\$1::uuid\)/);
  const targets = await db.listSteamIds();
  assert.equal(targets.length, 1);
  const id = await db.recordExternalBan({
    steamId64: "76561198000000001",
    sourceKey: "steam_api",
    category: "vac",
    community: "steam",
    permanent: true,
    status: "active",
    bannedAt: "2024-01-01T00:00:00.000Z",
    externalRef: "vac",
    reason: "aimbot in the spawn",
  });
  assert.equal(id, 4);
  const record = pool.calls.find((call) => call.sql.includes("record_external_ban"));
  assert.equal(record.params[2], "vac");
  assert.equal(record.params[4], null);
  assert.equal(record.params[5], 5);
  assert.equal(record.params[9], null);
  assert.equal(JSON.parse(record.params[11]).category, "vac");
  assert.equal(JSON.stringify(record.params).includes("aimbot"), false);
  assert.equal(await db.markExternalBansRemoved("76561198000000001", "steam_api", "2026-01-01T00:00:00.000Z"), 1);
  assert.equal(await db.computeTrust("11111111-1111-4111-8111-111111111111"), 61.5);
  assert.deepEqual(await db.seedTrustWeights(), { seeded: false, reason: "not_allowed" });
  assert.deepEqual(await db.reviewTrust({
    illicitId: "11111111-1111-4111-8111-111111111111",
    deskStatus: "confirmed",
    note: "flag stands",
  }), { applied: false, reason: "reviewer_required" });
  assert.deepEqual(await db.reviewTrust({
    illicitId: "11111111-1111-4111-8111-111111111111",
    deskStatus: "confirmed",
    note: "flag stands",
    reviewerId: "11111111-1111-4111-8111-111111111111",
  }), { applied: false, reason: "not_granted" });
  assert.equal(pool.calls.some((call) => call.sql.includes("core.review_trust(") && call.sql.includes("select core.review_trust")), false);
  assert.equal(pool.calls.some((call) => /insert into core\.trust_weights/i.test(call.sql)), false);
  assert.equal(await db.reviewerIsAdmin("not-a-uuid"), false);
  assert.equal(pool.calls.some((call) => call.sql.includes("trust_reviewer_is_admin")), false);
});

test("reviewerIsAdmin asks the shared staff check", async () => {
  const pool = fakePool([
    { match: "trust_reviewer_is_admin", reply: (params) => ({ rows: [{ ok: params[0].endsWith("1111") }], rowCount: 1 }) },
  ]);
  const db = createAdapter(pool);
  const owner = "b306bd00-43e4-46a2-a6b2-919b192f6145";
  assert.equal(await db.reviewerIsAdmin(owner), false);
  assert.equal(await db.reviewerIsAdmin("11111111-1111-4111-8111-111111111111"), true);
  const call = pool.calls.find((item) => item.sql.includes("trust_reviewer_is_admin"));
  assert.match(call.sql, /core\.trust_reviewer_is_admin\(\$1::uuid\)/);
  assert.equal(call.params[0], owner);
});

test("weight seed inserts checker keys without touching live keys when allowed", async () => {
  const pool = fakePool([
    { match: "has_table_privilege", reply: () => ({ rows: [{ ok: true }], rowCount: 1 }) },
    { match: "insert into core.trust_weights", reply: () => ({ rows: [], rowCount: 1 }) },
  ]);
  const db = createAdapter(pool);
  const result = await db.seedTrustWeights();
  assert.equal(result.seeded, true);
  const inserts = pool.calls.filter((call) => /insert into core\.trust_weights/i.test(call.sql));
  assert.ok(inserts.length > 10);
  assert.equal(inserts.some((call) => call.params[0] === "base"), false);
  assert.equal(inserts.some((call) => call.params[0] === "checker_base" && call.params[1] === 80), true);
  assert.match(inserts[0].sql, /on conflict \(key\) do nothing/i);
});
