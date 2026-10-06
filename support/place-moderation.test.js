'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { region, createPlaceModeration, registerPlaceModerationRoutes } = require('./place-moderation');

const roles = {
  admin: { admin: true, staff: true, canModerate: true, canBan: true },
  mod: { admin: false, staff: true, canModerate: true, canBan: false },
  player: { admin: false, staff: false, canModerate: false, canBan: false }
};

function fakeDb(rows = [], rowCount = rows.length) {
  const queries = [];
  const client = { query: async (sql, args) => { queries.push({ sql: String(sql).replace(/\s+/g, ' '), args }); return { rows, rowCount }; }, release() {} };
  return { queries, pool: { connect: async () => client, query: client.query } };
}

test('every Place moderation route rejects players who are not site moderators', async () => {
  const routes = {};
  const app = { get: (r, ...h) => { routes[`GET ${r}`] = h.at(-1); }, post: (r, ...h) => { routes[`POST ${r}`] = h.at(-1); } };
  const { pool } = fakeDb();
  registerPlaceModerationRoutes(app, { pool, requireUser: () => {}, moderation: { role: async id => roles[id] || roles.player }, rateLimit: () => true });
  assert.equal(Object.keys(routes).length, 5);
  for (const key of Object.keys(routes)) {
    const res = { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await routes[key]({ steamId: 'player', query: {}, body: {}, params: { id: 'mod' } }, res);
    assert.equal(res.statusCode, 403, key);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  }
});

test('region clears are bounded and normalized', () => {
  assert.deepEqual(region({ x0: 10, y0: 20, x1: 5, y1: 15 }), { x0: 5, y0: 15, x1: 10, y1: 20 });
  assert.throws(() => region({ x0: 0, y0: 0, x1: 128, y1: 0 }), error => error.statusCode === 400);
  assert.throws(() => region({ x0: -1, y0: 0, x1: 1, y1: 1 }), error => error.statusCode === 400);
  assert.throws(() => region({ x0: 1.5, y0: 0, x1: 2, y1: 1 }), error => error.statusCode === 400);
  assert.throws(() => region({ x0: 0, y0: 0, x1: 3072000, y1: 1 }), error => error.statusCode === 400);
});

test('clearing an area deletes live pixels only, never charges or refunds, and is audited', async () => {
  const { pool, queries } = fakeDb([{ x: 1 }, { x: 2 }]);
  const place = createPlaceModeration(pool, { role: async () => roles.mod });
  const result = await place.clearRegion('mod', { x0: 0, y0: 0, x1: 9, y1: 9 }, 'spam');
  assert.equal(result.cleared, 2);
  const sql = queries.map(q => q.sql).join('\n');
  assert.match(sql, /DELETE FROM place_world_pixels/);
  assert.match(sql, /INSERT INTO place_moderation_audit[^\n]*'clear_region'/);
  assert.doesNotMatch(sql, /balance|transactions|place_world_receipts\s+WHERE[^\n]*DELETE|DELETE FROM place_world_receipts/i);
  assert.equal(queries.at(-1).sql, 'COMMIT');
});

test('clearing a player goes through shared authorization so staff cannot be targeted', async () => {
  const authorized = [];
  const { pool, queries } = fakeDb([], 3);
  const place = createPlaceModeration(pool, { role: async () => roles.mod, authorize: async (...args) => { authorized.push(args); } });
  await assert.rejects(place.clearPlayer('mod', 'local:ab', 0, 'x'), error => error.statusCode === 400);
  await assert.rejects(place.clearPlayer('mod', 'local:ab', 721, 'x'), error => error.statusCode === 400);
  const result = await place.clearPlayer('mod', 'local:ab', 24, 'griefing');
  assert.equal(result.cleared, 3);
  assert.deepEqual(authorized[0].slice(0, 4), ['mod', 'local:ab', 'general', 'canModerate']);
  assert.ok(queries.some(q => /r\.steam_id = \$1/.test(q.sql) && /DELETE FROM place_world_pixels/.test(q.sql)), 'only pixels still showing their paint');
  const refused = createPlaceModeration(fakeDb().pool, { role: async () => roles.mod, authorize: async () => { throw Object.assign(new Error('no'), { statusCode: 403 }); } });
  await assert.rejects(refused.clearPlayer('mod', 'admin', 24, 'x'), error => error.statusCode === 403);
});
