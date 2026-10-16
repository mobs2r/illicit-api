'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { walletApp, steamInventoryParams, steamInventoryPage } = require('./external-inventory');
const { compactHtml } = require('./build-frontend');
const { createCryptoProfileClient, sanitizeNftRows, mergeCryptoProfiles, selectedNftAvatar, NEXUS_COMPANION_KEY, DEFAULT_NETWORKS, NETWORK_LABELS } = require('./crypto-profile');
const { assetKey, hiddenAssetKeys, assetLabel, nftSpamReasons, withItemVisibility } = require('./asset-safety');
const { solanaAddress, loadSolanaInventory } = require('./solana-inventory');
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
    NFT_NETWORKS: DEFAULT_NETWORKS, NFT_NETWORK_LABELS: NETWORK_LABELS, withItemVisibility, solanaAddress,
    logEndpointError: (req, error) => { throw error; }, isValidSteamId: value => /^\d{17}$/.test(value),
    cryptoProfileClient: { configured: true, loadNfts: async () => { nftRequests++; return { items: [], partial: false }; } },
    pool: { query: async (sql, params) => {
      assert.equal(params[0], accountId);
      if (sql.includes('user_settings')) return { rows: [{ settings: { hiddenExternalItems: [] } }] };
      return { rows: [{ provider_user_id: sql.includes("'wallet'") ? address : '76561198000000000', metadata: {} }] };
    } },
    fetchUserInventory: async () => ({ assets: [], descriptions: [] }),
    fetchSteamInventoryApps: async id => { assert.equal(id, '76561198000000000'); return [{ appId: '730' }]; }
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
  const apps = response();
  await routes.get('/api/me/backpack/steam/apps')({ steamId: accountId, query: {} }, apps);
  assert.equal(apps.statusCode, 200); assert.equal(apps.data.apps[0].appId, '730');
  const foreign = response();
  await routes.get('/api/me/backpack/steam/apps')({ steamId: accountId, query: { account: '76561198000000001' } }, foreign);
  assert.equal(foreign.statusCode, 403);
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
  for (const network of ['shape-mainnet', 'apechain-mainnet', 'base-mainnet']) assert.ok(sent.addresses[0].networks.includes(network));
  assert.equal(sent.addresses[0].networks.includes('abstract-mainnet'), false);
  assert.equal(result.partial, true);
  assert.equal(result.nextCursor, 'batch:0:next');
  await assert.rejects(client.loadNfts('invalid'));
});

test('all NFT networks paginate within provider limits and balance batches contain at most five', async () => {
  const nftBatches = [];
  const tokenBatches = [];
  const client = createCryptoProfileClient({ alchemyApiKey: 'test', fetchImpl: async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.method === 'eth_getBalance') return { ok: true, json: async () => ({ result: '0x0' }) };
    if (body.method === 'eth_call') return { ok: true, json: async () => ({ result: '0x' + '0'.repeat(64) }) };
    const networks = body.addresses[0].networks;
    if (url.includes('/nfts/')) {
      assert.ok(networks.length <= 15);
      nftBatches.push(networks);
      return { ok: true, json: async () => ({ data: { ownedNfts: networks.map(network => ({ network, contractAddress: address, tokenId: '1' })) } }) };
    }
    assert.ok(networks.length <= 5);
    tokenBatches.push(networks);
    return { ok: true, json: async () => ({ data: { tokens: [] } }) };
  } });
  const first = await client.loadNfts(address);
  assert.equal(first.nextCursor, 'batch:1:');
  const last = await client.loadNfts(address, first.nextCursor);
  assert.equal(last.nextCursor, null);
  const discoveryNetworks = DEFAULT_NETWORKS.filter(network => network !== 'abstract-mainnet');
  assert.equal(first.items.length + last.items.length, discoveryNetworks.length);
  assert.equal((await client.loadNfts(address, '', 'linea-mainnet')).items[0].network, 'linea-mainnet');
  await assert.rejects(client.loadNfts(address, 'batch:2:'));
  await assert.rejects(client.loadNfts(address, 'batch:-1:'));
  await assert.rejects(client.loadNfts(address, '', 'unregistered-mainnet'));
  const profile = await client.load(address);
  assert.equal(profile.nfts.length, discoveryNetworks.length);
  assert.equal(profile.partial, false);
  assert.deepEqual(tokenBatches.flat(), require('./crypto-profile').DEFAULT_DISCOVERY_NETWORKS);
  assert.equal(new Set(nftBatches.flat()).size, discoveryNetworks.length);
});

