const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  FeedArena,
  MAX_CELL_MASS,
  SPAWN_CLEARANCE,
  SPAWN_SHIELD_SECONDS,
  radius,
} = require("./feed-arena");
const { placeBatch } = require("./place-batch");
const { Chess } = require("chess.js");
test("canvas balls use Pool's screen-space size independently of canvas scale and DPR", () => {
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const start=html.indexOf('    function arcadeBallDiameter('),end=html.indexOf('    function preparePachinkoCanvas(',start);
  for(const [width,height,viewport,chrome] of [[1872,831,1920,126],[1392,651,1440,126],[1392,310,1440,126],[342,440,390,96]]) {
    const [diameter,radius]=new Function('window',html.slice(start,end)+';return [arcadeBallDiameter,arcadeCanvasBallRadius];')({innerWidth:viewport});
    const panel={getBoundingClientRect:()=>({width,height})};
    const expected=Math.max(8,Math.min(width-28,(height-chrome)*2-28)*.032);
    assert.equal(diameter(panel),expected);
    for(const logical of [420,520])for(const canvasWidth of [200,520,1200]) {
      const canvas={getBoundingClientRect:()=>({width:canvasWidth}),closest:()=>panel};
      assert.ok(Math.abs(radius(canvas,logical)*2*canvasWidth/logical-expected)<1e-8);
    }
  }
  assert.match(html,/drawPachinkoBall\(ctx, \{ \.\.\.ball, r: visualRadius \}/);
});
test("Feed: a larger cell can consume prey in all four corners without escaping the world", () => {
  for (const [x, y] of [
    [0, 0],
    [2400, 0],
    [0, 2400],
    [2400, 2400],
  ]) {
    const arena = new FeedArena(() => 0.5);
    arena.cells = [];
    arena.food = [];
    arena.viruses = [];
    arena.bot = () => {};
    arena.restock = () => {};
    const hunter = arena.connect("hunter"),
      prey = arena.connect("prey");
    const big = arena.cell(
      hunter.owner,
      x ? 2200 : 200,
      y ? 2200 : 200,
      1000,
      "clash",
    );
    arena.cells = [big, arena.cell(prey.owner, x, y, 20, "pearlBall")];
    for (let t = 0; t < 180 && arena.cells.length > 1; t++) {
      arena.input("hunter", { x: x - big.x, y: y - big.y });
      arena.step(0.05);
      assert.ok(
        arena.cells.every(
          (c) => c.x >= 0 && c.y >= 0 && c.x <= 2400 && c.y <= 2400,
        ),
      );
    }
    assert.equal(arena.cells.length, 1, `${x},${y} must not provide immunity`);
  }
});
test("Feed limits runaway cells and gives crowded arenas a safe, temporary spawn", () => {
  const arena = new FeedArena(() => 0.99);
  arena.cells = [];
  arena.food = [];
  arena.viruses = [];
  arena.bot = () => {};
  arena.restock = () => {};
  const giant = arena.connect("giant");
  const cell = arena.cell(giant.owner, 1200, 1200, MAX_CELL_MASS + 900, "clash");
  arena.cells = [cell];
  arena.step(0.05);
  assert.ok(cell.mass <= MAX_CELL_MASS);
  const spawn = arena.spawn();
  assert.ok(
    Math.hypot(spawn.x - cell.x, spawn.y - cell.y) >=
      radius(cell.mass) + SPAWN_CLEARANCE,
  );

  arena.time = 0;
  const newcomer = arena.connect("newcomer");
  arena.join("newcomer");
  const protectedCell = arena.cells.find((value) => value.owner === newcomer.owner);
  assert.ok(protectedCell);
  assert.equal(protectedCell.spawnShieldUntil, SPAWN_SHIELD_SECONDS);
  assert.equal(
    arena.snapshot(newcomer.owner).cells.find((value) => value.owner === newcomer.owner).spawnShielded,
    true,
  );
});
function ledger() {
  let balance = 100,
    receipts = new Map(),
    pixels = new Map(),
    before;
  return {
    get balance() {
      return balance;
    },
    async query(sql, a = []) {
      if (sql === "BEGIN")
        before = {
          balance,
          receipts: new Map(receipts),
          pixels: new Map(pixels),
        };
      if (sql === "ROLLBACK") ({ balance, receipts, pixels } = before);
      if (sql.startsWith("SELECT balance")) return { rows: [{ balance }] };
      if (sql.startsWith("SELECT x,y,color"))
        return { rows: receipts.has(a[1]) ? [receipts.get(a[1])] : [] };
      if (sql.startsWith("SELECT color"))
        return {
          rows: pixels.has(a[0] + ":" + a[1])
            ? [{ color: pixels.get(a[0] + ":" + a[1]) }]
            : [],
        };
      if (sql.startsWith("UPDATE players"))
        return { rows: [{ balance: --balance }] };
      if (sql.startsWith("INSERT INTO place_world_pixels"))
        pixels.set(a[0] + ":" + a[1], a[2]);
      if (sql.startsWith("INSERT INTO place_world_receipts"))
        receipts.set(a[1], { x: a[2], y: a[3], color: a[4] });
      return { rows: [] };
    },
  };
}
const pixel = (i) => ({
  x: i,
  y: 3,
  color: "#123456",
  receipt: `12345678-1234-4234-8234-${String(i).padStart(12, "0")}`,
});
test("Place batch charges once per changed pixel, and whole-response loss is safe to retry", async () => {
  const db = ledger(),
    input = { pixels: [pixel(1), pixel(2), pixel(3)] };
  const first = await placeBatch(db, "A", input, new Map());
  assert.equal(first.new_balance, 97);
  const retry = await placeBatch(db, "A", input, new Map());
  assert.equal(retry.new_balance, 97);
  assert.ok(retry.results.every((r) => r.replayed));
  assert.equal(db.balance, 97);
});
test("Place batch validates the entire batch before charges, stops at conflicts, and returns confirmations", async () => {
  const db = ledger();
  for (const pixels of [
    [],
    Array.from({ length: 65 }, (_, i) => pixel(i)),
    [pixel(1), pixel(1)],
    [pixel(1), { ...pixel(2), x: -1 }],
  ])
    await assert.rejects(placeBatch(db, "A", { pixels }, new Map()), {
      status: 400,
    });
  assert.equal(db.balance, 100);
  await placeBatch(db, "A", { pixels: [pixel(2)] }, new Map());
  const result = await placeBatch(
    db,
    "A",
    { pixels: [pixel(1), { ...pixel(2), color: "#FFFFFF" }, pixel(3)] },
    new Map(),
  );
  assert.equal(result.results.length, 2);
  assert.equal(result.results[0].ok, true);
  assert.equal(result.results[1].status, 409);
  assert.equal(db.balance, 98);
});
test("Chess: blocked double pawn advances and illegal castling are rejected by the standard engine", () => {
  const game = new Chess("4k3/8/8/8/8/4n3/4P3/4K3 w - - 0 1");
  assert.ok(
    !game.moves({ square: "e2", verbose: true }).some((m) => m.to === "e4"),
  );
  for (const fen of [
    "4kr2/8/8/8/8/8/8/4K2R w K - 0 1",
    "4k3/8/8/8/8/8/8/4KB1R w K - 0 1",
  ]) {
    game.load(fen);
    assert.ok(!game.moves().includes("O-O"));
  }
});
test("Roulette presentation settles into the authoritative pocket and is frame-rate independent", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = html.indexOf("    function rouletteSpinFrame(now)"),
    end = html.indexOf("    function drawRoulette()", start);
  const order = [
    0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5,
    24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
  ];
  for (const number of order) {
    const frame = new Function(
      "window",
      "rouletteSpinUntil",
      "rouletteSpinFrom",
      "rouletteAngle",
      "rouletteState",
      "ROULETTE_WHEEL_ORDER",
      html.slice(start, end) + ";return rouletteSpinFrame;",
    )(
      { matchMedia: () => ({ matches: false }) },
      5000,
      0.2,
      0,
      { result: { number } },
      order,
    );
    const settled = frame(5000);
    assert.equal(settled.ballRadius, 190);
    const slot = Math.floor(
      (((settled.ballAngle - settled.angle) % (2 * Math.PI)) / (2 * Math.PI)) *
        37,
    );
    assert.equal(order[slot], number);
    assert.deepEqual(frame(3000), frame(3000));
  }
});
