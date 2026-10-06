'use strict';

// Staff-only Place cleanup for the shared world canvas. Removing art is a
// moderation action: nobody is refunded or charged, receipts stay as history,
// and every clear is written to place_moderation_audit.
const fail = (status, message) => Object.assign(new Error(message), { statusCode: status });
const WORLD = 3072000;
const MAX_SIDE = 128;
const MAX_PLAYER_PIXELS = 5000;
const text = (value, max) => String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const coord = value => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n < WORLD ? n : null;
};

function region(input = {}) {
  const [x0, y0, x1, y1] = ['x0', 'y0', 'x1', 'y1'].map(key => coord(input[key]));
  if ([x0, y0, x1, y1].some(n => n === null)) throw fail(400, 'Enter whole-number coordinates on the canvas.');
  const box = { x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) };
  if (box.x1 - box.x0 >= MAX_SIDE || box.y1 - box.y0 >= MAX_SIDE) throw fail(400, `Clear at most ${MAX_SIDE}×${MAX_SIDE} pixels at a time.`);
  return box;
}

function createPlaceModeration(pool, moderation, { isValidPlayerId = id => /^[A-Za-z0-9:_.@#-]{1,200}$/.test(id) } = {}) {
  async function staff(accountId) {
    const role = await moderation.role(accountId);
    if (!role.canModerate) throw fail(403, 'Site moderator permission required.');
    return role;
  }

  async function transaction(work) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '8s'");
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally { db.release(); }
  }

  // Who painted the pixel currently visible at x,y. Staff see this even when
  // the artist's public profile is private.
  async function inspect(input) {
    const x = coord(input.x), y = coord(input.y);
    if (x === null || y === null) throw fail(400, 'Invalid pixel.');
    const result = await pool.query(`SELECT px.color, px.updated_at, r.steam_id, p.username, r.created_at AS placed_at
      FROM place_world_pixels px
      LEFT JOIN LATERAL (SELECT steam_id, created_at FROM place_world_receipts
        WHERE x = px.x AND y = px.y AND color = px.color ORDER BY created_at DESC LIMIT 1) r ON true
      LEFT JOIN players p ON p.steam_id = r.steam_id
      WHERE px.x = $1 AND px.y = $2`, [x, y]);
    return { x, y, pixel: result.rows[0] || null };
  }

  async function preview(input) {
    const box = region(input);
    const result = await pool.query(`SELECT count(*)::int AS pixels, count(DISTINCT r.steam_id)::int AS artists
      FROM place_world_pixels px
      LEFT JOIN LATERAL (SELECT steam_id FROM place_world_receipts
        WHERE x = px.x AND y = px.y AND color = px.color ORDER BY created_at DESC LIMIT 1) r ON true
      WHERE px.region_x BETWEEN $1::int / 1500 AND $3::int / 1500 AND px.region_y BETWEEN $2::int / 1500 AND $4::int / 1500
        AND px.x BETWEEN $1 AND $3 AND px.y BETWEEN $2 AND $4`, [box.x0, box.y0, box.x1, box.y1]);
    return { ...box, ...result.rows[0] };
  }

  async function clearRegion(actorId, input, reason) {
    const box = region(input);
    return transaction(async db => {
      const removed = await db.query(`DELETE FROM place_world_pixels
        WHERE region_x BETWEEN $1::int / 1500 AND $3::int / 1500 AND region_y BETWEEN $2::int / 1500 AND $4::int / 1500
          AND x BETWEEN $1 AND $3 AND y BETWEEN $2 AND $4 RETURNING x`, [box.x0, box.y0, box.x1, box.y1]);
      await db.query(`INSERT INTO place_moderation_audit (actor_account_id, action, x0, y0, x1, y1, pixels, reason)
        VALUES ($1, 'clear_region', $2, $3, $4, $5, $6, $7)`, [actorId, box.x0, box.y0, box.x1, box.y1, removed.rowCount, reason]);
      return { ...box, cleared: removed.rowCount };
    });
  }

  // Erase only pixels that still show this player's own most recent paint, so
  // other artists' work painted over theirs is left alone.
  async function clearPlayer(actorId, targetId, hours, reason) {
    if (!isValidPlayerId(String(targetId || ''))) throw fail(400, 'Invalid user.');
    if (!Number.isFinite(hours) || hours < 1 || hours > 720) throw fail(400, 'Choose between 1 hour and 30 days.');
    return transaction(async db => {
      // Same peer rule as chat: moderators cannot act on staff, nor on themselves.
      await moderation.authorize(actorId, targetId, 'general', 'canModerate', db);
      const removed = await db.query(`WITH mine AS (
          SELECT DISTINCT x, y FROM place_world_receipts
          WHERE steam_id = $1 AND color <> 'transparent' AND created_at > NOW() - $2::numeric * INTERVAL '1 hour'
          LIMIT ${MAX_PLAYER_PIXELS}
        ), visible AS (
          SELECT px.x, px.y FROM mine
          JOIN place_world_pixels px ON px.x = mine.x AND px.y = mine.y
          JOIN LATERAL (SELECT steam_id FROM place_world_receipts
            WHERE x = px.x AND y = px.y AND color = px.color ORDER BY created_at DESC LIMIT 1) r ON r.steam_id = $1
        )
        DELETE FROM place_world_pixels px USING visible
        WHERE px.x = visible.x AND px.y = visible.y RETURNING px.x`, [targetId, hours]);
      await db.query(`INSERT INTO place_moderation_audit (actor_account_id, target_account_id, action, pixels, reason)
        VALUES ($1, $2, 'clear_player', $3, $4)`, [actorId, targetId, removed.rowCount, reason]);
      return { cleared: removed.rowCount };
    });
  }

  async function audit() {
    return (await pool.query(`SELECT a.id, a.action, a.x0, a.y0, a.x1, a.y1, a.pixels, a.reason, a.created_at,
        ap.username AS actor_name, a.target_account_id, tp.username AS target_name
      FROM place_moderation_audit a
      LEFT JOIN players ap ON ap.steam_id = a.actor_account_id
      LEFT JOIN players tp ON tp.steam_id = a.target_account_id
      ORDER BY a.id DESC LIMIT 50`)).rows;
  }

  return { staff, inspect, preview, clearRegion, clearPlayer, audit };
}

function registerPlaceModerationRoutes(app, { pool, requireUser, moderation, rateLimit, isValidPlayerId, cleared = () => {} }) {
  const place = createPlaceModeration(pool, moderation, { isValidPlayerId });
  const handle = work => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await place.staff(req.steamId);
      res.json(await work(req));
    } catch (error) {
      res.status(error.statusCode || 503).json({ error: error.statusCode ? error.message : 'Place moderation is temporarily unavailable.' });
    }
  };
  const write = work => handle(async req => {
    if (!rateLimit(`place:moderation:${req.steamId}`, 60000, 20)) throw fail(429, 'Place moderation is cooling down.');
    const result = await work(req);
    cleared();
    return result;
  });
  const reasonOf = req => text(req.body?.reason, 160) || 'Place moderation';

  app.get('/api/admin/place/pixel', requireUser, handle(req => place.inspect(req.query)));
  app.get('/api/admin/place/region', requireUser, handle(req => place.preview(req.query)));
  app.post('/api/admin/place/region/clear', requireUser, write(req => place.clearRegion(req.steamId, req.body || {}, reasonOf(req))));
  app.post('/api/admin/place/users/:id/clear', requireUser, write(req =>
    place.clearPlayer(req.steamId, String(req.params.id), Number(req.body?.hours || 24), reasonOf(req))));
  app.get('/api/admin/place/audit', requireUser, handle(async () => ({ entries: await place.audit() })));
}

module.exports = { MAX_SIDE, region, createPlaceModeration, registerPlaceModerationRoutes };
