'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function helper(name, context = {}) {
  const start = html.indexOf('    function ' + name + '(');
  assert.ok(start >= 0);
  const end = html.indexOf('\n    function ', start + 1);
  return vm.runInNewContext(html.slice(start, end) + ';' + name, context);
}
test('configured identity tags never consolidate even when the utility is stackable', () => {
  const isSetIdentityTag = helper('isSetIdentityTag');
  const consolidate = helper('consolidateCachedInventoryStacks', { isSetIdentityTag, isStackableBrowserInventoryItem: () => true });
  const rows = [
    { id: 'displayNameChange', qty: 1, traits: { claimValue: 'First' } },
    { id: 'displayNameChange', qty: 1, traits: { claimValue: 'Second' } },
    { id: 'vanityUrlChange', qty: 1, traits: { claimValue: 'profile' } },
    { id: 'repairKit', qty: 2 }, { id: 'repairKit', qty: 3 }
  ];
  const result = consolidate(rows);
  assert.equal(result.length, 4);
  assert.equal(result[3].qty, 5);
  assert.equal(result[0].traits.claimValue, 'First');
});
test('public inventory preview preserves quantity, identity, and claim traits', () => {
  const state = helper('inventoryPreviewState')({ item_id: 'repairKit', instance_id: 'instance', quantity: 7, traits: { claimValue: 'Unique' } });
  assert.equal(state.qty, 7);
  assert.equal(state.id, 'repairKit');
  assert.equal(state.instanceId, 'instance');
  assert.equal(state.traits.claimValue, 'Unique');
});
test('avatar preference stays in the account settings renderer and public grids share geometry', () => {
  assert.equal((html.match(/const avatarShape = userSettings.avatarShape/g) || []).length, 1);
  assert.ok(!html.includes("const avatarShape = profilePlayer.avatar_shape"));
  assert.ok(html.includes(':is(#inventoryGrid, .public-inventory-grid)'));
  assert.ok(html.includes('item-grid public-inventory-grid'));
  assert.ok(html.includes("furry: 'furry'"));
});

test('market history handles empty and single-day series without invalid geometry', () => {
  const chart = helper('marketHistoryChartHtml', { escapeHtml: value => String(value) });
  assert.match(chart([]), /No completed trades/);
  const markup = chart([{ day: '2026-09-08', average: '12', low: '10', high: '14', volume: 2 }]);
  assert.match(markup, /2 Completed Trades/);
  assert.match(markup, /View Trade Data/);
  assert.doesNotMatch(markup, /NaN|Infinity/);
  assert.match(markup, /cx="320"/);
});

test('market filters combine search terms and sort non-wearing items last', () => {
  const filter = helper('filteredAuctionRecords', {
    getCatalogItem: id => ({ id, name: 'Ruby Ball', type: 'ball', rarity: 'Rare' }),
    itemConditionLabel: () => 'Factory New',
    qualityParts: quality => ({ base: quality, haunted: false })
  });
  const rows = [
    { itemId: 'ruby', price: 5, wearClass: 'none', wearFloat: 0, quality: 'vintage' },
    { itemId: 'ruby', price: 30, wearClass: 'wear', wearFloat: .8, quality: 'standard' },
    { itemId: 'ruby', price: 10, wearClass: 'wear', wearFloat: .1, quality: 'standard' }
  ];
  const defaults = { search: '', type: 'all', rarity: 'all', quality: 'all', condition: 'all', minFloat: null, maxFloat: null };
  assert.deepEqual(Array.from(filter(rows, 'listing', { ...defaults, sort: 'float-low' }), row => row.price), [10, 30, 5]);
  assert.deepEqual(Array.from(filter(rows, 'listing', { ...defaults, sort: 'float-high' }), row => row.price), [30, 10, 5]);
  assert.equal(filter(rows, 'listing', { ...defaults, search: 'ruby vintage' }).length, 1);
  assert.equal(filter(rows, 'listing', { ...defaults, minFloat: .2 }).length, 1);
  assert.equal(filter(rows, 'order', { ...defaults, quality: 'vintage' }).length, 0);
});

test('artist discovery suppresses unavailable, gated and unsafe links without losing credits', () => {
  const socials = JSON.parse(html.match(/const ARTIST_SOCIALS = (\{[^\n]+\});/)[1]);
  const flags = JSON.parse(html.match(/const ARTIST_LINK_FLAGS = (\{[^\n]+\});/)[1]);
  const start = html.indexOf('            function artistSocialLinks(');
  const end = html.indexOf('\n            function ', start + 1);
  let adult = false;
  const links = vm.runInNewContext(html.slice(start, end) + ';artistSocialLinks', {
    ARTIST_SOCIALS: socials, ARTIST_LINK_FLAGS: flags, URL,
    canShowSensitiveContent: () => adult
  });
  assert.equal(links({ artist: 'cycringz', artistUrl: 'https://x.com/cycringz' }).length, 0);
  assert.equal(links({ artist: 'wolfspell', artistUrl: 'https://bsky.app/profile/wolfspell.bsky.social' }).length, 0);
  adult = true;
  assert.equal(links({ artist: 'wolfspell', artistUrl: 'https://bsky.app/profile/wolfspell.bsky.social' }).length, 1);
  assert.equal(links({ artist: 'unknown', artistUrl: 'javascript:alert(1)' }).length, 0);
  assert.equal(links({ artist: 'unknown', artistUrl: 'https://name:secret@example.com' }).length, 0);
  const duplicate = links({ artist: 'NiixARTs', artistUrl: 'https://bsky.app/profile/niixarts.bsky.social' });
  assert.equal(duplicate.filter(link => link.url.includes('bsky.app')).length, 1);
  assert.ok(html.includes('const artistLink = artistSocialLinks(commission)[0]?.url'));
  assert.ok(html.includes("galleryArtist.removeAttribute('href')"));
});

test('art layout budgets a row for discovery and contains expanded content', () => {
  assert.doesNotMatch(html, /The Artists Behind Illicit|Original characters\. Unmistakable style/);
  assert.match(html, /art-gallery-main \{ grid-template-rows: auto auto auto minmax\(0, 1fr\); \}/);
  assert.match(html, /artist-discovery \{[^}]*max-height:[^}]*overflow: auto/);
  assert.match(html, /artist-social-links a \{[^}]*height: 28px/);
});
