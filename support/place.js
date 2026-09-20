"use strict";
const SIZE = 96;
const PALETTE = [
  "#FFFFFF",
  "#D4D7D9",
  "#898D90",
  "#000000",
  "#BE0039",
  "#FF4500",
  "#FFA800",
  "#FFD635",
  "#00A368",
  "#7EED56",
  "#2450A4",
  "#3690EA",
  "#51E9F4",
  "#811E9F",
  "#B44AC0",
  "#FF99AA",
];
const fail = (status, message) => Object.assign(new Error(message), { status });
function validate(input = {}, size = SIZE) {
  const { x, y, receipt } = input,
    color = String(input.color || "").toUpperCase();
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= size ||
    y >= size
  )
    throw fail(400, "Choose a pixel inside the board.");
  if (!/^#[0-9A-F]{6}$/.test(color) && !(size !== SIZE && color === "TRANSPARENT"))
    throw fail(400, "Choose a valid palette color.");
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      receipt || "",
    )
  )
    throw fail(400, "A placement receipt is required.");
  return { x, y, color, receipt, itemId: String(input.item_id || "") };
}
async function placePixel(client, account, input, catalog, world = false, canvas = "main") {
  if (world && !["main", "adult"].includes(canvas))
    throw fail(400, "Choose a valid canvas.");
  const value = validate(input, world ? 3072000 : SIZE);
  if (value.color === "TRANSPARENT") value.color = "transparent";
  const pixels = world ? "place_world_pixels" : "place_pixels",
    receipts = world ? "place_world_receipts" : "place_receipts";
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    const player = (
      await client.query(
        "SELECT balance FROM players WHERE steam_id=$1 AND deleted_at IS NULL FOR UPDATE",
        [account],
      )
    ).rows[0];
    if (!player) throw fail(401, "Sign in again.");
    const prior = (
      await client.query(
        `SELECT x,y,color${world ? ",canvas" : ""} FROM ${receipts} WHERE steam_id=$1 AND receipt=$2`,
        [account, value.receipt],
      )
    ).rows[0];
    if (prior) {
      if (
        prior.x !== value.x ||
        prior.y !== value.y ||
        prior.color !== value.color ||
        (world && prior.canvas !== canvas)
      )
        throw fail(409, "This receipt belongs to a different placement.");
      await client.query("COMMIT");
      return { replayed: true, new_balance: Number(player.balance), price: 1 };
    }
    if (!world && !PALETTE.includes(value.color)) {
      const item = catalog.get(value.itemId);
      if (
        !item ||
        item.type !== "felt" ||
        String(item.felt || item.color).toUpperCase() !== value.color
      )
        throw fail(403, "This color requires an owned felt.");
      const owned = await client.query(
        "SELECT 1 FROM user_inventory WHERE steam_id=$1 AND item_id=$2 AND quantity>0 AND status='active' AND COALESCE(wear_float,0)<1 LIMIT 1 FOR SHARE",
        [account, value.itemId],
      );
      if (!owned.rows.length)
        throw fail(403, "This color requires an owned, usable felt.");
    }
    if (Number(player.balance) < 1)
      throw fail(409, "You need 1 coin to place a pixel.");
    // One account lock + one pixel lock. No network work happens in this transaction.
    if (world)
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        ["place-world:" + canvas + ":" + value.x + ":" + value.y],
      );
    else
      await client.query("SELECT pg_advisory_xact_lock(707001,$1)", [
        value.y * SIZE + value.x,
      ]);
    const pixel = (
      await client.query(`SELECT color FROM ${pixels} WHERE ${world ? "canvas=$3 AND " : ""}x=$1 AND y=$2`, [
        value.x,
        value.y,
        ...(world ? [canvas] : []),
      ])
    ).rows[0];
    if ((pixel?.color || (world ? "transparent" : "#FFFFFF")) === value.color)
      throw fail(409, "That pixel already has this color. No coins spent.");
    const balance = (
      await client.query(
        "UPDATE players SET balance=balance-1 WHERE steam_id=$1 RETURNING balance",
        [account],
      )
    ).rows[0].balance;
    if (world && value.color === "transparent")
      await client.query("DELETE FROM place_world_pixels WHERE canvas=$1 AND x=$2 AND y=$3", [canvas, value.x, value.y]);
    else if (world)
      await client.query(
        "INSERT INTO place_world_pixels(canvas,x,y,color,updated_at) VALUES($1,$2,$3,$4,now()) ON CONFLICT(canvas,x,y) DO UPDATE SET color=EXCLUDED.color,updated_at=now()",
        [canvas, value.x, value.y, value.color],
      );
    else
      await client.query(
        "INSERT INTO place_pixels(x,y,color,updated_at) VALUES($1,$2,$3,now()) ON CONFLICT(x,y) DO UPDATE SET color=EXCLUDED.color,updated_at=now()",
        [value.x, value.y, value.color],
      );
    if (world)
      await client.query(
        "INSERT INTO place_world_receipts(steam_id,receipt,canvas,x,y,color,previous_color) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          account,
          value.receipt,
          canvas,
          value.x,
          value.y,
          value.color,
          pixel?.color || null,
        ],
      );
    else
      await client.query(
        "INSERT INTO place_receipts(steam_id,receipt,x,y,color) VALUES($1,$2,$3,$4,$5)",
        [account, value.receipt, value.x, value.y, value.color],
      );
    await client.query(
      "INSERT INTO transactions(steam_id,amount,reason,reference_id,balance_after) VALUES($1,-1,'place_pixel',$2,$3)",
      [account, (world ? `place-world:${canvas}:` : "place:") + value.receipt, balance],
    );
    await client.query("COMMIT");
    return { replayed: false, new_balance: Number(balance), price: 1 };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
module.exports = { SIZE, PALETTE, validate, placePixel };
