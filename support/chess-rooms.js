"use strict";
const { Chess } = require("chess.js");
const crypto = require("node:crypto");
const fail = (status, message) => Object.assign(new Error(message), { status });
const validRoom = (id) => /^[a-f0-9]{18}$/.test(id || "");
function engine(row) {
  const game = new Chess();
  if (row.pgn) game.loadPgn(row.pgn);
  return game;
}
function finish(row, game, now = Date.now()) {
  if (row.status !== "playing") return;
  const side = game.turn() === "w" ? "white" : "black";
  const elapsed = Math.max(0, now - new Date(row.updated_at).getTime());
  if (row[side + "_ms"] <= elapsed) {
    row.status = "finished";
    row.result = (side === "white" ? "Black" : "White") + " wins on time.";
  } else if (game.isCheckmate()) {
    row.status = "finished";
    row.result =
      (game.turn() === "w" ? "Black" : "White") + " wins by checkmate.";
  } else if (game.isDraw()) {
    row.status = "finished";
    row.result = "Draw.";
  }
}
function view(row, account, now = Date.now()) {
  const game = engine(row);
  finish(row, game, now);
  const white = Number(row.white_ms),
    black = Number(row.black_ms),
    elapsed =
      row.status === "playing"
        ? Math.max(0, now - new Date(row.updated_at).getTime())
        : 0;
  return {
    id: row.id,
    pgn: row.pgn,
    fen: game.fen(),
    ply: game.history().length,
    status: row.status,
    result: row.result || "",
    side:
      row.white_id === account ? "w" : row.black_id === account ? "b" : null,
    white: row.white_profile,
    black: row.black_profile,
    whiteMs: Math.max(0, white - (game.turn() === "w" ? elapsed : 0)),
    blackMs: Math.max(0, black - (game.turn() === "b" ? elapsed : 0)),
  };
}
async function transact(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout='5s'");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
async function profile(db, id) {
  const row = (
    await db.query(
      "SELECT username,avatar FROM players WHERE steam_id=$1 AND deleted_at IS NULL",
      [id],
    )
  ).rows[0];
  if (!row) throw fail(401, "Sign in again.");
  return {
    name: String(row.username || "Player").slice(0, 80),
    avatar: row.avatar || "",
  };
}
function createChessRooms(pool) {
  return {
    async create(account) {
      return transact(pool, async (db) => {
        // An account cannot create an unbounded collection of abandoned rooms.
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          "chess-owner:" + account,
        ]);
        const existing = (
          await db.query(
            "SELECT * FROM chess_rooms WHERE white_id=$1 AND status='waiting' AND created_at>now()-interval '1 day' ORDER BY created_at DESC LIMIT 1",
            [account],
          )
        ).rows[0];
        if (existing) return view(existing, account);
        const id = crypto.randomBytes(9).toString("hex"),
          p = await profile(db, account);
        const row = (
          await db.query(
            "INSERT INTO chess_rooms(id,white_id,white_profile) VALUES($1,$2,$3) RETURNING *",
            [id, account, JSON.stringify(p)],
          )
        ).rows[0];
        return view(row, account);
      });
    },
    async read(id, account) {
      if (!validRoom(id)) throw fail(400, "Enter a valid room code.");
      const row = (
        await pool.query("SELECT * FROM chess_rooms WHERE id=$1", [id])
      ).rows[0];
      if (!row) throw fail(404, "Room not found.");
      return view(row, account);
    },
    async action(id, account, input) {
      if (!validRoom(id)) throw fail(400, "Enter a valid room code.");
      return transact(pool, async (db) => {
        const row = (
          await db.query("SELECT * FROM chess_rooms WHERE id=$1 FOR UPDATE", [
            id,
          ])
        ).rows[0];
        if (!row) throw fail(404, "Room not found.");
        const game = engine(row),
          now = Date.now();
        finish(row, game, now);
        if (input.action === "join") {
          if (row.white_id === account || row.black_id === account)
            return view(row, account);
          if (row.status !== "waiting" || row.black_id)
            throw fail(409, "This room already has two players.");
          if (now - new Date(row.created_at).getTime() > 86400000)
            throw fail(409, "This invitation has expired.");
          row.black_id = account;
          row.black_profile = await profile(db, account);
          row.status = "playing";
          row.updated_at = new Date(now);
        } else {
          const side =
            row.white_id === account
              ? "w"
              : row.black_id === account
                ? "b"
                : null;
          if (!side)
            throw fail(403, "Only the two players may change this game.");
          if (row.status === "finished") return view(row, account);
          if (input.action === "resign") {
            row.result =
              row.status === "waiting"
                ? "Room cancelled."
                : (side === "w" ? "Black" : "White") + " wins by resignation.";
            row.status = "finished";
          } else if (input.action === "move") {
            if (row.status !== "playing")
              throw fail(409, "Wait for your opponent to join.");
            if (side !== game.turn()) throw fail(409, "It is not your turn.");
            if (input.ply !== game.history().length)
              throw fail(409, "Board changed. Your view has been refreshed.");
            if (
              !/^[a-h][1-8]$/.test(input.from || "") ||
              !/^[a-h][1-8]$/.test(input.to || "") ||
              !["q", "r", "b", "n", undefined].includes(input.promotion)
            )
              throw fail(400, "Invalid move.");
            try {
              game.move({
                from: input.from,
                to: input.to,
                promotion: input.promotion,
              });
            } catch {
              throw fail(400, "That move is not legal.");
            }
            row[side === "w" ? "white_ms" : "black_ms"] -= Math.max(
              0,
              now - new Date(row.updated_at).getTime(),
            );
            row.updated_at = new Date(now);
            row.pgn = game.pgn();
            finish(row, game, now);
          } else throw fail(400, "Unknown chess action.");
        }
        const saved = (
          await db.query(
            "UPDATE chess_rooms SET black_id=$2,black_profile=$3,status=$4,result=$5,pgn=$6,white_ms=$7,black_ms=$8,updated_at=$9 WHERE id=$1 RETURNING *",
            [
              id,
              row.black_id,
              JSON.stringify(row.black_profile),
              row.status,
              row.result || "",
              row.pgn,
              row.white_ms,
              row.black_ms,
              row.updated_at,
            ],
          )
        ).rows[0];
        return view(saved, account);
      });
    },
  };
}
module.exports = { createChessRooms, engine, view, finish, validRoom };
