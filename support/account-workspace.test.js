'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { walletApp, steamInventoryParams, steamInventoryPage } = require('./external-inventory');
const { compactHtml } = require('./build-frontend');
const { createCryptoProfileClient, sanitizeNftRows, mergeCryptoProfiles, selectedNftAvatar, NEXUS_COMPANION_KEY } = require('./crypto-profile');
const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
const page = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const address = '0x1111111111111111111111111111111111111111';
const { loadWaxInventory, waxAccount } = require('./wax-inventory');
const { createTelegramStickers } = require('./telegram-stickers');

test('backpack handlers use the real auth middleware identity and reject another wallet', async () => {
  const vm = require('node:vm');
  const crypto = require('node:crypto');
  const { WALLET_APPS } = require('./external-inventory');
  const { normalizeEvmAddress } = require('./crypto-profile');
  const routes = new Map();
  let nftRequests = 0;
  const accountId = 'local:test-fixture';
  const context = {
    app: { get: (route, ...handlers) => routes.set(route, handlers.at(-1)) }, requireUser() {},
    setNoStore() {}, dbConnected: true, crypto, WALLET_APPS, walletApp, normalizeEvmAddress,
    steamInventoryParams, steamInventoryPage, waxAccount, rateLimit: () => true, getCachedValue: () => null, setCachedValue: (key, value) => value,
    logEndpointError: (req, error) => { throw error; }, isValidSteamId: value => /^\d{17}$/.test(value),
    cryptoProfileClient: { configured: true, loadNfts: async () => { nftRequests++; return { items: [], partial: false }; } },
    pool: { query: async (sql, params) => {
      assert.equal(params[0], accountId);
      return { rows: [{ provider_user_id: sql.includes("'wallet'") ? address : '76561198000000000', metadata: {} }] };
    } },
    fetchUserInventory: async () => ({ assets: [], descriptions: [] })
  };
  vm.runInNewContext(source.slice(source.indexOf("app.get('/api/me/backpack/nfts'"), source.indexOf("app.get('/api/inventory',")), context);
  const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.data = data; return this; } });
  const own = response();
  await routes.get('/api/me/backpack/nfts')({ steamId: accountId, query: {} }, own);
  assert.equal(own.statusCode, 200);
  assert.equal(own.data.wallets[0].address, address);
  const other = response();
  await routes.get('/api/me/backpack/nfts')({ steamId: accountId, query: { address: '0x2222222222222222222222222222222222222222' } }, other);
  assert.equal(other.statusCode, 403);
  assert.equal(nftRequests, 1);
  const steam = response();
  await routes.get('/api/me/backpack/steam')({ steamId: accountId, query: {} }, steam);
  assert.equal(steam.statusCode, 200);
  assert.equal(steam.data.steamId, '76561198000000000');
});

test('exact NFT avatar ownership is read from the chain, including ERC1155 quantities', async () => {
  const contract = '0x2222222222222222222222222222222222222222';
  let balance = 1n;
  const client = createCryptoProfileClient({ alchemyApiKey: 'test', fetchImpl: async (url, options) => {
    if (url.includes('getNFTMetadata')) return { ok: true, json: async () => ({ contract: { address: contract }, tokenId: '10000', tokenType: 'ERC1155', image: { cachedUrl: 'https://nft-cdn.alchemy.com/test' } }) };
    const body = JSON.parse(options.body);
    assert.equal(body.method, 'eth_call');
    assert.equal(body.params[0].to, contract);
    assert.ok(body.params[0].data.startsWith('0x00fdd58e'));
    return { ok: true, json: async () => ({ result: `0x${balance.toString(16).padStart(64, '0')}` }) };
  } });
  const key = `abstract-mainnet:${contract}:10000`;
  assert.equal((await client.loadOwnedNft(address, key)).key, key);
  balance = 0n;
  assert.equal(await client.loadOwnedNft(address, key), null);
  assert.equal(await client.loadOwnedNft(address, `evil-network:${contract}:1`), null);
});

test('WAX viewing never grants ownership or cosmetics to a manually entered account', async () => {
  assert.equal(waxAccount('../api'), null);
  const result = await loadWaxInventory('test.wam', '1', async url => {
    assert.equal(new URL(url).hostname, 'wax.api.atomicassets.io');
    return { ok: true, json: async () => ({ success: true, data: [{ asset_id: '10', owner: 'test.wam', data: { name: 'Test NFT', img: 'https://tracker.invalid/pixel' } }, { asset_id: '11', owner: 'someone.wam' }] }) };
  });
  assert.equal(result.watchOnly, true);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].verifiedWalletOwner, false);
  assert.equal(result.items[0].imageUrl, null);
  assert.equal(result.items[0].cosmetic, null);
});

test('Telegram public packs keep bot tokens private and never write per-user inventories', async () => {
  const requests = [];
  const client = createTelegramStickers({ botToken: 'secret', packs: ['ApprovedPack', '../bad'], apiOrigin: 'https://app.example', fetchImpl: async (url, options) => {
    requests.push(url);
    if (url.endsWith('/getStickerSet')) return { ok: true, json: async () => ({ ok: true, result: { title: 'Approved', stickers: [{ file_id: 'file', file_unique_id: 'unique', emoji: '🙂' }] } }) };
    if (url.endsWith('/getFile')) return { ok: true, json: async () => ({ ok: true, result: { file_path: 'stickers/test.webp', file_size: 3 } }) };
    return { ok: true, body: [Buffer.from('abc')] };
  } });
  const [emote] = await client.load();
  assert.equal(emote.provider, 'telegram');
  assert.equal(emote.entitlement, 'site-approved-public-pack');
  assert.doesNotMatch(JSON.stringify(emote), /secret|file_unique_id|file_id/);
  assert.equal((await client.image(emote.providerEmoteId)).body.toString(), 'abc');
  await client.image(emote.providerEmoteId);
  assert.equal(requests.length, 3);
  assert.equal(await client.image('unregistered'), null);
});

