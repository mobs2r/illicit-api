"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

function sourceText() {
  const root = path.join(__dirname, "..", "src");
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js")) files.push(fs.readFileSync(full, "utf8"));
    }
  };
  walk(root);
  return files.join("\n");
}

test("the checker never writes a global ban or calls excluded sites", () => {
  const text = sourceText();
  assert.equal(text.includes("global_bans"), false);
  for (const host of ["lazypurple.com", "edan.gg", "gamrs.co", "skial.com", "csiservers.com"]) {
    assert.equal(text.includes(`https://${host}`), false, host);
    assert.equal(text.includes(`http://${host}`), false, host);
  }
  assert.equal(text.includes("communitybanlist.com/search"), false);
  assert.equal(text.includes("steamhistory.net/api"), false);
  assert.equal(text.includes("steamhistory.net/search"), false);
  assert.equal(text.includes("rejectUnauthorized: false"), false);
  assert.equal(text.includes("rejectUnauthorized:false"), false);
});

test("blank steamhistory and community ban list keys do not build a fetch", async () => {
  const { collectSteamHistory } = require("../src/sources/steamhistory");
  const { collectCommunityBanList } = require("../src/sources/communitybanlist");
  const http = { get() { throw new Error("fetch"); } };
  const cursor = { get: () => 0, set() {} };
  const history = await collectSteamHistory({
    config: { steamHistoryKey: "", steamHistoryUrl: "", fetchLimit: 20 },
    http,
    cursor,
    targets: [],
    banSources: [],
  });
  assert.equal(history.skipped, "no_key");
  const blocked = await collectSteamHistory({
    config: {
      steamHistoryKey: "key",
      steamHistoryUrl: "https://steamhistory.net/api/bans",
      fetchLimit: 20,
    },
    http,
    cursor,
    targets: [{ steamId64: "76561198000000001" }],
    banSources: [{ source_key: "steamhistory", enabled: true }],
  });
  assert.equal(blocked.skipped, "robots_blocked_path");
  const community = await collectCommunityBanList({
    config: { cblApiUrl: "https://communitybanlist.com/search/76561198000000001" },
    http,
    banSources: [{ source_key: "communitybanlist", enabled: true }],
  });
  assert.equal(community.skipped, "robots_blocked_path");
});
