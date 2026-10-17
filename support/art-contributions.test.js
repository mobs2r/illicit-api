'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { eligibleArtworks, awardArtContributions } = require('./art-contributions');
const catalog = require('./art-catalog.json');

test('reward manifest stays synchronized with the gallery and IDs are unique', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const start = html.indexOf('const commissions = [');
  const end = html.indexOf('\n            ];', start);
  const gallery = vm.runInNewContext(html.slice(start, end + 16) + ';commissions');
  assert.equal(new Set(catalog.map(work => work.id)).size, catalog.length);
  assert.equal(catalog.length, gallery.length);
  for (const work of gallery) {
    const row = catalog.find(row => row.id === 'art-' + work.image.split('/').pop().split('.')[0]);
    assert.equal(row.artist, work.artist);
    assert.equal(row.adultOnly, work.adultOnly === true);
  }
});
test('default reward eligibility excludes restricted artwork and unrelated artists', () => {
  const names = [...new Set(catalog.map(work => work.artist))];
  assert.ok(eligibleArtworks(names).every(work => !work.adultOnly));
  assert.ok(eligibleArtworks(names, true).length > eligibleArtworks(names).length);
  assert.equal(eligibleArtworks(['not-an-artist']).length, 0);
});
test('claims pay 50,000 once per artwork and use stable OAuth identity bindings', async () => {
  const awarded = new Set();
  let coins = 0;
  const client = { query: async (sql, params) => {
    if (sql.includes('FOR UPDATE')) return { rows: [{ steam_id: 'account' }] };
    if (sql.includes('JOIN auth_identities')) {
      assert.ok(sql.includes('i.account_id = $1'));
      assert.ok(sql.includes('i.provider_user_id = b.provider_user_id'));
      return { rows: [{ artist: 'BerrySlush1' }] };
    }
    if (sql.includes('INSERT INTO art_contribution_rewards')) {
      if (awarded.has(params[0])) return { rows: [] };
      awarded.add(params[0]); return { rows: [{ artwork_id: params[0] }] };
    }
    if (sql.includes('UPDATE players')) coins += params[1];
    return { rows: [] };
  } };
  const first = await awardArtContributions(client, 'account');
  const second = await awardArtContributions(client, 'account');
  assert.equal(first.coins, 50000);
  assert.equal(second.coins, 0);
  assert.equal(coins, 50000);
});
test('README guide is public, bounded, and has no credential or restricted document sections', () => {
  const product = require('./deployed-product');
  const topics = require('./guide-content').readGuideTopics();
  if (product.retiredSurfaces?.includes('guide') || product.retiredSurfaces?.includes('alyx')) {
    assert.equal(topics.length, 0);
    return;
  }
  assert.equal(topics.length, 10);
  assert.ok(topics.every(topic => topic.text.length > 30));
  assert.ok(!JSON.stringify(topics).match(/CLIENT_SECRET|API_SECRET|READEM|chastity|nsfw/i));
});