test('wallet app hints never become arbitrary image URLs or ownership proofs', () => {
  assert.equal(walletApp('metamask'), 'metamask');
  assert.equal(walletApp('__proto__'), 'walletconnect');
  assert.equal(walletApp('https://tracker.invalid/icon'), 'walletconnect');
  assert.match(page, /provider !== 'wallet' && hasLinkedProvider/);
  assert.match(source, /walletApp: walletApp\(req.body\?\.walletApp\)/);
});

test('Steam assets preserve app/context identity and are never on-site tradable', () => {
  assert.throws(() => steamInventoryParams({ appId: '../730' }));
  assert.throws(() => steamInventoryParams({ cursor: 'x&count=10000' }));
  assert.deepEqual(steamInventoryParams({ appId: '252490' }), { appId: '252490', contextId: '2', cursor: null });
  const result = steamInventoryPage({ assets: [{ assetid: '9', classid: '1', instanceid: '0', amount: '2' }], descriptions: [{ classid: '1', instanceid: '0', name: 'Item', market_hash_name: 'A/B', tradable: 1, marketable: 1, icon_url: 'safe_icon' }], more_items: 1, last_assetid: '9' }, { steamId: '76561198000000000', appId: '730', contextId: '2' });
  assert.equal(result.items[0].onSiteTradable, false);
  assert.equal(result.items[0].tradable, true);
  assert.equal(result.nextCursor, '9');
  assert.match(result.items[0].marketUrl, /A%2FB$/);
});

test('NFT pages retain cursors, supported networks and HTTP-200 partial failure state', async () => {
  let sent;
  const client = createCryptoProfileClient({ alchemyApiKey: 'test', fetchImpl: async (url, options) => {
    sent = JSON.parse(options.body);
    return { ok: true, json: async () => ({ data: { ownedNfts: [], pageKey: 'next' }, error: { partialErrors: ['base-mainnet'] } }) };
  } });
  const result = await client.loadNfts(address, 'previous');
  assert.equal(sent.pageKey, 'previous');
  for (const network of ['shape-mainnet', 'apechain-mainnet', 'abstract-mainnet', 'base-mainnet']) assert.ok(sent.addresses[0].networks.includes(network));
  assert.equal(result.partial, true);
  assert.equal(result.nextCursor, 'next');
  await assert.rejects(client.loadNfts('invalid'));
});

test('Nexus entitlement matches the supplied Ethereum asset, never its name or whole shared contract', () => {
  const [network, contractAddress, tokenId] = NEXUS_COMPANION_KEY.split(':');
  const rows = sanitizeNftRows({ ownedNfts: [
    { network, contractAddress, tokenId },
    { network: 'abstract-mainnet', contractAddress, tokenId },
    { network, contractAddress, tokenId: '1', name: 'Nexus Companion' },
    { network, contractAddress, tokenId: '-1' },
    { network, contractAddress, tokenId: '2', isSpam: 'true' },
    { network, contractAddress }
  ] });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].cosmetic, 'nexus-companion');
  assert.equal(rows[1].cosmetic, null);
  assert.equal(rows[2].cosmetic, null);
  assert.equal(rows[0].onSiteTradable, false);
});

test('multiple wallet profiles deduplicate collectibles and sum TripCoin without float drift', () => {
  const profile = { address, tokens: [], nfts: [{ key: 'one', imageUrl: 'https://nft-cdn.alchemy.com/a', ownerAddress: address }], tripCoin: { balance: '0.1' } };
  const merged = mergeCryptoProfiles([profile, { ...profile, address: 'other', tripCoin: { balance: '0.2' } }, null]);
  assert.equal(merged.nfts.length, 1);
  assert.equal(merged.tripCoin.balance, '0.3');
  assert.equal(merged.partial, true);
  assert.equal(selectedNftAvatar(merged.nfts, 'one').ownerAddress, undefined);
});

test('external inventories are authenticated and filtered to verified linked owners', () => {
  assert.match(source, /app.get\('\/api\/me\/backpack\/nfts', requireUser/);
  assert.match(source, /app.get\('\/api\/me\/backpack\/steam', requireUser/);
  assert.match(source, /wallets.some\(wallet => wallet.address === address\)/);
  assert.match(source, /accounts.includes\(steamId\)/);
  assert.match(source, /isSelfRequest \|\| item.row.display_on_profile === true/);
});

test('emote refresh updates only changed rows and removes only absent names', () => {
  const block = source.slice(source.indexOf('async function refreshAllEmotes'), source.indexOf('async function refreshB1Count'));
  assert.match(block, /IS DISTINCT FROM \(EXCLUDED.count, EXCLUDED.icon_url, EXCLUDED.market_hash_name\)/);
  assert.match(block, /NOT \(emote_name = ANY\(\$2::text\[\]\)\)/);
  assert.doesNotMatch(block, /DELETE FROM player_emotes WHERE steam_id = \$1'/);
  assert.match(block, /SET emotes = '\{\}'::jsonb/);
});

test('frontend compaction preserves strings, data scripts, globals and licenses', () => {
  const html = compactHtml('<style>/* ordinary */ .a { color: red; }</style><!-- markup --><script>/*! license */\n// ordinary\nconst hello = "<!-- text -->"; window.hello = hello;</script><script type="application/ld+json">{"name":"Test"}</script>');
  assert.doesNotMatch(html, /ordinary|<!-- markup -->/);
  assert.match(html, /license/);
  assert.match(html, /<!-- text -->/);
  assert.match(html, /const hello/);
  assert.match(html, /application\/ld\+json/);
});
