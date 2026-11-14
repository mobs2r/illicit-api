"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { parsePlayerBans, parseSummaries } = require("../src/sources/steam");
const { parseGokz } = require("../src/sources/gokz");
const { parseSourcebansHtml, searchUrl } = require("../src/sources/sourcebans");
const { parseSteamHistory, refusedSteamHistoryUrl } = require("../src/sources/steamhistory");
const { refusedCommunityUrl } = require("../src/sources/communitybanlist");
const { parseJsonPreserveIds } = require("../src/http/json");
const { formats } = require("../src/ids/steam");

const fixtures = path.join(__dirname, "..", "fixtures");
const NOW = Date.parse("2026-01-01T00:00:00Z");
const ID = "76561198000000001";
const ID2 = "76561198000000002";

function read(name) {
  return fs.readFileSync(path.join(fixtures, name), "utf8");
}

function assertNoForeignText(value) {
  const text = JSON.stringify(value);
  for (const word of ["pixel", "mod-desk", "aimbot", "spawn", "203.0.113.8", "hidden", "persona"]) {
    assert.equal(text.toLowerCase().includes(word), false, word);
  }
}

test("steam bans become vac, game, and economy records without a persona", () => {
  const parsed = parsePlayerBans(JSON.parse(read("steam-bans.json")), NOW);
  const bans = parsed.get(ID);
  assert.deepEqual(bans.map((ban) => ban.category), ["vac", "game", "economy"]);
  assert.equal(bans[0].externalRef, "vac");
  assert.equal(bans[0].permanent, true);
  assert.equal(bans[0].bannedAt, new Date(NOW - 10 * 86400000).toISOString());
  assertNoForeignText(bans);
});

test("summaries keep account age only", () => {
  const ages = parseSummaries(JSON.parse(read("steam-summaries.json")), NOW);
  assert.ok(ages[ID] > 0);
  assert.equal(ages[ID2], null);
  assertNoForeignText(ages);
});

test("gokz drops notes, names, and addresses", () => {
  const bans = parseGokz(JSON.parse(read("gokz-bans.json")), NOW);
  assert.equal(bans.length, 1);
  assert.equal(bans[0].category, "admin_cheating");
  assert.equal(bans[0].permanent, true);
  assert.equal(bans[0].externalRef, "gokz:9");
  assert.equal(bans[0].steamId64, ID);
  assertNoForeignText(bans);
});

test("seventeen digit ids survive JSON parsing", () => {
  const parsed = parseJsonPreserveIds('{"steamid64":76561198000000001}');
  assert.equal(parsed.steamid64, ID);
});

test("sourcebans classic row classifies a permanent cheat ban and drops the writeup", () => {
  const bans = parseSourcebansHtml(read("sourcebans-classic.html"), ID);
  assert.equal(bans.length, 1);
  assert.equal(bans[0].category, "admin_cheating");
  assert.equal(bans[0].permanent, true);
  assert.equal(bans[0].status, "active");
  assert.equal(bans[0].externalRef, "sb:2024-01-15:perm:admin_cheating");
  assert.equal(bans[0].bannedAt, "2024-01-15T13:00:00.000Z");
  assertNoForeignText(bans);
});

test("sourcebans plus reads an ended short ban and ignores a different id", () => {
  const bans = parseSourcebansHtml(read("sourcebans-plus.html"), ID2);
  assert.equal(bans.length, 1);
  assert.equal(bans[0].category, "minor");
  assert.equal(bans[0].status, "expired");
  assert.equal(bans[0].permanent, false);
  assert.match(bans[0].externalRef, /^sb:2023-06-01:[0-9.]+:minor$/);
  assert.equal(bans[0].externalRef.includes("expired"), false);
  assert.ok(Math.abs(bans[0].durationDays - (30 / 1440)) < 0.0001);
  assertNoForeignText(bans);
});

test("a search box echo is not a ban", () => {
  assert.deepEqual(parseSourcebansHtml(read("sourcebans-empty.html"), ID), []);
});

test("search urls use the three id formats and refuse excluded hosts", () => {
  const forms = formats(ID);
  const url = new URL(searchUrl("bans.houseofclimb.com", forms.steam2));
  assert.equal(url.searchParams.get("p"), "banlist");
  assert.equal(url.searchParams.get("searchText"), forms.steam2);
  assert.equal(url.searchParams.get("Submit"), "Search");
  assert.equal(url.searchParams.get("advSearch"), forms.steam2);
  assert.equal(url.searchParams.get("advType"), "steamid");
  assert.equal(searchUrl("bans.panda-community.com", forms.steam3).includes(encodeURIComponent(forms.steam3)), true);
  for (const host of ["lazypurple.com", "bans.edan.gg", "skial.com", "bans.gamrs.co", "csiservers.com", "vandam.example"]) {
    assert.throws(() => searchUrl(host, forms.id64));
  }
  assert.throws(() => searchUrl("bans.example.com", forms.id64));
});

test("steamhistory and community ban list refuse blocked paths without a request", () => {
  assert.equal(refusedSteamHistoryUrl(""), "endpoint_unknown");
  assert.equal(refusedSteamHistoryUrl("https://steamhistory.net/api/bans"), "robots_blocked_path");
  assert.equal(refusedSteamHistoryUrl("https://steamhistory.net/search/x"), "robots_blocked_path");
  assert.equal(refusedCommunityUrl("https://communitybanlist.com/search/76561198000000001"), "robots_blocked_path");
  assert.equal(parseSteamHistory({ unexpected: true }).recognized, false);
  const recognized = parseSteamHistory({
    todo: "steamhistory",
    bans: [{ steamid64: ID, ban_type: "evasion", permanent: true, ref: "1" }],
  });
  assert.equal(recognized.recognized, true);
  assert.equal(recognized.bans[0].category, "evasion");
});
