'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../server.js'), 'utf8');
const endpoint = source.slice(source.indexOf("app.get('/api/integrations/codcity/emotes/:linkId'"), source.indexOf("app.get('/api/integrations/codcity/loadout/:linkId'"));
function harness({ linked = true, steam = true } = {}) {
  let handler, key, synced = 0;
  const context = { app: { get(path, auth, fn) { handler = fn; key = auth; } }, requireCodcityKey() {}, setNoStore() {}, ensureAuthSchemaReady: async () => {}, codcityAccountForLink: async () => linked ? { accountId: 'actual-account' } : null,
    getLinkedSteamId: async id => { assert.equal(id, 'actual-account'); return steam ? '76561190000000000' : null; }, isValidSteamId: id => !!id,
    pool: { query: async (_q, params) => { assert.equal(params[0], 'actual-account'); return { rows: [] }; } }, rateLimit: () => true,
    refreshAllEmotes: async id => { assert.equal(id, 'actual-account'); synced++; }, loadChatEmoteRows: async () => [{ name: 'owned', count: 1 }], steamConnectionChatEmotes: () => [{ name: 'steamhappy', count: 1 }], mergeChatEmotes: (a, b) => [...a, ...b], logEndpointError() {}, Date,
  };
  vm.runInNewContext(endpoint, context);
  return { run: async () => { let body; await handler({ body: { steamId: 'forged' }, query: { steamId: 'forged' } }, { json(value) { body = value; }, status() { return this; } }); return body; }, get synced() { return synced; }, get protected() { return key === context.requireCodcityKey; } };
}
test('Cod.City Steam library resolves active link server-side and refreshes full owned library', async () => {
  const h = harness(); assert.equal(h.protected, true); const data = await h.run(); assert.equal(h.synced, 1); assert.equal(data.emotes.length, 2); assert.equal(data.steamLinked, true);
});
test('unlinked and Steam-less accounts cannot borrow another backpack', async () => {
  const unlinked = harness({ linked: false }); assert.equal(await unlinked.run(), undefined); assert.equal(unlinked.synced, 0);
  const noSteam = harness({ steam: false }); assert.equal((await noSteam.run()).emotes.length, 0); assert.equal(noSteam.synced, 0);
});
