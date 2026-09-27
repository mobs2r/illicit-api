'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeTokenRows, sanitizeNftRows, NEXUS_COMPANION_KEY } = require('./crypto-profile');
const { nftSpamReasons, withItemVisibility, hiddenAssetKeys, safeAssetLink } = require('./asset-safety');
const { createTokenMarket } = require('./token-market');
const address = '0x1111111111111111111111111111111111111111';
const now = Date.parse('2026-09-27T12:00:00Z');
const token = { network: 'base-mainnet', tokenAddress: address, symbol: 'ETH', priceUsd: 110, usdValue: 110, priceUpdatedAt: new Date(now).toISOString() };

test('Portfolio and NFT API metadata casing both preserve verification, artwork and links', () => {
  for (const field of ['openSeaMetadata', 'openseaMetadata']) {
    const [row] = sanitizeNftRows({ ownedNfts: [{ tokenId: '1', contract: { address, [field]: {
      safelistRequestStatus: 'verified', collectionName: 'Quiet Art', imageUrl: 'https://i.seadn.io/art.png', externalUrl: 'https://artist.example', twitterUsername: 'artist'
    } } }] });
    assert.equal(row.defaultHidden, false);
    assert.equal(row.collection, 'Quiet Art');
    assert.equal(row.imageUrl, 'https://i.seadn.io/art.png');
    assert.equal(row.websiteUrl, 'https://artist.example/');
    assert.equal(row.xUrl, 'https://x.com/artist');
    assert.ok(nftSpamReasons({ contract: { [field]: { collectionName: 'USDT Voucher' } } }).length);
  }
});

test('native metadata fallback uses chain identity, never an ERC20 symbol', () => {
  const rows = sanitizeTokenRows({ data: { tokens: [
    { network: 'robinhood-mainnet', tokenBalance: '1000000000000000000' },
    { network: 'monad-mainnet', tokenBalance: '2000000000000000000' },
    { network: 'base-mainnet', tokenAddress: address, tokenBalance: '1', tokenMetadata: { symbol: 'ETH' } },
    { network: 'base-mainnet', tokenAddress: address, tokenBalance: '1', tokenMetadata: { logo: 'https://static.alchemyapi.com/icon.png' } }
  ] } });
  assert.equal(rows[0].balance, '1');
  assert.equal(rows[0].symbol, 'ETH');
  assert.match(rows[0].imageUrl, /1027\.png$/);
  assert.equal(rows[1].balance, '2');
  assert.equal(rows[1].symbol, 'MON');
  assert.equal(rows[2].imageUrl, null);
  assert.equal(rows[3].imageUrl, 'https://static.alchemyapi.com/icon.png');
});

test('new-chain failures do not discard other portfolios; Monad has an RPC balance fallback', async () => {
  const { createCryptoProfileClient, DEFAULT_NETWORKS } = require('./crypto-profile');
  const requests = [];
  const client = createCryptoProfileClient({ alchemyApiKey: 'fixture', fetchImpl: async (url, options) => {
    const body = JSON.parse(options.body); requests.push(body);
    if (body.method === 'eth_getBalance') return { ok: true, json: async () => ({ result: '0x1bc16d674ec80000' }) };
    if (url.includes('/nfts/')) return { ok: true, json: async () => ({ data: { ownedNfts: [] } }) };
    const networks = body.addresses[0].networks;
    if (networks.includes('monad-mainnet') || networks.includes('robinhood-mainnet')) {
      assert.equal(networks.length, 1);
      return { ok: false, status: 400 };
    }
    return { ok: true, json: async () => ({ data: { tokens: networks.includes('eth-mainnet') ? [{ network: 'eth-mainnet', tokenBalance: '1000000000000000000' }] : [] } }) };
  } });
  const profile = await client.load(address);
  assert.equal(profile.partial, true);
  assert.equal(profile.tokens.find(row => row.network === 'eth-mainnet').balance, '1');
  assert.equal(profile.tokens.find(row => row.network === 'monad-mainnet').balance, '2');
  assert.equal(DEFAULT_NETWORKS.includes('monad-mainnet'), false);
  await assert.rejects(client.loadNfts(address, '', 'monad-mainnet'));
  assert.equal(await client.loadOwnedNft(address, `monad-mainnet:${address}:1`), null);
  assert.equal(require('./external-inventory').walletApp('robinhood'), 'robinhood');
  assert.ok(requests.some(body => body.method === 'eth_getBalance'));
});

