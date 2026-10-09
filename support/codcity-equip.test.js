'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const items = require('./codcity-items');
const source = fs.readFileSync(require('node:path').join(__dirname, '../server.js'), 'utf8');
const endpoint = source.slice(source.indexOf("app.post('/api/me/codcity/equip'"), source.indexOf("app.post('/api/me/codcity/shop/buy'"));
async function equip(xp, body) {
  let handler, auth, status = 200, payload; const queries = [];
  const context = { app: { post(_path, guard, fn) { auth = guard; handler = fn; } }, requireUser() {}, setNoStore() {}, ensureAuthSchemaReady: async () => {}, codcityItems: items,
    cleanAuctionId: value => value, clearPublicProfileCache() {}, loadCodcityLocker: async () => ({}), logEndpointError() {},
    pool: { query: async (sql, values) => { queries.push(sql); assert.equal(values[0], 'verified-account'); return { rows: sql.startsWith('SELECT xp') ? [{ xp }] : [] }; } } };
  vm.runInNewContext(endpoint, context);
  assert.equal(auth, context.requireUser);
  await handler({ steamId: 'verified-account', body }, { status(code) { status = code; return this; }, json(value) { payload = value; return this; } });
  return { status, payload, queries };
}
test('equip rejects pre-level-four accounts before any mutation, regardless of client level', async () => {
  for (const xp of [0, 3749]) {
    const result = await equip(xp, { slot: 'character', level: 9999, xp: 999999 });
    assert.equal(result.status, 403); assert.equal(result.payload.required_level, 4); assert.equal(result.queries.length, 1);
  }
});
test('level four can clear an equipped slot without losing inventory', async () => {
  const result = await equip(3750, { slot: 'character' });
  assert.equal(result.status, 200); assert.equal(result.payload.success, true);
  assert.ok(result.queries.some(sql => sql.startsWith('DELETE FROM codcity_loadout')));
  assert.ok(result.queries.every(sql => !sql.includes('DELETE FROM user_inventory')));
});
