// Test-only transactional in-memory adapter. Not a production database.
function roomDb() {
  const rows = new Map();
  let queue = Promise.resolve();
  const query = async (sql, p = []) => {
    if (sql.startsWith("SELECT username"))
      return {
        rows: [{ username: p[0], avatar: "https://example.com/avatar.png" }],
      };
    if (sql.includes("status='waiting'"))
      return {
        rows: [...rows.values()].filter(
          (r) => r.white_id === p[0] && r.status === "waiting",
        ),
      };
    if (sql.startsWith("SELECT * FROM chess_rooms"))
      return { rows: rows.has(p[0]) ? [structuredClone(rows.get(p[0]))] : [] };
    if (sql.startsWith("INSERT INTO chess_rooms")) {
      const row = {
        id: p[0],
        white_id: p[1],
        white_profile: JSON.parse(p[2]),
        black_id: null,
        black_profile: null,
        pgn: "",
        status: "waiting",
        result: "",
        white_ms: 600000,
        black_ms: 600000,
        created_at: new Date(),
        updated_at: new Date(),
      };
      rows.set(p[0], row);
      return { rows: [structuredClone(row)] };
    }
    if (sql.startsWith("UPDATE chess_rooms")) {
      const row = rows.get(p[0]);
      Object.assign(row, {
        black_id: p[1],
        black_profile: JSON.parse(p[2]),
        status: p[3],
        result: p[4],
        pgn: p[5],
        white_ms: p[6],
        black_ms: p[7],
        updated_at: p[8],
      });
      return { rows: [structuredClone(row)] };
    }
    return { rows: [] };
  };
  return {
    rows,
    query,
    async connect() {
      let unlock;
      return {
        async query(sql, p) {
          if (sql === "BEGIN") {
            const prior = queue;
            queue = new Promise((resolve) => (unlock = resolve));
            await prior;
            return { rows: [] };
          }
          if (sql === "COMMIT" || sql === "ROLLBACK") {
            unlock?.();
            return { rows: [] };
          }
          return query(sql, p);
        },
        release() {},
      };
    },
  };
}
module.exports = { roomDb };
