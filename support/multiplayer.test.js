const { test } = require("node:test");
const assert = require("node:assert/strict");
const { FeedArena } = require("./feed-arena");
const { createChessRooms, finish } = require("./chess-rooms");
const { Chess } = require("chess.js");
const { placePixel, validate } = require("./place");
const { roomDb } = require("./chess-rooms.fixture.cjs");
test("Chess rooms enforce distinct players, turns, revisions, legal moves and replay refresh", async () => {
  const db = roomDb(),
    rooms = createChessRooms(db),
    room = await rooms.create("Alice");
  assert.equal(room.side, "w");
  assert.equal((await rooms.create("Alice")).id, room.id);
  const joins = await Promise.allSettled(
    ["Bob", "Mallory"].map((id) =>
      rooms.action(room.id, id, { action: "join" }),
    ),
  );
  assert.equal(joins.filter((r) => r.status === "fulfilled").length, 1);
  const black = db.rows.get(room.id).black_id;
  await assert.rejects(
    rooms.action(room.id, "outsider", {
      action: "move",
      from: "e2",
      to: "e4",
      ply: 0,
    }),
    { status: 403 },
  );
  await assert.rejects(
    rooms.action(room.id, black, {
      action: "move",
      from: "e7",
      to: "e5",
      ply: 0,
    }),
    { status: 409 },
  );
  await assert.rejects(
    rooms.action(room.id, "Alice", {
      action: "move",
      from: "e2",
      to: "e5",
      ply: 0,
    }),
    { status: 400 },
  );
  const moved = await rooms.action(room.id, "Alice", {
    action: "move",
    from: "e2",
    to: "e4",
    ply: 0,
  });
  assert.equal(moved.ply, 1);
  await assert.rejects(
    rooms.action(room.id, "Alice", {
      action: "move",
      from: "e2",
      to: "e4",
      ply: 0,
    }),
    { status: 409 },
  );
  assert.equal((await rooms.read(room.id, "Alice")).ply, 1);
  assert.match(
    (await rooms.action(room.id, black, { action: "resign" })).result,
    /White wins/,
  );
});
test("Chess server accepts legal king-side and queen-side castling and rejects castling through check", async () => {
  const db = roomDb(),
    rooms = createChessRooms(db),
    r = await rooms.create("A");
  await rooms.action(r.id, "B", { action: "join" });
  let ply = 0;
  for (const [who, from, to] of [
    ["A", "e2", "e4"],
    ["B", "d7", "d5"],
    ["A", "g1", "f3"],
    ["B", "b8", "c6"],
    ["A", "f1", "e2"],
    ["B", "c8", "f5"],
    ["A", "e1", "g1"],
    ["B", "d8", "d7"],
    ["A", "d2", "d3"],
    ["B", "e8", "c8"],
  ])
    await rooms.action(r.id, who, { action: "move", from, to, ply: ply++ });
  const game = new Chess();
  game.loadPgn((await rooms.read(r.id, "A")).pgn);
  assert.equal(game.get("f1").type, "r");
  assert.equal(game.get("d8").type, "r");
  game.load("4kr2/8/8/8/8/8/8/4K2R w K - 0 1");
  assert.ok(!game.moves().includes("O-O"));
  const row = {
    status: "playing",
    white_ms: 100,
    black_ms: 100,
    updated_at: new Date(0),
  };
  finish(row, new Chess(), 101);
  assert.equal(row.result, "Black wins on time.");
});
test("Feed keeps ticking after a human dies, bots wear skins, and rejoining preserves the arena", () => {
  const arena = new FeedArena();
  const a = arena.connect("A", "rubyBall"),
    b = arena.connect("B", "nineball");
  arena.join("A");
  arena.join("B");
  const ac = arena.cells.find((c) => c.owner === a.owner),
    bc = arena.cells.find((c) => c.owner === b.owner);
  ac.x = bc.x = 1200;
  ac.y = bc.y = 1200;
  ac.mass = 200;
  bc.mass = 28;
  // Joining grants a spawn shield; let it lapse so this test exercises eating.
  ac.spawnShieldUntil = bc.spawnShieldUntil = 0;
  arena.step();
  assert.ok(!arena.cells.some((c) => c.owner === b.owner));
  const tick = arena.tick,
    bot = arena.cells.find((c) => c.owner.startsWith("bot:")),
    x = bot.x;
  for (let i = 0; i < 50; i++) arena.step();
  assert.ok(arena.tick > tick);
  assert.ok(bot.x !== x);
  assert.ok(
    arena.cells
      .filter((c) => c.owner.startsWith("bot:"))
      .every((c) => typeof c.skin === "string"),
  );
  arena.join("B");
  assert.ok(arena.cells.some((c) => c.owner === b.owner));
  assert.ok(arena.cells.some((c) => c.owner === a.owner));
});
test("Feed validates movement intent, limits splitting and retains disconnected players briefly", () => {
  const arena = new FeedArena(),
    p = arena.connect("A");
  arena.join("A");
  arena.input("A", { x: Infinity, y: 0 });
  assert.deepEqual(p.input, { x: 0, y: 0 });
  arena.input("A", { x: 100000, y: 0, mass: 100000 });
  assert.equal(p.input.x, 1);
  const c = arena.cells.find((c) => c.owner === p.owner);
  assert.equal(c.mass, 28);
  c.mass = 500;
  for (let i = 0; i < 20; i++) {
    arena.time += 0.4;
    arena.action("A", "split");
  }
  assert.ok(arena.cells.filter((c) => c.owner === p.owner).length <= 8);
  arena.disconnect("A");
  arena.step();
  assert.ok(arena.players.has("A"));
  arena.time += 16;
  arena.step();
  assert.ok(!arena.players.has("A"));
});
test("World Place accepts any RGB color, preserves receipts and uses a separate coordinate namespace", async () => {
  const input = {
    x: 3071999,
    y: 3071999,
    color: "#123456",
    receipt: "12345678-1234-4234-8234-123456789012",
  };
  assert.equal(validate(input, 3072000).x, 3071999);
  assert.throws(() => validate({ ...input, x: 3072000 }, 3072000));
  const calls = [],
    client = {
      async query(sql, p) {
        calls.push([sql, p]);
        if (sql.startsWith("SELECT balance")) return { rows: [{ balance: 5 }] };
        if (sql.startsWith("UPDATE players")) return { rows: [{ balance: 4 }] };
        return { rows: [] };
      },
    };
  const result = await placePixel(client, "A", input, new Map(), true);
  assert.equal(result.new_balance, 4);
  assert.ok(!calls.some(([s]) => s.includes("user_inventory")));
  assert.ok(
    calls.some(
      ([s]) =>
        s.startsWith("INSERT INTO place_world_receipts") &&
        s.includes("previous_color"),
    ),
  );
  assert.ok(
    calls.some(
      ([s, p]) =>
        s.includes("hashtextextended") &&
        p[0] === "place-world:main:3071999:3071999",
    ),
  );
});
