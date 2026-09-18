const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (name) =>
  fs.readFileSync(path.join(__dirname, "arcade-lab", name), "utf8");

test("Feed paints a live canvas while waiting and keeps its arena inside the viewport", () => {
  const source = read("feed.js");
  assert.match(source, /const world = state\?\.world \|\| 2400/);
  assert.match(source, /if \(!state\) \{/);
  assert.match(source, /canvas\.width = Math\.max\(1, Math\.round\(view\.w \* dpr\)\)/);
  assert.match(source, /ctx\.strokeRect\(0, 0, world, world\)/);
  const css = fs.readFileSync(path.join(__dirname, "arcade-lab", "style.css"), "utf8");
  assert.match(css, /body\[data-game="feed"\] #game[\s\S]*?min-width: 0/);
  assert.match(css, /body\[data-game="feed"\] \.arena[\s\S]*?min-width: 0/);
});

test("Place keeps pixel tiles above the basemap and redraws the grid during zoom", () => {
  const source = read("place.js");
  assert.match(source, /if \(coords\.z >= 15\)/);
  assert.match(source, /updateWhenZooming: true/);
  assert.match(source, /layer\.setZIndex\(500\)/);
  assert.match(source, /base\.setZIndex\(100\)/);
  assert.match(source, /pixels = Array\.isArray\(data\.pixels\) \? data\.pixels : \[\]/);
  assert.match(source, /Number\(v\.x\) === p\.x/);
  assert.match(source, /Number\(v\.x\) !== p\.x/);
});
