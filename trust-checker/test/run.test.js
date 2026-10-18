"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { runTrustCheck } = require("../src/run");
const { createStore } = require("../src/cases/store");
const { casePayload } = require("../src/cases/webhook");
const { planCase } = require("../src/cases/plan");

const ID = "76561198000000001";
const ILLICIT = "11111111-1111-4111-8111-111111111111";

test("a serious flag is recorded, scored, and queued without a steam id in the webhook", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trust-run-"));
  const store = createStore(path.join(dir, "cases.json"));
  const calls = [];
  const db = {
    async seedTrustWeights() {
      return { seeded: false, reason: "not_allowed" };
    },
    async listSteamIds() {
      return [{ illicitId: ILLICIT, steamId64: ID }];
    },
    async listBanSources() {
      return [{ source_key: "steam_api", enabled: true }];
    },
    async recordExternalBan(ban) {
      calls.push(["record", ban]);
      return 1;
    },
    async markExternalBansRemoved(...args) {
      calls.push(["mark", args]);
      return 0;
    },
    async computeTrust(id) {
      calls.push(["compute", id]);
      return 40;
    },
  };
  const webhookBodies = [];
  const summary = await runTrustCheck({
    config: {
      flags: { steam: true },
      webhookUrl: "https://hooks.example/trust",
      publicBase: "https://desk.example",
      ingestUrl: "",
      adminHash: "",
    },
    db,
    store,
    now: Date.parse("2026-01-01T00:00:00Z"),
    userAgent: "IllicitTrustChecker/0.1 (+trust-desk@example.com)",
    fetchImpl: async (url, options) => {
      webhookBodies.push({ url, body: options.body });
      return { ok: true };
    },
    sources: [{
      name: "steam",
      flag: "steam",
      sourceKey: "steam_api",
      community: "steam",
      async collect() {
        return {
          fresh: [{
            steamId64: ID,
            bans: [{
              category: "vac",
              status: "active",
              permanent: true,
              durationDays: null,
              bannedAt: "2026-01-01T00:00:00.000Z",
              externalRef: "vac",
              reason: "aimbot in the spawn",
            }],
          }],
          cached: [],
          ages: { [ID]: 4000 },
        };
      },
    }],
  });
  assert.equal(summary.casesQueued, 1);
  assert.equal(calls[0][0], "record");
  assert.equal(calls[0][1].reason, undefined);
  assert.equal(calls[1][0], "mark");
  assert.equal(calls[2][0], "compute");
  assert.equal(calls[2][1], ILLICIT);
  assert.equal(webhookBodies.length, 1);
  const payload = JSON.parse(webhookBodies[0].body);
  assert.equal(payload.event, "trust_case_queued");
  assert.equal(payload.case_url.startsWith("https://desk.example/cases/"), true);
  assert.equal(JSON.stringify(payload).includes(ID), false);
  assert.deepEqual(payload, casePayload("https://desk.example", { id: payload.case_url.split("/").pop(), band: payload.band }));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "cases.json"), "utf8"));
  assert.equal(saved.cases[0].steamId64, ID);
  assert.equal(JSON.stringify(saved).includes("aimbot"), false);
});

test("planCase queues a new serious flag once and a drop into watch", () => {
  const scored = { band: "normal", score: 65 };
  const bans = [{ status: "active", category: "vac", externalRef: "vac" }];
  assert.equal(planCase({ previous: null, scored, bans }).queue, true);
  assert.equal(planCase({
    previous: { seenRefs: ["vac"], band: "normal", openCaseId: null },
    scored,
    bans,
  }).queue, false);
  assert.equal(planCase({
    previous: { seenRefs: ["vac"], band: "normal", openCaseId: "open" },
    scored: { band: "review", score: 10 },
    bans,
  }).queue, false);
  assert.equal(planCase({
    previous: { seenRefs: ["vac"], band: "trusted", openCaseId: null },
    scored: { band: "watch", score: 40 },
    bans: [],
  }).queue, true);
});

test("webhook builder refuses a steam id", () => {
  assert.throws(() => casePayload("https://desk.example", { id: ID, band: "watch" }));
});
