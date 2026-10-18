"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { parseRobots, isAllowed } = require("../src/http/robots");

const text = fs.readFileSync(path.join(__dirname, "..", "fixtures", "robots-steamhistory.txt"), "utf8");
const groups = parseRobots(text);

test("steamhistory robots blocks /api/ and /search/ for a generic agent", () => {
  assert.equal(isAllowed(groups, "/api/v1/bans", "something else"), false);
  assert.equal(isAllowed(groups, "/search/player", "*"), false);
  assert.equal(isAllowed(groups, "/about", "Mozilla"), true);
});

test("a longer allow beats a shorter disallow", () => {
  const parsed = parseRobots("User-agent: *\nDisallow: /api/\nAllow: /api/public\n");
  assert.equal(isAllowed(parsed, "/api/public/bans", "*"), true);
  assert.equal(isAllowed(parsed, "/api/private", "*"), false);
});

test("the checker agent uses its own group", () => {
  assert.equal(isAllowed(groups, "/public/info", "IllicitTrustChecker/0.1 (+trust-desk@example.com)"), true);
  assert.equal(isAllowed(groups, "/api/v1", "IllicitTrustChecker/0.1 (+trust-desk@example.com)"), false);
});

test("disallow all blocks the whole host", () => {
  const parsed = parseRobots("User-agent: *\nDisallow: /\n");
  assert.equal(isAllowed(parsed, "/index.php", "*"), false);
});
