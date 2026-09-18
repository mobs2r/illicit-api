const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../server.js"), "utf8");

test("Pachinko boards always include losses, rerolls, and bounded positive slots", () => {
  const start = source.indexOf("function hashPachinkoSeed");
  const end = source.indexOf("function pachinkoBoardState", start);
  const board = vm.runInNewContext(
    `const PACHINKO_SLOT_COUNT=10;${source.slice(start, end)};pachinkoGeneratedBoard`,
    { Math, Set },
  );
  for (let seed = 1; seed <= 200; seed += 1) {
    const value = board(seed);
    const positive = value.values.filter((slot) => slot > 0).length;
    const negative = value.values.filter((slot) => slot < 0).length;
    assert.ok(positive <= 4, `seed ${seed} rolled ${positive} positive slots`);
    assert.ok(negative >= 3, `seed ${seed} rolled ${negative} negative slots`);
    assert.ok(value.reverseSlots.length >= 2 && value.reverseSlots.length <= 3);
    assert.ok(value.itemSlots.length >= 1 && value.itemSlots.length <= 2);
    assert.equal(value.reverseSlots.some((slot) => value.itemSlots.includes(slot)), false);
  }
});

test("Wallet balance ceiling is 32 billion while individual item limits remain explicit", () => {
  assert.match(source, /const COIN_MAX_BALANCE = 32000000000/);
  assert.match(source, /-COIN_MAX_BALANCE, COIN_MAX_BALANCE/);
  assert.match(source, /maximum: COIN_MAX_BALANCE/);
});
