'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../server.js'), 'utf8');
const endpoint = source.slice(source.indexOf("app.get('/api/integrations/codcity/emotes/:linkId'"), source.indexOf("app.get('/api/integrations/codcity/loadout/:linkId'"));
function harness({ linked = true, steam = true, owned = 1, syncedAt = null } = {}) {
  let handler, key, synced = 0, syncArgs = null, queried = 0;
  const library = [{ name: 'steamhappy', count: 1, provider: 'steam' }, { name: 'owned', count: 1, provider: 'steam' }, { name: 'kappa', count: 1, provider: 'twitch' }];
  const context = { app: { get(path, auth, fn) { handler = fn; key = auth; } }, requireCodcityKey() {}, setNoStore() {}, ensureAuthSchemaReady: async () => {}, codcityAccountForLink: async () => linked ? { accountId: 'actual-account' } : null,
    loadAvailableChatEmotes: async id => { assert.equal(id, 'actual-account'); return steam ? { emotes: library, steamLinked: true, steamInventoryId: '76561190000000000', steamOwnedCount: owned } : { emotes: [], steamLinked: false, steamInventoryId: null, steamOwnedCount: 0 }; },
    pool: { query: async (_q, params) => { queried++; assert.equal(params[0], 'actual-account'); return { rows: [{ b1_last_synced: syncedAt }] }; } }, rateLimit: () => true,
    // Never settles: a Steam inventory crawl that outlives Cod.City's timeout.
    refreshAllEmotes: (id, inventory) => { synced++; syncArgs = [id, inventory]; return new Promise(() => {}); }, logEndpointError() {}, console: { error() {} }, Date };
  vm.runInNewContext(endpoint, context);
  return { run: async () => { let body; await handler({ body: { steamId: 'forged' }, query: { steamId: 'forged' }, params: { linkId: 'forged' } }, { json(value) { body = value; }, status() { return this; } }); return body; }, get synced() { return synced; }, get syncArgs() { return syncArgs; }, get queried() { return queried; }, get protected() { return key === context.requireCodcityKey; } };
}
test('Cod.City gets the library Omerta chat shows and never waits for a Steam refresh', async () => {
  const h = harness(); assert.equal(h.protected, true);
  const data = await h.run();
  assert.deepEqual(data.emotes.map(e => e.name), ['steamhappy', 'owned', 'kappa']); assert.equal(data.steamLinked, true);
  assert.equal(h.synced, 1, 'a never-synced backpack starts a refresh'); assert.deepEqual(h.syncArgs, ['actual-account', '76561190000000000']);
});
test('a recently synced backpack is served as is; an empty one refreshes anyway', async () => {
  const fresh = harness({ syncedAt: new Date() }); await fresh.run(); assert.equal(fresh.synced, 0);
  const empty = harness({ syncedAt: new Date(), owned: 0 }); await empty.run(); assert.equal(empty.synced, 1);
});
test('unlinked and Steam-less accounts cannot borrow another backpack', async () => {
  const unlinked = harness({ linked: false }); assert.equal(await unlinked.run(), undefined); assert.equal(unlinked.synced, 0);
  const noSteam = harness({ steam: false }); assert.equal((await noSteam.run()).emotes.length, 0); assert.equal(noSteam.synced, 0); assert.equal(noSteam.queried, 0);
});