test('screenshot spam examples are quarantined, not permanently deleted', () => {
  for (const name of ['NeonGames.fun', 'www.ratemis.topc', 'Seed phrase [copy]', 'USDT VOUCHER', 'e v m e n t r y . c o m', 'www.\u200bratemis.topc']) assert.ok(nftSpamReasons({ name }).length, name);
  const rows = sanitizeNftRows({ ownedNfts: [
    { contractAddress: address, tokenId: '1', name: 'Content Condor' },
    { contract: { address, openSeaMetadata: { safelistRequestStatus: 'verified' } }, tokenId: '2', name: 'Quiet Art' },
    { contract: { address, openSeaMetadata: { safelistRequestStatus: 'verified', externalUrl: 'https://scam.example' } }, tokenId: '3', name: 'USDT Voucher' }
  ] });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].defaultHidden, true, 'image-only spam in an unreviewed collection defaults to hidden');
  assert.equal(rows[1].defaultHidden, false);
  assert.equal(rows[2].defaultHidden, true, 'verification does not bypass spam checks');
  assert.equal(rows[2].websiteUrl, null);
  const key = rows[0].key;
  const page = Object.freeze({ items: rows });
  assert.equal(withItemVisibility(page).items[0].hidden, true);
  assert.equal(withItemVisibility(page, { shownExternalItems: [key] }).items[0].hidden, false);
  assert.equal(withItemVisibility(page, { shownExternalItems: [key], hiddenExternalItems: [key] }).items[0].hidden, true);
  assert.equal(withItemVisibility(page).items[0].hidden, true, 'another account still sees default policy');
  assert.equal(rows[0].hidden, undefined, 'shared provider cache is not mutated');
});

test('brand names cannot impersonate reviewed collections or cosmetic ownership', () => {
  const [network, contractAddress, tokenId] = NEXUS_COMPANION_KEY.split(':');
  const rows = sanitizeNftRows({ ownedNfts: [
    { network, contractAddress, tokenId },
    ...['SuperTripLand', 'TokenGators', 'Sappy Seals'].map((name, i) => ({ network, contractAddress, tokenId: String(i + 1), name }))
  ] });
  assert.equal(rows[0].defaultHidden, false);
  assert.ok(rows.slice(1).every(row => row.defaultHidden && !row.cosmetic));
});

test('unpriced and spam tokens remain restorable by exact network and contract', () => {
  const rows = sanitizeTokenRows({ data: { tokens: ['www.ratemis.topc', 'WAR', 'DeepSeekV4', 'Good'].map((name, i) => ({
    network: 'opt-mainnet', tokenAddress: `0x${String(i + 1).repeat(40)}`, tokenBalance: '5', tokenMetadata: { name, symbol: name, decimals: 0, logo: 'https://coin-images.coingecko.com/coins/test.png' }, tokenPrices: i === 3 ? [{ currency: 'usd', value: '1', lastUpdatedAt: new Date(now).toISOString() }] : []
  })) } });
  assert.equal(rows.length, 4);
  assert.equal(rows[0].name, 'Good');
  assert.equal(rows[0].defaultHidden, false);
  assert.ok(rows.slice(1).every(row => row.defaultHidden));
  assert.equal(hiddenAssetKeys(rows.map(row => row.key)).length, 4);
  assert.ok(rows[0].imageUrl.startsWith('https://coin-images.coingecko.com/'));
  assert.equal(safeAssetLink('javascript:alert(1)'), null);
  assert.equal(safeAssetLink('https://user:pass@example.com'), null);
  assert.equal(safeAssetLink('https://127.0.0.1/'), null);
});

test('24h movements use exact contract history, cache requests and preserve missing data', async () => {
  const requests = [];
  const market = createTokenMarket({ apiKey: 'fixture', now: () => now, fetchImpl: async (url, options) => {
    requests.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ currency: 'usd', data: [{ value: '100', timestamp: new Date(now - 86400000).toISOString() }] }) };
  } });
  const result = await market.enrich([token, { ...token, defaultHidden: true }, { ...token, priceUpdatedAt: 'invalid' }]);
  assert.equal(result[0].change24h, 10);
  assert.equal(result[1].change24h, null);
  assert.equal(result[2].change24h, null);
  assert.equal(requests[0].address, address);
  assert.equal(requests[0].network, 'base-mainnet');
  assert.equal(requests[0].symbol, undefined, 'ERC20 symbols must never identify a price');
  assert.equal(requests[0].interval, '5m');
  await market.enrich([token]);
  assert.equal(requests.length, 1);
  assert.equal(token.change24h, undefined);
  for (const payload of [{ currency: 'eur', data: [] }, { currency: 'usd', data: [{ value: 'Infinity', timestamp: new Date(now - 86400000).toISOString() }] }, { currency: 'usd', data: [{ value: 100, timestamp: new Date(now).toISOString() }] }]) {
    const invalid = createTokenMarket({ apiKey: 'fixture', now: () => now, fetchImpl: async () => ({ ok: true, json: async () => payload }) });
    assert.equal((await invalid.enrich([token]))[0].change24h, null);
  }
  const failure = createTokenMarket({ apiKey: 'fixture', now: () => now, fetchImpl: async () => { throw Error('offline'); } });
  assert.equal((await failure.enrich([token]))[0].change24h, null);
});