test('item visibility is bounded, private to each account and cannot poison shared inventory caches', () => {
  const key = `base-mainnet:${address}:1`;
  const snapshot = Object.freeze({ items: [Object.freeze({ key, name: 'Art' })] });
  assert.deepEqual(hiddenAssetKeys([key, key, '<script>', 'not-an-asset']), [key]);
  assert.equal(hiddenAssetKeys(Array.from({ length: 600 }, (_, i) => `base-mainnet:${address}:${i}`)).length, 500);
  assert.equal(assetKey('steam:76561198000000000:730:2:99'), 'steam:76561198000000000:730:2:99');
  assert.equal(assetKey(`${'a'.repeat(200)}:${address}:1`), null);
  assert.equal(withItemVisibility(snapshot, { hiddenExternalItems: [key] }).items[0].hidden, true);
  assert.equal(withItemVisibility(snapshot, {}).items[0].hidden, false);
  assert.equal(snapshot.items[0].hidden, undefined);
  assert.match(source, /profileAvatarResolver.resolve\(profileSettings, walletIdentityRows\)/);
  const avatarSource = fs.readFileSync(path.join(__dirname, 'profile-avatar.js'), 'utf8');
  assert.match(avatarSource, /hiddenAssetKeys\(settings.hiddenExternalItems\).includes\(selected\)/);
  assert.match(source, /withItemVisibility\(\{ items: cryptoProfile.nfts \}, profileSettings\).items.filter\(item => isSelfRequest \|\| !item.hidden\)/);
  const vm = require('node:vm');
  const sanitize = vm.runInNewContext(source.slice(source.indexOf('function sanitizeUserSettings('), source.indexOf('async function resolveProfileAvatarFromSettings(')) + '\nsanitizeUserSettings', { hiddenAssetKeys });
  const settings = sanitize({ hiddenExternalItems: [key, key, 'bad'], cryptoAvatar: key });
  assert.equal(settings.cryptoAvatar, '');
  assert.equal(JSON.stringify(settings.hiddenExternalItems), JSON.stringify([key]));
});

test('NFT spam screening rejects phishing metadata without rejecting normal artist credits', () => {
  assert.deepEqual(nftSpamReasons({ name: 'Night Sky', description: 'Art by Jane. https://artist.example/gallery' }), []);
  for (const row of [
    { name: 'https://fake.example' },
    { name: 'Airdrop', description: 'Cl\u200baim your reward at https://fake.example' },
    { name: 'Token', raw: { metadata: { description: 'Provide your recovery phrase' } } },
    { name: 'Token', description: '<img src=x onerror=alert(1)>' },
    { name: 'Token', contract: { isSpam: true } }
  ]) assert.ok(nftSpamReasons(row).length);
  assert.equal(assetLabel('A\u202e<>\u0000rt'), 'Art');
  assert.equal(sanitizeNftRows({ ownedNfts: [{ network: 'base-mainnet', contractAddress: address, tokenId: '1', description: 'Claim at https://fake.example' }] })[0].defaultHidden, true);
});

test('Solana public NFT viewer filters fungibles, foreign owners and spam without granting ownership', async () => {
  const owner = '11111111111111111111111111111111';
  const nft = { id: owner, interface: 'V1_NFT', ownership: { owner }, content: { metadata: { name: 'Example' }, links: { image: 'https://tracker.invalid/pixel' } } };
  const result = await loadSolanaInventory(owner, '1', 'secret', async (url, options) => {
    assert.equal(new URL(url).hostname, 'solana-mainnet.g.alchemy.com');
    const request = JSON.parse(options.body);
    assert.equal(request.method, 'getAssetsByOwner');
    assert.equal(request.params.ownerAddress, owner);
    return { ok: true, json: async () => ({ result: { items: [nft, { ...nft, interface: 'FungibleToken' }, { ...nft, ownership: { owner: 'other' } }, { ...nft, content: { metadata: { name: 'Claim at https://fake.example' } } }] } }) };
  });
  assert.equal(result.items.length, 2);
  assert.equal(result.items[1].defaultHidden, true);
  assert.equal(result.watchOnly, true);
  assert.equal(result.items[0].imageUrl, null);
  assert.equal(result.items[0].verifiedWalletOwner, false);
  assert.equal(result.items[0].onSiteTradable, false);
  assert.equal(solanaAddress('../path'), null);
  await assert.rejects(loadSolanaInventory(owner, '-1'));
  assert.equal((await loadSolanaInventory(owner)).configured, false);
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
  assert.equal(rows.length, 4);
  assert.equal(rows[3].defaultHidden, true);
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
