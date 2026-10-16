'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
  assert.match(rows[0].imageUrl, /ethereum\/info\/logo\.png$/);
  assert.equal(rows[1].balance, '2');
  assert.equal(rows[1].symbol, 'MON');
  assert.equal(rows[2].imageUrl, null);
  assert.equal(rows[3].imageUrl, 'https://static.alchemyapi.com/icon.png');
});

test('null and zero native decimals cannot inflate wei balances; unknown ERC20 units never enter totals', () => {
  for (const decimals of [null, undefined, '', 0, '0', 6, 18]) {
    const [eth, mon, erc] = sanitizeTokenRows({ data: { tokens: [
      { network: 'eth-mainnet', tokenBalance: '96051101219072', tokenMetadata: { decimals }, tokenPrices: [{ currency: 'usd', value: '2440.75' }] },
      { network: 'monad-mainnet', tokenBalance: '10000000000000000000', tokenMetadata: { decimals, symbol: 'ETH' } },
      { network: 'eth-mainnet', tokenAddress: address, tokenBalance: '1000000', tokenMetadata: { decimals: null, symbol: 'FAKE' }, tokenPrices: [{ currency: 'usd', value: '1' }] }
    ] } });
    assert.equal(eth.balance, '0.000096051101219072'); assert.equal(eth.usdValue, .23);
    assert.equal(mon.balance, '10'); assert.equal(mon.symbol, 'MON'); assert.match(mon.imageUrl, /monad\/info\/logo/);
    assert.equal(erc.balance, null); assert.equal(erc.usdValue, null); assert.equal(erc.defaultHidden, true);
  }
  assert.equal(require('./crypto-profile').formatAtomic('1', 18), '0.000000000000000001');
});

test('EMO is visible without a price only for its exact Monad contract, not a namesake', () => {
  const { EMO } = require('./nft-apps');
  const rows = sanitizeTokenRows({ data: { tokens: [EMO.contract, address].map(tokenAddress => ({ network: EMO.network, tokenAddress, tokenBalance: '1000000000000000000', tokenMetadata: { symbol: 'EMO', decimals: 18 } })) } });
  assert.equal(rows[0].tokenAddress, EMO.contract); assert.equal(rows[0].balance, '1');
  assert.equal(rows[0].defaultHidden, false); assert.equal(rows[0].usdValue, null); assert.equal(rows[0].imageUrl, EMO.imageUrl);
  assert.equal(rows[1].defaultHidden, true);
});

test('NFT media includes safe backup URLs, IPFS and Alchemy v2 CDN without opening arbitrary hosts', () => {
  const { trustedMediaUrl } = require('./crypto-profile');
  assert.equal(trustedMediaUrl('https://nft2-cdn.alchemy.com/art.png'), 'https://nft2-cdn.alchemy.com/art.png');
  assert.equal(trustedMediaUrl('ipfs://Qm' + 'a'.repeat(44) + '/1.png'), 'https://gateway.pinata.cloud/ipfs/Qm' + 'a'.repeat(44) + '/1.png');
  assert.equal(trustedMediaUrl('https://127.0.0.1/art.png'), null);
  assert.equal(trustedMediaUrl('https://evil.example/art.png'), null);
  const [nft] = sanitizeNftRows({ ownedNfts: [{ contractAddress: address, tokenId: '1', image: { thumbnailUrl: 'https://res.cloudinary.com/missing.png', originalUrl: 'https://nft2-cdn.alchemy.com/art.png' } }] });
  assert.deepEqual(nft.imageFallbacks, ['https://nft2-cdn.alchemy.com/art.png']);
});

