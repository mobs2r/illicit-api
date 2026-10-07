const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

test("Arcade FX: the shell's inline copy matches the served lab module", () => {
  const source = read("support", "arcade-lab", "fx.js");
  const html = read("index.html");
  const inline = html.match(/<script id="arcadeFxScript">\n([\s\S]*?)  <\/script>/);
  assert.ok(inline, "index.html must inline the shared FX layer");
  assert.equal(inline[1], source, "update both copies together");
  assert.match(read("server.js"), /const allowed=\[[^\]]*'fx\.js'/);
  assert.match(read("support", "arcade-lab", "app.js"), /^import "\.\/fx\.js";/);
});

function sandbox(reduced) {
  const created = [];
  const element = () => {
    const node = {
      style: {},
      classList: { add() {}, remove() {} },
      setAttribute() {},
      append() {},
      remove() {},
      animate: () => ({ finished: Promise.resolve() }),
      getContext: () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set: (t, k, v) => ((t[k] = v), true) }),
      getBoundingClientRect: () => ({ left: 10, top: 10, width: 20, height: 20 }),
      isConnected: true,
      nodeType: 1,
    };
    created.push(node);
    return node;
  };
  const window = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: reduced }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    performance: { now: () => 0 },
    setTimeout: (fn) => (fn(), 0),
    clearTimeout() {},
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    navigator: {},
    document: {
      body: element(),
      documentElement: element(),
      querySelector: () => null,
      getElementById: () => null,
      createElement: element,
    },
  };
  window.window = window;
  vm.runInNewContext(read("support", "arcade-lab", "fx.js"), window);
  return { FX: window.ArcadeFX, created };
}

test("Arcade FX: every effect runs, and reduced motion draws nothing", async () => {
  for (const reduced of [false, true]) {
    const { FX, created } = sandbox(reduced);
    for (const name of ["burst", "celebrate", "ring", "coins", "float", "pulse", "shake", "countUp", "haptic"])
      assert.equal(typeof FX[name], "function", name);
    const before = created.length;
    FX.burst({ x: 5, y: 5 }, { kind: "spark" });
    FX.celebrate();
    FX.ring({ x: 1, y: 1 });
    if (reduced) assert.equal(created.length, before, "no particle layer under reduced motion");
    else assert.ok(created.length > before, "a particle layer is created on demand");
    const landed = FX.coins({ x: 0, y: 0 }, { x: 50, y: 50 }, { count: 3 });
    assert.ok(landed instanceof Promise || typeof landed?.then === "function");
    if (reduced) await landed;
    const counter = { textContent: "" };
    FX.countUp(counter, 1, 2.5, { format: (v) => v.toFixed(1) });
    if (reduced) assert.equal(counter.textContent, "2.5");
  }
});

test("Chess labels ranks and files on the board edge instead of every edge square name", () => {
  const source = read("support", "arcade-lab", "chess.js");
  assert.match(source, /coord-rank/);
  assert.match(source, /coord-file/);
  assert.doesNotMatch(source, /"<small>" \+ square \+ "<\/small>"/);
  assert.match(source, /run\.currentTime = elapsed/, "slides resume across re-renders");
});

test("Arcade polish stays presentation-only and product-neutral", () => {
  const fx = read("support", "arcade-lab", "fx.js");
  assert.doesNotMatch(fx, /fetch\(|localStorage|WebSocket|postMessage/);
  assert.doesNotMatch(fx, /\b(?:nsfw|adult|18\+|chaster|lovense|wager|casino)\b/i);
  assert.doesNotMatch(fx, /\bOmerta\b/, "the Atlantis build rewrites that word in inline scripts");
});
