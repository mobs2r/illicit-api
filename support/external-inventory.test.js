'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { steamInspectUrl, steamInventoryApps, fetchSteamInventoryApps, steamInventoryPage } = require('./external-inventory');
const owner = { steamId: '76561198000000000', appId: '730', assetId: '123' };

test('CS2 inspect links accept only the exact Valve preview command and substitute identity', () => {
  const link = 'steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20S%owner_steamid%A%assetid%D12345';
  assert.equal(steamInspectUrl({ actions: [{ link }] }, owner), 'steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20S76561198000000000A123D12345');
  for (const bad of [link + '%20+quit', link.replace('730', '440'), 'javascript:alert(1)', 'https://evil.invalid', link.replace('S%owner_steamid%', 'M123')]) assert.equal(steamInspectUrl({ actions: [{ link: bad }] }, owner), null);
  assert.equal(steamInspectUrl({ actions: [{ link }] }, { ...owner, appId: '440' }), null);
});

test('Steam colors and category tags remain data, not arbitrary CSS or HTML', () => {
  const payload = { assets: [{ assetid: '123', classid: 'a' }], descriptions: [{ classid: 'a', name: '★ Knife', name_color: '8847ff', tags: [{ category: 'Rarity', internal_name: 'rare', localized_category_name: 'Rarity', localized_tag_name: 'Rare' }] }] };
  const item = steamInventoryPage(payload, { ...owner, contextId: '2' }).items[0];
  assert.equal(item.nameColor, '#8847ff');
  assert.deepEqual(item.tags[0], { category: 'Rarity', categoryName: 'Rarity', value: 'rare', name: 'Rare' });
  payload.descriptions[0].name_color = 'red;display:none';
  assert.equal(steamInventoryPage(payload, { ...owner, contextId: '2' }).items[0].nameColor, null);
});

test('Steam game discovery safely parses all public app contexts without executing scripts', () => {
  const data = {
    753: { appid: 753, name: 'Steam {"quoted"}', icon: 'https://shared.fastly.steamstatic.com/community_assets/images/a.jpg', rgContexts: { 6: { id: '6', name: 'Community', asset_count: 8 }, 7: { id: '7', name: 'Rewards', asset_count: 2 }, 1: { id: '1', name: 'Private', owner_only: true } } },
    730: { appid: 730, name: 'CS2', icon: 'https://tracker.invalid/a.png', rgContexts: { 2: { id: '2', name: 'Backpack', asset_count: 1 } } },
    999: { appid: 999, name: 'Owner only', owner_only: true, rgContexts: { 2: { id: '2' } } }
  };
  const apps = steamInventoryApps(`var g_rgAppContextData = ${JSON.stringify(data)}; throw new Error('never execute');`);
  assert.equal(apps.length, 2); assert.equal(apps[0].count, 10); assert.equal(apps[0].contexts.length, 2);
  assert.equal(apps[1].icon, null); assert.equal(apps[0].name, data[753].name);
  assert.throws(() => steamInventoryApps('g_rgAppContextData = (() => ({}))();'));
  assert.throws(() => steamInventoryApps('g_rgAppContextData = {'));
});

test('Steam discovery fetch is fixed-host, bounded, timed out and rejects invalid owners', async () => {
  let calls = 0;
  const fetcher = async (url, options) => { calls++; assert.equal(url, 'https://steamcommunity.com/profiles/76561198000000000/inventory/?l=english'); assert.equal(options.redirect, 'manual'); assert.ok(options.signal); return { ok: true, body: [Buffer.from('var g_rgAppContextData = {};')] }; };
  assert.deepEqual(await fetchSteamInventoryApps(owner.steamId, fetcher), []);
  await assert.rejects(fetchSteamInventoryApps('../other', fetcher)); assert.equal(calls, 1);
  await assert.rejects(fetchSteamInventoryApps(owner.steamId, async () => ({ ok: true, body: [Buffer.alloc(2097153)] })), /too large/);
  let redirects = 0;
  assert.deepEqual(await fetchSteamInventoryApps(owner.steamId, async () => ++redirects === 1 ? { status: 302, headers: new Headers({ location: 'https://steamcommunity.com/id/fixture/inventory' }) } : { ok: true, body: [Buffer.from('var g_rgAppContextData = {};')] }), []);
  await assert.rejects(fetchSteamInventoryApps(owner.steamId, async () => ({ status: 302, headers: new Headers({ location: 'https://evil.invalid/inventory' }) })), /Unexpected Steam redirect/);
});

test('Downloads only render ready packages; hidden cards mask names and require confirmation', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
  assert.match(source, /data\.packages\.filter\(download => download\.status === 'ready'\)/);
  assert.match(source, /Are you sure you want to un-hide this/);
  assert.match(source, /hidden \? '—' : escapeHtml\(item.name\)/);
  assert.doesNotMatch(source, /Tradable through Steam|Hidden by default: unverified or potentially unwanted/);
});
