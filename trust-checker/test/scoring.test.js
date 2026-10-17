"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { scoreTrust, recencyFactor, ageAdjust } = require("../src/scoring/trust");

const NOW = Date.parse("2026-01-01T00:00:00Z");

function ban(overrides) {
  return {
    sourceKey: "steam_api",
    category: "vac",
    status: "active",
    permanent: true,
    durationDays: null,
    bannedAt: new Date(NOW).toISOString(),
    reviewed: false,
    externalRef: "vac",
    ...overrides,
  };
}

test("clean old account starts at base 80 plus 8", () => {
  const scored = scoreTrust({ bans: [], accountAgeDays: 5 * 365.25 + 1, now: NOW });
  assert.equal(scored.score, 88);
  assert.equal(scored.band, "trusted");
});

test("account younger than 30 days loses 10 and lands on the trusted line", () => {
  const scored = scoreTrust({ bans: [], accountAgeDays: 10, now: NOW });
  assert.equal(scored.score, 70);
  assert.equal(scored.band, "trusted");
  assert.equal(ageAdjust(30), 0);
  assert.equal(ageAdjust(29.9), -10);
});

test("unreviewed permanent VAC is half of 30", () => {
  const scored = scoreTrust({ bans: [ban()], accountAgeDays: null, now: NOW });
  assert.equal(scored.score, 65);
  assert.equal(scored.band, "normal");
  assert.equal(scored.lines[0].contribution, 15);
});

test("confirmed VAC uses the full type weight", () => {
  const scored = scoreTrust({
    bans: [ban({ reviewed: true })],
    accountAgeDays: null,
    now: NOW,
  });
  assert.equal(scored.score, 50);
  assert.equal(scored.band, "normal");
});

test("expired VAC is half status and half unreviewed", () => {
  const scored = scoreTrust({
    bans: [ban({ status: "expired" })],
    accountAgeDays: null,
    now: NOW,
  });
  assert.equal(scored.score, 72.5);
  assert.equal(scored.band, "trusted");
});

test("two sources corroborate at 1.25 and three at 1.5", () => {
  const minor = (sourceKey) => ban({
    sourceKey,
    category: "minor",
    reviewed: true,
    externalRef: sourceKey,
  });
  const two = scoreTrust({
    bans: [minor("steam_api"), minor("gokz")],
    accountAgeDays: null,
    now: NOW,
  });
  // 2 * 1.0 + 2 * 0.9 = 3.8, times 1.25 = 4.75
  assert.equal(two.corroboration, 1.25);
  assert.equal(two.score, 75.25);

  const three = scoreTrust({
    bans: [minor("steam_api"), minor("gokz"), minor("steamhistory")],
    accountAgeDays: null,
    now: NOW,
  });
  // 2 + 1.8 + 1.4 = 5.2, times 1.5 = 7.8
  assert.equal(three.corroboration, 1.5);
  assert.equal(three.score, 72.2);
});

test("recency falls to the 0.2 floor at one year", () => {
  assert.equal(recencyFactor(new Date(NOW).toISOString(), NOW), 1);
  assert.equal(recencyFactor(new Date(NOW - 365 * 86400000).toISOString(), NOW), 0.2);
  assert.equal(recencyFactor(null, NOW), 0.2);
  const scored = scoreTrust({
    bans: [ban({ bannedAt: new Date(NOW - 365 * 86400000).toISOString(), reviewed: true })],
    accountAgeDays: null,
    now: NOW,
  });
  assert.equal(scored.score, 74);
});

test("duration bands and source reliability change the penalty", () => {
  const short = scoreTrust({
    bans: [ban({
      permanent: false,
      durationDays: 1,
      category: "toxicity",
      sourceKey: "sb_houseofclimb",
      reviewed: true,
    })],
    accountAgeDays: null,
    now: NOW,
  });
  // 8 * 0.15 * 0.6 = 0.72
  assert.equal(short.score, 79.28);
  const small = scoreTrust({
    bans: [ban({
      category: "minor",
      sourceKey: "sb_unknown",
      reviewed: true,
    })],
    accountAgeDays: null,
    now: NOW,
  });
  // 2 * 0.3 = 0.6
  assert.equal(small.score, 79.4);
});

test("bands sit at 70, 50, and 30", () => {
  assert.equal(scoreTrust({ bans: [], accountAgeDays: null, now: NOW }).band, "trusted");
  const watch = scoreTrust({
    bans: [ban({ reviewed: true }), ban({ reviewed: true, category: "game", externalRef: "game" })],
    accountAgeDays: null,
    now: NOW,
  });
  // 30 + 25 = 55, score 25, review
  assert.equal(watch.score, 25);
  assert.equal(watch.band, "review");
});