test('NFT apps are exact contract editorial mappings, not name-based access grants', () => {
  const { nftApps } = require('./nft-apps');
  assert.deepEqual(nftApps('eth-mainnet', '0x4fb7363cf6d0a546cc0ed8cc0a6c99069170a623').map(app => app.name), ['Otherside', 'SuperTripLand']);
  const [spectrum] = nftApps('eth-mainnet', '0x48fbfdf6e6d361339e575e6a4efa2ff8cbbec107');
  assert.equal(spectrum.name, 'SuperTripLand');
  assert.equal(spectrum.url, 'https://supertrip.land/');
  assert.equal(spectrum.iconUrl, 'https://supertrip.land/favicon.ico');
  const [marsCat] = nftApps('apechain-mainnet', '0xca76944acbc4675f566d062d658bfadf6f469ca7');
  assert.equal(marsCat.name, 'Otherside');
  assert.equal(marsCat.url, 'https://www.otherside.xyz/');
  assert.equal(marsCat.iconUrl, 'https://www.otherside.xyz/favicon.ico');
  assert.deepEqual(nftApps('eth-mainnet', '0xca76944acbc4675f566d062d658bfadf6f469ca7'), []);
  assert.deepEqual(nftApps('apechain-mainnet', '0x48fbfdf6e6d361339e575e6a4efa2ff8cbbec107'), []);
  const [spectrumNft] = sanitizeNftRows({ ownedNfts: [{ network: 'eth-mainnet', tokenId: '1', contract: {
    address: '0x48fbfdf6e6d361339e575e6a4efa2ff8cbbec107',
    openSeaMetadata: { safelistRequestStatus: 'verified', externalUrl: 'https://linktr.ee/supertrip64' }
  } }] });
  assert.equal(spectrumNft.websiteUrl, 'https://supertrip.land/');
  const [spoof] = sanitizeNftRows({ ownedNfts: [{ contractAddress: address, tokenId: '1', name: 'TokenGators', contract: { address, name: 'TokenGators' } }] });
  assert.deepEqual(spoof.apps, []);
  assert.equal(nftApps('robinhood-mainnet', '0x0351566c7e98780a591c08000576a01801241b31')[0].url, 'https://chainlensnft.info/');
  assert.match(nftApps('robinhood-mainnet', '0x0351566c7e98780a591c08000576a01801241b31')[0].iconUrl, /favicon\/favicon-96x96.png$/);
});

