"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { formats, parseSteamId } = require("../src/ids/steam");
const { rotate, chunk } = require("../src/util/rotate");

test("steam2, steam3, and id64 round trip", () => {
  const id = "76561198000000001";
  const forms = formats(id);
  assert.equal(forms.steam2, "STEAM_0:1:19867136");
  assert.equal(forms.steam3, "[U:1:39734273]");
  assert.equal(parseSteamId(forms.steam2), id);
  assert.equal(parseSteamId(forms.steam3), id);
  assert.equal(parseSteamId("STEAM_1:1:19867136"), id);
});

test("batches stop at 100 and the cursor walks the list", () => {
  const ids = Array.from({ length: 250 }, (_, i) => i);
  assert.equal(chunk(ids, 100).map((group) => group.length).join(","), "100,100,50");
  const first = rotate(ids, 0, 20);
  assert.equal(first.items[0], 0);
  assert.equal(first.items.length, 20);
  assert.equal(first.next, 20);
  const second = rotate(ids, first.next, 20);
  assert.equal(second.items[0], 20);
  const wrap = rotate([1, 2, 3], 2, 2);
  assert.deepEqual(wrap.items, [3, 1]);
});
