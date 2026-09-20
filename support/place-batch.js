"use strict";
const { validate, placePixel } = require("./place");
// Each pixel keeps its existing, durable receipt. A batch is intentionally
// resumable, not atomic: confirmed pixels stay painted when a later one fails.
async function placeBatch(client, account, input, catalog, canvas = "main") {
  if (!["main", "adult"].includes(canvas))
    throw Object.assign(new Error("Choose a valid canvas."), { status: 400 });
  if (
    !Array.isArray(input?.pixels) ||
    !input.pixels.length ||
    input.pixels.length > 64
  )
    throw Object.assign(new Error("Choose between 1 and 64 pixels."), {
      status: 400,
    });
  const values = input.pixels.map((p) => validate(p, 3072000));
  if (
    new Set(values.map((p) => p.receipt)).size !== values.length ||
    new Set(values.map((p) => `${p.x}:${p.y}`)).size !== values.length
  )
    throw Object.assign(
      new Error("Duplicate pixels or receipts in this batch."),
      { status: 400 },
    );
  const results = [];
  let new_balance;
  for (const value of values) {
    try {
      const result = await placePixel(client, account, value, catalog, true, canvas);
      new_balance = result.new_balance;
      results.push({
        receipt: value.receipt,
        ok: true,
        replayed: result.replayed,
      });
    } catch (error) {
      // Do not leak database details. An unknown outcome retains its receipt.
      results.push({
        receipt: value.receipt,
        ok: false,
        status: error.status || 503,
        error: error.status
          ? error.message
          : "Placement not confirmed. Retry safely.",
      });
      break;
    }
  }
  return { results, new_balance };
}
module.exports = { placeBatch };