test('owner-specific profile responses and lookup redirects never use public HTTP caching', () => {
  const source = fs.readFileSync(require.resolve('../server'), 'utf8');
  for (const route of ['/api/public/profile/username/:username', '/api/public/profile/id/:id', '/api/public/profile/uid/:uid', '/api/public/profile/:steamId']) {
    const start = source.indexOf(`app.get('${route}'`), end = source.indexOf('\napp.get(', start + 1), body = source.slice(start, end);
    assert.ok(start > 0); assert.match(body, /setNoStore\(res\)/); assert.doesNotMatch(body, /setPublicCache\(res/);
  }
  const page = fs.readFileSync(require.resolve('../index.html'), 'utf8');
  assert.match(page, /function profileDataQuerySuffix\(/);
  assert.equal((page.match(/encodeURIComponent\((?:steamId|username|uid|id)\)\}\$\{profileDataQuerySuffix\(\)\}/g) || []).length, 4);
});

test('NFT artwork repair is bounded, cached and cannot add ownership or change hidden policy', async () => {
  const { createCryptoProfileClient } = require('./crypto-profile'); let repairs = 0;
  const client = createCryptoProfileClient({ alchemyApiKey: 'private-key', networks: ['eth-mainnet'], fetchImpl: async (url, options) => {
    if (url.includes('/assets/nfts/')) return { ok: true, json: async () => ({ data: { ownedNfts: [{ contractAddress: address, tokenId: '1' }] } }) };
    repairs++; return { ok: true, json: async () => [{ contract: { address, tokenType: 'ERC721' }, tokenId: '1', name: 'Fresh art', image: { cachedUrl: 'https://nft2-cdn.alchemy.com/art.png' } }] };
  } });
  const page = await client.loadNfts(address); await client.loadNfts(address);
  assert.equal(repairs, 1); assert.equal(page.items.length, 1); assert.equal(page.items[0].defaultHidden, true);
  assert.equal(page.items[0].imageUrl, 'https://nft2-cdn.alchemy.com/art.png'); assert.ok(page.updatedAt);
  await client.loadNfts(address, '', '', { refresh: true }); assert.equal(repairs, 2);
});

test('revealed collections read live contract URIs, correlate batch IDs and preserve ownership and hidden state', async () => {
  const { createCryptoProfileClient } = require('./crypto-profile');
  const { encodeAbiParameters } = require('viem');
  const contracts = ['0xf560ae80ba2c121b18de114c3ab0fb5663ab0190', '0x2c921bdec09d1cf3a94a1c442eff442d47e9e9af', '0xfc02048498b65040a4e21a2eba54cfc48846e2ad'];
  const original = contracts.map((contractAddress, i) => ({ network: 'robinhood-mainnet', contractAddress, tokenId: String(i + 1), tokenType: 'ERC721', isSpam: i === 0, name: 'Incubating', image: { cachedUrl: 'https://nft2-cdn.alchemy.com/old.png' } }));
  let rpcCalls = 0, reads = 0, proofs = 0;
  const cid = 'bafybeia5yjtx6ik6buywrw6ejagyi57w5nls2o5nxszauajpgnmn4czlim';
  const client = createCryptoProfileClient({ alchemyApiKey: 'private', networks: ['robinhood-mainnet'], fetchImpl: async (url, options) => {
    if (url.includes('/assets/nfts/')) return { ok: true, json: async () => ({ data: { ownedNfts: original } }) };
    if (url.endsWith('getNFTMetadataBatch')) return { ok: true, json: async () => original };
    if (url.includes('/v2/')) {
      const calls = JSON.parse(options.body);
      if (!Array.isArray(calls)) { proofs++; return { ok: true, json: async () => ({ result: '0x' + (proofs === 1 ? address.slice(2).padStart(64, '0') : '0'.repeat(64)) }) }; }
      rpcCalls++; assert.equal(calls.length, 3); assert.ok(calls.every(call => call.method === 'eth_call' && call.params[1] === 'latest' && call.params[0].data.startsWith('0xc87b56dd')));
      return { ok: true, json: async () => calls.map(call => ({ id: call.id, result: encodeAbiParameters([{ type: 'string' }], [`ipfs://${cid}/${call.id}`]) })).reverse() };
    }
    reads++; assert.equal(options.redirect, 'error'); assert.ok(url.startsWith('https://gateway.pinata.cloud/ipfs/'));
    const id = url.split('/').at(-1);
    return new Response(JSON.stringify({ name: 'Revealed #' + id, image: `ipfs://${cid}/art-${id}.png` }));
  } });
  const page = await client.loadNfts(address); assert.equal(page.items.length, 3);
  for (const [i, item] of page.items.entries()) {
    assert.equal(item.name, 'Revealed #' + (i + 1)); assert.equal(item.defaultHidden, true);
    assert.equal(item.metadataSource, 'onchain-ipfs'); assert.match(item.imageUrl, /gateway\.pinata\.cloud\/ipfs\//);
    assert.equal(item.contractAddress, contracts[i]); assert.equal(item.metadataUpdatedAt, null);
  }
  await client.loadNfts(address); assert.equal(rpcCalls, 1); assert.equal(reads, 3);
  assert.ok(page.items[0].spamReasons.includes('provider'), 'updating artwork must not clear provider warnings or unhide the item');
  assert.equal((await client.loadOwnedNft(address, page.items[0].key)).name, 'Revealed #1');
  assert.equal(await client.loadOwnedNft(address, page.items[0].key), null); assert.equal(proofs, 2);
});

test('live metadata only uses fixed IPFS gateways, rejects redirects, oversized bodies and phishing metadata', async () => {
  const { ipfsMetadataUrl, boundedJson, readLiveMetadata } = require('./nft-live-metadata');
  const { encodeAbiParameters } = require('viem');
  const { trustedMediaUrl } = require('./crypto-profile');
  const cid = 'QmRUdcuHyR5bfC7AmS9tBJXH3LTJecEF6NfwrznZmoL9qa';
  for (const uri of ['http://127.0.0.1/', 'https://evil.example/meta', `ipfs://${cid}/../secret`, `ipfs://${cid}/%2e%2e/secret`, `ipfs://${cid}/%252e%252e/secret`, `ipfs://${cid}/x?redirect=evil`]) assert.equal(ipfsMetadataUrl(uri, '1'), null);
  assert.ok(ipfsMetadataUrl(`ipfs://${cid}/{id}`, '1').endsWith('0'.repeat(63) + '1'));
  await assert.rejects(boundedJson(new Response('redirect', { status: 302, headers: { Location: 'https://evil.example' } })));
  await assert.rejects(boundedJson(new Response('x'.repeat(128 * 1024 + 1))));
  await assert.rejects(boundedJson(new Response('[]')));
  const item = { network: 'eth-mainnet', contractAddress: '0xaebbeaf2dc377a5646e47e2b8dee46bd164a9e46', tokenId: '2112', key: 'exact', tokenType: 'ERC721' };
  const result = await readLiveMetadata([item], { rpcUrl: 'https://eth-mainnet.g.alchemy.com/v2/fixture', trustedMediaUrl, fetchImpl: async (url, options) => {
    if (url.includes('/v2/')) return { ok: true, json: async () => [{ id: 1, result: encodeAbiParameters([{ type: 'string' }], [`ipfs://${cid}/2112`]) }] };
    assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify({ name: 'claim-now.evil.example', image: `ipfs://${cid}/art.png` }));
  } });
  assert.equal(result.size, 0);
});

test('reveal refresh covers existing images and NFTs beyond the old twenty-item cap in one chain batch', async () => {
  const { createCryptoProfileClient } = require('./crypto-profile'); let calls = 0;
  const original = Array.from({ length: 30 }, (_, i) => ({ network: 'eth-mainnet', contract: { address, tokenType: 'ERC721' }, tokenId: String(i + 1), name: 'Incubating', image: { thumbnailUrl: 'https://nft2-cdn.alchemy.com/old.png' } }));
  const client = createCryptoProfileClient({ alchemyApiKey: 'fixture', networks: ['eth-mainnet'], fetchImpl: async (url, options) => {
    if (url.includes('/assets/nfts/')) return { ok: true, json: async () => ({ data: { ownedNfts: original } }) };
    calls++; assert.ok(url.endsWith('getNFTMetadataBatch'));
    const body = JSON.parse(options.body); assert.equal(body.tokens.length, 30); assert.equal(body.refreshCache, true); assert.equal(body.tokenUriTimeoutInMs, 4000);
    return { ok: true, json: async () => ({ nfts: [...original.map(row => ({ ...row, name: 'Old indexed title', raw: { metadata: { name: 'Revealed #' + row.tokenId, image: 'https://nft2-cdn.alchemy.com/new-' + row.tokenId + '.png' } }, image: { thumbnailUrl: 'https://nft2-cdn.alchemy.com/old.png' } })), { ...original[0], tokenId: '999', name: 'Not owned' }] }) };
  } });
  const page = await client.loadNfts(address); assert.equal(page.items.length, 30);
  assert.equal(page.items[29].name, 'Revealed #30'); assert.equal(page.items[29].imageUrl, 'https://nft2-cdn.alchemy.com/new-30.png');
  assert.equal(page.items[29].metadataStatus, 'checked'); assert.equal(page.items[29].defaultHidden, true);
  const repeat = await client.loadNfts(address); assert.equal(calls, 1); assert.equal(repeat.items[29].name, 'Revealed #30');
  await client.loadNfts(address, '', '', { refresh: true }); assert.equal(calls, 2);
});

test('refreshed metadata does not replace legitimate names with missing fields or admit unsafe raw titles', async () => {
  const { createCryptoProfileClient } = require('./crypto-profile'); let checks = 0, time = now;
  const client = createCryptoProfileClient({ alchemyApiKey: 'fixture', networks: ['eth-mainnet'], now: () => time, fetchImpl: async url => {
    if (url.includes('/assets/nfts/')) return { ok: true, json: async () => ({ data: { ownedNfts: [{ contractAddress: address, tokenId: '1', name: 'Keep this title', image: { cachedUrl: 'https://nft2-cdn.alchemy.com/old.png' } }] } }) };
    checks++; return { ok: true, json: async () => [{ contractAddress: address, tokenId: '1', image: { cachedUrl: 'https://nft2-cdn.alchemy.com/new.png' }, ...(checks > 1 ? { raw: { metadata: { name: 'claim-now.evil.example' } } } : {}) }] };
  } });
  const page = await client.loadNfts(address); assert.equal(page.items[0].name, 'Keep this title'); assert.equal(page.items[0].imageUrl, 'https://nft2-cdn.alchemy.com/new.png');
  time += 6 * 60 * 1000;
  const unsafe = await client.loadNfts(address); assert.equal(unsafe.items[0].name, 'Keep this title'); assert.equal(unsafe.items[0].metadataStatus, 'unavailable');
  assert.equal(unsafe.items[0].imageUrl, 'https://nft2-cdn.alchemy.com/old.png');
});

test('refreshed artwork is reused for avatars while ownership is still proved on every lookup', async () => {
  const { createCryptoProfileClient } = require('./crypto-profile'); let proofs = 0, staleMetadataReads = 0;
  const client = createCryptoProfileClient({ alchemyApiKey: 'fixture', networks: ['eth-mainnet'], fetchImpl: async (url, options) => {
    if (url.includes('/assets/nfts/')) return { ok: true, json: async () => ({ data: { ownedNfts: [{ contractAddress: address, tokenId: '1', name: 'Incubating', tokenType: 'ERC721', image: { cachedUrl: 'https://nft2-cdn.alchemy.com/old.png' } }] } }) };
    if (url.includes('getNFTMetadataBatch')) return { ok: true, json: async () => [{ contract: { address, tokenType: 'ERC721' }, tokenId: '1', name: 'Revealed', raw: { metadata: { image: 'https://nft2-cdn.alchemy.com/new.png' } } }] };
    if (url.includes('getNFTMetadata?')) { staleMetadataReads++; throw Error('Must reuse refreshed metadata'); }
    proofs++; assert.equal(JSON.parse(options.body).method, 'eth_call');
    return { ok: true, json: async () => ({ result: '0x' + (proofs === 1 ? address.slice(2).padStart(64, '0') : '0'.repeat(64)) }) };
  } });
  await client.loadNfts(address);
  assert.equal((await client.loadOwnedNft(address, `eth-mainnet:${address}:1`)).imageUrl, 'https://nft2-cdn.alchemy.com/new.png');
  assert.equal(await client.loadOwnedNft(address, `eth-mainnet:${address}:1`), null);
  assert.equal(proofs, 2); assert.equal(staleMetadataReads, 0);
});

test('OpenSea fallback is server-only, identity-checked and not an ownership source', async () => {
  const { createCryptoProfileClient } = require('./crypto-profile');
  for (const mismatch of [false, true]) {
    const client = createCryptoProfileClient({ alchemyApiKey: 'alchemy-secret', openSeaApiKey: 'opensea-secret', networks: ['eth-mainnet'], fetchImpl: async (url, options) => {
      if (url.includes('/assets/nfts/')) return { ok: true, json: async () => ({ data: { ownedNfts: [{ contractAddress: address, tokenId: '1' }] } }) };
      if (!url.includes('api.opensea.io')) return { ok: false, status: 503 };
      assert.equal(options.headers['X-API-KEY'], 'opensea-secret'); assert.ok(!url.includes('secret'));
      return { ok: true, json: async () => ({ nft: { contract: address, identifier: mismatch ? '2' : '1', display_image_url: 'https://i.seadn.io/art.png' } }) };
    } });
    const page = await client.loadNfts(address); assert.equal(page.items.length, 1);
    assert.equal(page.items[0].imageUrl, mismatch ? null : 'https://i.seadn.io/art.png');
    assert.equal(page.items[0].defaultHidden, true);
    assert.ok(!JSON.stringify(page).includes('secret'));
  }
});

test('CoinGecko fallback uses known native IDs, rejects stale data and caches per batch', async () => {
  let calls = 0;
  const market = createTokenMarket({ coinGeckoApiKey: 'secret', now: () => now, fetchImpl: async (url, options) => {
    calls++; assert.ok(url.includes('ids=ethereum,monad,')); assert.equal(options.headers['x-cg-demo-api-key'], 'secret');
    return { ok: true, json: async () => ({ monad: { usd: .02, usd_24h_change: -2, last_updated_at: now / 1000 }, ethereum: { usd: 2000, last_updated_at: now / 1000 - 7200 } }) };
  } });
  const rows = await market.enrich([{ native: true, symbol: 'MON', balance: '10', priceUsd: null }, { native: true, symbol: 'ETH', balance: '1', priceUsd: null }, { native: false, symbol: 'MON', priceUsd: null }]);
  assert.equal(rows[0].usdValue, .2); assert.equal(rows[0].change24h, -2); assert.equal(rows[1].priceUsd, null); assert.equal(rows[2].priceUsd, null);
  await market.enrich([{ native: true, symbol: 'MON', balance: '10' }]); assert.equal(calls, 1);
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

test('Abstract is excluded from automatic discovery but manual inventory and ownership lookups remain supported', async () => {
  const { createCryptoProfileClient, DEFAULT_DISCOVERY_NETWORKS, TOKEN_NETWORKS } = require('./crypto-profile');
  assert.equal(DEFAULT_DISCOVERY_NETWORKS.includes('abstract-mainnet'), false);
  assert.equal(TOKEN_NETWORKS.includes('abstract-mainnet'), true);
  const queried = [];
  const nft = { network: 'abstract-mainnet', contract: { address, tokenType: 'ERC721' }, tokenId: '1', image: { cachedUrl: 'https://nft2-cdn.alchemy.com/art.png' } };
  const client = createCryptoProfileClient({ alchemyApiKey: 'fixture', fetchImpl: async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : {};
    if (body.addresses) queried.push(...body.addresses[0].networks);
    if (url.includes('/assets/nfts/')) return { ok: true, json: async () => ({ data: { ownedNfts: body.addresses[0].networks.includes('abstract-mainnet') ? [nft] : [] } }) };
    if (url.includes('/assets/tokens/')) return { ok: true, json: async () => ({ data: { tokens: [] } }) };
    if (url.includes('getNFTMetadata')) return { ok: true, json: async () => nft };
    return { ok: true, json: async () => ({ result: body.method === 'eth_getBalance' ? '0x0' : url.includes('abstract-mainnet') ? '0x' + address.slice(2).padStart(64, '0') : '0x' + '0'.repeat(64) }) };
  } });
  await client.load(address); await client.loadNfts(address);
  assert.equal(queried.includes('abstract-mainnet'), false);
  assert.equal((await client.loadNfts(address, '', 'abstract-mainnet')).items[0].network, 'abstract-mainnet');
  assert.equal((await client.loadOwnedNft(address, `abstract-mainnet:${address}:1`)).key, `abstract-mainnet:${address}:1`);
  const restricted = createCryptoProfileClient({ alchemyApiKey: 'fixture', networks: ['eth-mainnet'] });
  await assert.rejects(restricted.loadNfts(address, '', 'abstract-mainnet'), /Unsupported NFT network/);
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
