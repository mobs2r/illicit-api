'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createProfileAvatarResolver } = require('./profile-avatar');
const key = 'eth-mainnet:0x0000000000000000000000000000000000000001:42';
const wallet = { provider_user_id: 'private-wallet' };
const nft = { key, imageUrl: 'https://ipfs.io/ipfs/test', ownerAddress: 'private-wallet', ownerAddresses: ['private-wallet'] };
function fixture(load = async () => nft) {
  const cache = new Map();
  return createProfileAvatarResolver({ loadOwnedNft: load, getCachedValue: key => cache.get(key), setCachedValue: (key, value) => { cache.set(key, value); return value; } });
}
test('selected verified NFT is shared across surfaces without leaking the wallet', async () => {
  let calls = 0;
  const resolver = fixture(async () => { calls++; return nft; });
  const results = await Promise.all([resolver.resolve({ cryptoAvatar: key }, [wallet]), resolver.resolve({ cryptoAvatar: key }, [wallet])]);
  assert.equal(calls, 1);
  for (const avatar of results) { assert.equal(avatar.imageUrl, nft.imageUrl); assert.ok(!JSON.stringify(avatar).includes('private-wallet')); }
});
test('hidden, unowned, unsafe-default and failed NFTs fall back without blocking the directory', async () => {
  let calls = 0;
  const resolver = fixture(async () => { calls++; return { ...nft, defaultHidden: true }; });
  assert.equal(await resolver.resolve({ cryptoAvatar: key, hiddenExternalItems: [key] }, [wallet]), null);
  assert.equal(await resolver.resolve({}, [wallet]), null);
  assert.equal(calls, 0);
  assert.equal(await resolver.resolve({ cryptoAvatar: key }, [wallet]), null);
  assert.equal((await resolver.resolve({ cryptoAvatar: key, shownExternalItems: [key] }, [wallet])).imageUrl, nft.imageUrl);
  assert.equal(await fixture(async () => null).resolve({ cryptoAvatar: key }, [wallet]), null);
  assert.equal(await fixture(async () => { throw new Error('offline'); }).resolve({ cryptoAvatar: key }, [wallet]), null);
});
test('batch query excludes banned users and returns only account-to-image mappings', async () => {
  let queries = 0;
  const resolver = fixture();
  const result = await resolver.forAccounts({ query: async (sql, args) => {
    queries++; assert.match(sql, /ANY\(\$1::text\[\]\)/); assert.deepEqual(args, [['a']]);
    return { rows: [{ account_id: 'a', ...wallet, settings: { cryptoAvatar: key } }] };
  } }, [{ steam_id: 'a' }, { steam_id: 'b', banned_at: 'today' }]);
  assert.equal(queries, 1); assert.equal(result.get('a'), nft.imageUrl); assert.equal(result.size, 1);
});
test('ownership calls are bounded to three accounts at once', async () => {
  let active = 0, peak = 0;
  const resolver = fixture(async () => { peak = Math.max(peak, ++active); await new Promise(r => setTimeout(r, 3)); active--; return nft; });
  const rows = Array.from({ length: 8 }, (_, i) => ({ account_id: String(i), provider_user_id: String(i), settings: { cryptoAvatar: key } }));
  await resolver.forAccounts({ query: async () => ({ rows }) }, rows.map(row => ({ steam_id: row.account_id })));
  assert.equal(peak, 3);
});
test('directory and profile use the same resolver; member totals exclude synthetic and deleted rows', () => {
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.match(source, /avatarsByAccount\.get\(row.steam_id\) \|\| row.avatar/);
  assert.match(source, /profileAvatarResolver.resolve\(profileSettings, walletIdentityRows\)/);
  assert.match(source, /COUNT\(\*\) FROM players WHERE uid > 0 AND deleted_at IS NULL\s+AND steam_id NOT LIKE 'test:%' AND steam_id NOT LIKE 'health:%'/);
});
test('totals are always visible, labeled, and directory animations respect reduced motion', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../community-pages.css'), 'utf8');
  assert.match(html, /<section id="globalStatsInside"/);
  assert.doesNotMatch(html, /<details id="globalStatsInside"/);
  assert.match(html, /<small>Members<\/small>/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)/);
  assert.match(css, /animation:none!important/);
});
