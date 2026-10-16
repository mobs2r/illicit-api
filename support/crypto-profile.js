'use strict';
const { assetLabel, collectionMetadata, nftSpamReasons, reviewedCollection, safeAssetLink } = require('./asset-safety');
const { nftApps, nftWebsite, EMO } = require('./nft-apps');
const { readLiveMetadata, liveMetadataCollection } = require('./nft-live-metadata');

const DEFAULT_NETWORKS = Object.freeze([
  'eth-mainnet',
  'base-mainnet',
  'matic-mainnet',
  'arb-mainnet',
  'opt-mainnet',
  'shape-mainnet',
  'apechain-mainnet',
  'abstract-mainnet',
  'avax-mainnet', 'zksync-mainnet', 'blast-mainnet', 'soneium-mainnet',
  'scroll-mainnet', 'lens-mainnet', 'rootstock-mainnet', 'linea-mainnet', 'robinhood-mainnet'
]);
const TOKEN_NETWORKS = Object.freeze([...DEFAULT_NETWORKS, 'monad-mainnet']);
// Supported for explicit lookup, but excluded from automatic discovery.
const DEFAULT_DISCOVERY_NETWORKS = Object.freeze(TOKEN_NETWORKS.filter(network => network !== 'abstract-mainnet'));

const NETWORK_LABELS = Object.freeze({
  'eth-mainnet': 'Ethereum',
  'base-mainnet': 'Base',
  'matic-mainnet': 'Polygon',
  'arb-mainnet': 'Arbitrum',
  'opt-mainnet': 'Optimism',
  'shape-mainnet': 'Shape',
  'apechain-mainnet': 'ApeChain',
  'abstract-mainnet': 'Abstract',
  'avax-mainnet': 'Avalanche', 'zksync-mainnet': 'ZKsync Era', 'blast-mainnet': 'Blast',
  'soneium-mainnet': 'Soneium', 'scroll-mainnet': 'Scroll', 'lens-mainnet': 'Lens',
  'rootstock-mainnet': 'Rootstock', 'linea-mainnet': 'Linea',
  'robinhood-mainnet': 'Robinhood Chain', 'monad-mainnet': 'Monad'
});

const OPENSEA_CHAINS = Object.freeze({ 'eth-mainnet': 'ethereum', 'base-mainnet': 'base', 'matic-mainnet': 'matic', 'arb-mainnet': 'arbitrum', 'opt-mainnet': 'optimism', 'shape-mainnet': 'shape', 'apechain-mainnet': 'ape_chain', 'abstract-mainnet': 'abstract' });
const EXPLORERS = Object.freeze({ 'avax-mainnet': 'https://snowtrace.io', 'zksync-mainnet': 'https://explorer.zksync.io', 'blast-mainnet': 'https://blastscan.io', 'soneium-mainnet': 'https://soneium.blockscout.com', 'scroll-mainnet': 'https://scrollscan.com', 'lens-mainnet': 'https://explorer.lens.xyz', 'rootstock-mainnet': 'https://explorer.rootstock.io', 'linea-mainnet': 'https://lineascan.build', 'robinhood-mainnet': 'https://robinhoodchain.blockscout.com', 'monad-mainnet': 'https://monadscan.com' });
const NEXUS_COMPANION_KEY = 'eth-mainnet:0x495f947276749ce646f68ac8c248420045cb7b5e:5282012821643790892607587694071597866601650992635957773471669036244661174302';
const NATIVE_ICONS = Object.freeze(Object.fromEntries(Object.entries({ ETH: 'ethereum/info', MON: 'monad/info', POL: 'polygon/info', AVAX: 'avalanchec/info', APE: 'ethereum/assets/0x4d224452801ACEd8B2F0aebE155379bb5D594381' }).map(([symbol, path]) => [symbol, `https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/${path}/logo.png`])));

const TRUSTED_MEDIA_HOSTS = new Set([
  'nft-cdn.alchemy.com', 'nft2-cdn.alchemy.com', 'ipfs.io', 'gateway.pinata.cloud', 'arweave.net', 'emonad.lol',
  'res.cloudinary.com',
  'static.alchemyapi.io', 'static.alchemyapi.com', 'assets-cdn.trustwallet.com', 'raw.githubusercontent.com', 'cdn.jsdelivr.net',
  'i.seadn.io', 'coin-images.coingecko.com', 'assets.coingecko.com', 's2.coinmarketcap.com'
]);

function normalizeEvmAddress(value) {
  const address = String(value || '').trim();
  return /^0x[0-9a-fA-F]{40}$/.test(address) ? address.toLowerCase() : null;
}

function normalizeNetwork(value) {
  const network = String(value || '').trim().toLowerCase();
  return TOKEN_NETWORKS.includes(network) ? network : null;
}

function formatAtomic(value, decimals = 18) {
  let amount;
  try { amount = BigInt(String(value || '0')); } catch { return '0'; }
  const places = Math.max(0, Math.min(36, Number(decimals) || 0));
  if (places === 0) return amount.toString();
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  const scale = 10n ** BigInt(places);
  const whole = absolute / scale;
  const fraction = (absolute % scale).toString().padStart(places, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

function hexToAtomic(value) {
  const raw = String(value || '0').trim();
  try { return BigInt(raw.startsWith('0x') ? raw : raw || '0').toString(); } catch { return '0'; }
}

function trustedMediaUrl(value) {
  let raw = String(value || '').trim();
  if (/^ipfs:\/\/(?:ipfs\/)?[a-zA-Z0-9]{32,}(?:\/[^?#]*)?$/i.test(raw)) raw = 'https://gateway.pinata.cloud/ipfs/' + raw.replace(/^ipfs:\/\/(?:ipfs\/)?/i, '');
  if (/^ar:\/\/[a-zA-Z0-9_-]{43}(?:\/[^?#]*)?$/.test(raw)) raw = 'https://arweave.net/' + raw.slice(5);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !TRUSTED_MEDIA_HOSTS.has(url.hostname.toLowerCase())) return null;
    return url.toString().slice(0, 1200);
  } catch {
    return null;
  }
}

function mediaUrls(nft = {}, preferOriginal = false) {
  const originals = [nft.raw?.metadata?.image, nft.metadata?.image, nft.image?.originalUrl];
  const candidates = [
    ...(preferOriginal ? originals : []),
    nft.image?.thumbnailUrl,
    nft.image?.cachedUrl,
    nft.image?.pngUrl,
    nft.image?.originalUrl,
    nft.media?.[0]?.thumbnail,
    nft.media?.[0]?.gateway,
    collectionMetadata(nft).imageUrl,
    nft.raw?.metadata?.image,
    nft.metadata?.image
  ];
  return [...new Set(candidates.map(trustedMediaUrl).filter(Boolean))].slice(0, 5);
}

function sanitizeTokenRows(payload, options = {}) {
  const tripContract = normalizeEvmAddress(options.tripCoin?.contractAddress);
  const tripNetwork = normalizeNetwork(options.tripCoin?.network) || 'eth-mainnet';
  const rows = Array.isArray(payload?.data?.tokens) ? payload.data.tokens : [];
  return rows.flatMap(row => {
    const network = normalizeNetwork(row?.network);
    const tokenAddress = row?.tokenAddress ? normalizeEvmAddress(row.tokenAddress) : null;
    const atomic = hexToAtomic(row?.tokenBalance);
    if (!network || BigInt(atomic) <= 0n || (row?.tokenAddress && !tokenAddress)) return [];
    const isTripCoin = Boolean(tripContract && network === tripNetwork && tokenAddress === tripContract);
    const isEmo = network === EMO.network && tokenAddress === EMO.contract;
    const rawDecimals = row?.tokenMetadata?.decimals;
    const metadataDecimals = rawDecimals !== null && rawDecimals !== undefined && rawDecimals !== '' ? Number(rawDecimals) : NaN;
    // Every supported native EVM currency uses 18 decimals. Null metadata must
    // never coerce to zero and turn wei into whole ETH/MON. Unknown ERC20 units
    // stay unknown rather than inflating the portfolio's value.
    const decimals = !tokenAddress || isEmo ? 18 : Number.isInteger(metadataDecimals) && metadataDecimals >= 0 && metadataDecimals <= 36
      ? metadataDecimals : isTripCoin ? Number(options.tripCoin?.decimals) || 18 : null;
    const balance = decimals === null ? null : formatAtomic(atomic, decimals);
    const symbol = String(isEmo ? 'EMO' : !tokenAddress ? ({ 'matic-mainnet': 'POL', 'avax-mainnet': 'AVAX', 'apechain-mainnet': 'APE', 'rootstock-mainnet': 'RBTC', 'lens-mainnet': 'GHO', 'monad-mainnet': 'MON' }[network] || 'ETH') : row?.tokenMetadata?.symbol || 'TOKEN').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 16) || 'TOKEN';
    const priceRow = (Array.isArray(row?.tokenPrices) ? row.tokenPrices : []).find(item => String(item?.currency).toLowerCase() === 'usd');
    const price = Number(priceRow?.value);
    const spamReasons = nftSpamReasons(row);
    if (row?.tokenMetadata?.isSpam === true) spamReasons.push('provider');
    if (tokenAddress && !isTripCoin && !isEmo && !(Number.isFinite(price) && price > 0)) spamReasons.push('unpriced');
    if (decimals === null) spamReasons.push('unknown-decimals');
    const balanceNumber = Number(balance);
    const usdValue = balance !== null && Number.isFinite(price) && price > 0 && Number.isFinite(balanceNumber)
      ? Number((price * balanceNumber).toFixed(2))
      : null;
    return [{
      key: `token:${network}:${tokenAddress || 'native'}`,
      defaultHidden: spamReasons.length > 0,
      spamReasons,
      network,
      networkLabel: NETWORK_LABELS[network] || network,
      tokenAddress,
      name: String(row?.tokenMetadata?.name || symbol).slice(0, 80),
      symbol,
      balance,
      decimals,
      usdValue,
      priceUsd: Number.isFinite(price) && price > 0 ? price : null,
      priceUpdatedAt: priceRow?.lastUpdatedAt || null,
      imageUrl: isEmo ? EMO.imageUrl : (!tokenAddress ? NATIVE_ICONS[symbol] : null) || trustedMediaUrl(row?.tokenMetadata?.logo),
      imageFallbacks: [trustedMediaUrl(row?.tokenMetadata?.logo)].filter(Boolean),
      change24h: null,
      explorerUrl: tokenAddress ? `${EXPLORERS[network] || 'https://blockscan.com'}/address/${tokenAddress}` : null,
      native: !tokenAddress,
      isTripCoin
    }];
  }).sort((left, right) => Number(left.defaultHidden) - Number(right.defaultHidden) || Number(right.usdValue || 0) - Number(left.usdValue || 0)).slice(0, 500);
}

function sanitizeNftRows(payload, { preferOriginal = false } = {}) {
  const rows = Array.isArray(payload?.data?.ownedNfts)
    ? payload.data.ownedNfts
    : Array.isArray(payload?.ownedNfts) ? payload.ownedNfts : [];
  const unique = new Set();
  return rows.flatMap(row => {
    const network = normalizeNetwork(row?.network || 'eth-mainnet');
    const contractAddress = normalizeEvmAddress(row?.contract?.address || row?.contractAddress);
    let tokenId;
    const rawTokenId = String(row?.tokenId ?? row?.token_id ?? '').trim();
    if (!/^(?:\d+|0x[\da-f]+)$/i.test(rawTokenId)) return [];
    try { tokenId = BigInt(rawTokenId).toString(); } catch { return []; }
    if (!/^\d{1,78}$/.test(tokenId) || BigInt(tokenId) >= 2n ** 256n) return [];
    const spam = String(row?.contract?.isSpam) === 'true'
      || String(row?.isSpam) === 'true'
      || (Array.isArray(row?.contract?.spamClassifications) && row.contract.spamClassifications.length > 0)
      || (Array.isArray(row?.spamInfo?.classifications) && row.spamInfo.classifications.length > 0);
    if (!network || !contractAddress || !tokenId) return [];
    const key = `${network}:${contractAddress}:${tokenId}`;
    if (unique.has(key)) return [];
    const collectionVerified = reviewedCollection(row, network, contractAddress, key);
    const spamReasons = nftSpamReasons(row);
    if (spam && !spamReasons.includes('provider')) spamReasons.push('provider');
    if (!collectionVerified) spamReasons.push('unverified');
    unique.add(key);
    return [{
      key,
      defaultHidden: spamReasons.length > 0,
      spamReasons,
      network,
      networkLabel: NETWORK_LABELS[network] || network,
      contractAddress,
      tokenId,
      onSiteTradable: false,
      marketplaceUrl: OPENSEA_CHAINS[network] ? `https://opensea.io/item/${OPENSEA_CHAINS[network]}/${contractAddress}/${tokenId}` : `${EXPLORERS[network]}/token/${contractAddress}`,
      marketplaceLabel: OPENSEA_CHAINS[network] ? 'View on OpenSea' : 'View on explorer',
      cosmetic: key === NEXUS_COMPANION_KEY ? 'nexus-companion' : null,
      tokenType: String(row?.tokenType || row?.contract?.tokenType || '').slice(0, 20),
      collection: assetLabel(row?.contract?.name || collectionMetadata(row).collectionName),
      name: assetLabel((preferOriginal && (row.raw?.metadata?.name || row.metadata?.name)) || row?.name, `Token #${tokenId}`),
      metadataHasName: Boolean(row.raw?.metadata?.name || row.metadata?.name || row.name),
      imageUrl: mediaUrls(row, preferOriginal)[0] || null,
      imageFallbacks: mediaUrls(row, preferOriginal).slice(1),
      metadataUpdatedAt: Number.isFinite(Date.parse(row.timeLastUpdated)) ? new Date(row.timeLastUpdated).toISOString() : null,
      apps: nftApps(network, contractAddress),
      collectionVerified,
      websiteUrl: collectionVerified && !spamReasons.length ? nftWebsite(network, contractAddress) || safeAssetLink(collectionMetadata(row).externalUrl) : null,
      xUrl: collectionVerified && !spamReasons.length && /^[A-Za-z0-9_]{1,15}$/.test(collectionMetadata(row).twitterUsername || '') ? `https://x.com/${collectionMetadata(row).twitterUsername}` : null
    }];
  }).slice(0, 100);
}

function selectedNftAvatar(nfts, key) {
  const selected = (Array.isArray(nfts) ? nfts : []).find(item => item.key === String(key || ''));
  if (!selected?.imageUrl) return null;
  const { ownerAddress, ownerAddresses, ...publicArtwork } = selected;
  return publicArtwork;
}

function tripCoinFromTokens(tokens, options = {}) {
  const configured = normalizeEvmAddress(options.contractAddress);
  const token = (Array.isArray(tokens) ? tokens : []).find(item => item.isTripCoin);
  return {
    configured: Boolean(configured),
    network: normalizeNetwork(options.network) || 'eth-mainnet',
    symbol: String(options.symbol || token?.symbol || 'TRIP').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 16) || 'TRIP',
    contractAddress: configured,
    balance: token?.balance || null,
    usdValue: token?.usdValue ?? null
  };
}

function mergeCryptoProfiles(profiles) {
  const available = profiles.filter(Boolean);
  if (!available.length) return null;
  const nfts = new Map();
  for (const profile of available) for (const nft of profile.nfts || []) nfts.set(nft.key, nft);
  const tokens = available.flatMap(profile => (profile.tokens || []).map(token => ({ ...token, ownerAddress: profile.address })));
  const tripBalances = available.map(profile => profile.tripCoin?.balance).filter(value => /^\d+(\.\d+)?$/.test(String(value)));
  const tripTotal = tripBalances.reduce((sum, value) => {
    const [whole, fraction = ''] = String(value).split('.');
    return sum + BigInt(whole) * 100000000n + BigInt(fraction.padEnd(8, '0').slice(0, 8));
  }, 0n);
  return { ...available[0], partial: available.length !== profiles.length || available.some(profile => profile.partial), tokens, nfts: [...nfts.values()], tripCoin: { ...available[0].tripCoin, balance: tripBalances.length ? formatAtomic(tripTotal, 8) : null } };
}

function createCryptoProfileClient(options = {}) {
  const fetchImpl = options.fetchImpl || global.fetch;
  const apiKey = String(options.alchemyApiKey || '').trim();
  const openSeaKey = String(options.openSeaApiKey || '').trim();
  const metadataCache = new Map();
  const now = options.now || Date.now;
  const metadataError = (network, code) => { if (typeof options.onMetadataError === 'function') options.onMetadataError({ network, code }); };
  const rpcUrl = String(options.ethereumRpcUrl || '').trim();
  const market = require('./token-market').createTokenMarket({apiKey,coinGeckoApiKey:options.coinGeckoApiKey,fetchImpl,now:options.now || Date.now});
  const tokenNetworks = [...new Set((Array.isArray(options.networks) ? options.networks : DEFAULT_DISCOVERY_NETWORKS).map(normalizeNetwork).filter(Boolean))];
  const networks = tokenNetworks.filter(network => DEFAULT_NETWORKS.includes(network));
  const supportedNftNetworks = Array.isArray(options.networks) ? networks : DEFAULT_NETWORKS;
  const tripCoin = {
    contractAddress: normalizeEvmAddress(options.tripCoin?.contractAddress),
    network: normalizeNetwork(options.tripCoin?.network) || 'eth-mainnet',
    symbol: String(options.tripCoin?.symbol || 'TRIP'),
    decimals: Math.max(0, Math.min(36, Number(options.tripCoin?.decimals) || 18))
  };

  async function postJson(url, body, timeoutMs = 9000) {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined
    });
    if (!response.ok) throw new Error(`Crypto profile provider returned HTTP ${response.status}`);
    return response.json();
  }

  async function fallbackEthereumBalance(address) {
    if (!rpcUrl) return [];
    const payload = await postJson(rpcUrl, { jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'] });
    if (payload?.error) throw new Error('Ethereum balance lookup failed');
    const atomic = hexToAtomic(payload?.result);
    if (atomic === '0') return [];
    return [{ key: 'token:eth-mainnet:native', network: 'eth-mainnet', networkLabel: 'Ethereum', tokenAddress: null, name: 'Ethereum', symbol: 'ETH', balance: formatAtomic(atomic, 18), usdValue: null, native: true, isTripCoin: false }];
  }

  async function enrichNfts(items, refresh = false) {
    // Refresh metadata even when a valid image is already present: a reveal can
    // change both the name and artwork. Group by chain instead of truncating the
    // first 20 NFTs, which starved items later in a portfolio.
    const output = items.map(item => ({ ...item }));
    const eligible = output.filter(item => item.spamReasons.every(reason => reason === 'unverified') || liveMetadataCollection(item));
    const groups = new Map();
    for (const item of eligible) {
      const cached = metadataCache.get(item.key);
      if (!refresh && cached && cached.expires > now()) continue;
      if (!groups.has(item.network)) groups.set(item.network, []);
      groups.get(item.network).push(item);
    }
    const batches = [];
    for (const group of groups.values()) for (let i = 0; i < group.length; i += 100) batches.push(group.slice(i, i + 100));
    async function openSeaFallback(item) {
      const chain = OPENSEA_CHAINS[item.network];
      if (!openSeaKey || !chain) return null;
      try {
        const r = await fetchImpl(`https://api.opensea.io/api/v2/chain/${chain}/contract/${item.contractAddress}/nfts/${item.tokenId}`, { headers: { Accept: 'application/json', 'X-API-KEY': openSeaKey }, signal: AbortSignal.timeout(2500) });
        if (!r.ok) return null;
        const n = (await r.json()).nft;
        if (!n || n.contract?.toLowerCase() !== item.contractAddress || String(n.identifier) !== item.tokenId || n.is_suspicious || n.is_disabled || n.is_nsfw) return null;
        const imageUrl = trustedMediaUrl(n.original_image_url) || trustedMediaUrl(n.display_image_url) || trustedMediaUrl(n.image_url);
        return imageUrl ? { ...item, name: assetLabel(n.name, item.name), imageUrl, imageFallbacks: [trustedMediaUrl(n.display_image_url), trustedMediaUrl(n.image_url)].filter(Boolean) } : null;
      } catch { return null; }
    }
    async function fetchBatch(batch) {
      const found = new Map(), network = batch[0].network, requested = new Set(batch.map(item => item.key));
      try {
        const r = await fetchImpl(`https://${network}.g.alchemy.com/nft/v3/${encodeURIComponent(apiKey)}/getNFTMetadataBatch`, {
          method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(6000),
          body: JSON.stringify({ tokens: batch.map(item => ({ contractAddress: item.contractAddress, tokenId: item.tokenId, ...(['ERC721', 'ERC1155'].includes(item.tokenType) ? { tokenType: item.tokenType } : {}) })), tokenUriTimeoutInMs: 4000, refreshCache: true })
        });
        if (r.ok) {
          const body = await r.json(), rows = Array.isArray(body) ? body : Array.isArray(body.nfts) ? body.nfts : [];
          for (const raw of rows) {
            if (raw.raw?.error) continue;
            const fresh = sanitizeNftRows({ ownedNfts: [{ ...raw, network }] }, { preferOriginal: true })[0];
            if (fresh && requested.has(fresh.key) && !fresh.spamReasons.some(reason => reason !== 'unverified')) found.set(fresh.key, fresh);
          }
          if (!found.size) metadataError(network, 'empty_or_unusable');
        } else metadataError(network, Number.isInteger(r.status) ? `http_${r.status}` : 'http_error');
      } catch { metadataError(network, 'request_failed'); }
      const live = await readLiveMetadata(batch, { fetchImpl, rpcUrl: `https://${network}.g.alchemy.com/v2/${encodeURIComponent(apiKey)}`, trustedMediaUrl, onError: metadataError });
      for (const item of batch) if (live.has(item.key)) found.set(item.key, { ...(found.get(item.key) || item), ...live.get(item.key) });
      // Optional fallback remains metadata-only and bounded; it cannot mint an
      // inventory entry or alter the existing account's hidden-item preferences.
      for (const item of batch.filter(item => !found.get(item.key)?.imageUrl).slice(0, 4)) {
        const fallback = await openSeaFallback(item);
        if (fallback) found.set(item.key, fallback);
      }
      return found;
    }
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(3, batches.length) }, async () => {
      while (index < batches.length) {
        const batch = batches[index++], checkedAt = new Date(now()).toISOString();
        const pending = fetchBatch(batch);
        const records = batch.map(item => {
          if (metadataCache.size >= 1000) metadataCache.delete(metadataCache.keys().next().value);
          const record = { expires: now() + 5 * 60 * 1000, checkedAt, promise: pending.then(found => found.get(item.key) || null) };
          metadataCache.set(item.key, record);
          return record;
        });
        await pending;
        for (const record of records) if (!await record.promise) record.expires = now() + 30000;
      }
    }));
    for (const item of eligible) {
      const cached = metadataCache.get(item.key);
      const fresh = cached ? await cached.promise : null;
      if (!fresh) { item.metadataStatus = 'unavailable'; continue; }
      item.name = fresh.metadataHasName === false ? item.name : fresh.name || item.name;
      item.metadataUpdatedAt = fresh.metadataUpdatedAt || null;
      item.metadataCheckedAt = cached.checkedAt;
      item.metadataStatus = 'checked';
      if (fresh.metadataSource) item.metadataSource = fresh.metadataSource;
      if (fresh.imageUrl) {
        item.imageUrl = fresh.imageUrl;
        item.imageFallbacks = fresh.imageFallbacks || [];
      }
    }
    return output;
  }

  async function loadNfts(addressValue, pageKey = '', networkFilter = '', { refresh = false } = {}) {
    const address = normalizeEvmAddress(addressValue);
    if (!address) throw new Error('A verified EVM wallet is required.');
    if (!apiKey) return { items: [], nextCursor: null, partial: true, configured: false };
    if (typeof pageKey !== 'string' || pageKey.length > 8192) throw new Error('Invalid inventory cursor.');
    if (networkFilter && !supportedNftNetworks.includes(networkFilter)) throw new Error('Unsupported NFT network.');
    const selectedNetworks = networkFilter ? [networkFilter] : networks;
    let batch = 0;
    if (pageKey.startsWith('batch:')) {
      const match = /^batch:(\d+):([\s\S]*)$/.exec(pageKey);
      if (!match || Number(match[1]) >= Math.ceil(selectedNetworks.length / 15)) throw new Error('Invalid inventory cursor.');
      batch = Number(match[1]); pageKey = match[2];
    }
    const activeNetworks = selectedNetworks.slice(batch * 15, (batch + 1) * 15);
    const payload = await postJson(`https://api.g.alchemy.com/data/v1/${encodeURIComponent(apiKey)}/assets/nfts/by-address`, {
      addresses: [{ address, networks: activeNetworks }],
      withMetadata: true, pageSize: 100, ...(pageKey ? { pageKey } : {}), orderBy: 'transferTime', sortOrder: 'desc'
    });
    const providerCursor = payload.data?.pageKey;
    const nextCursor = providerCursor ? `batch:${batch}:${providerCursor}` : (batch + 1) * 15 < selectedNetworks.length ? `batch:${batch + 1}:` : null;
    return { items: await enrichNfts(sanitizeNftRows(payload), refresh), updatedAt: new Date().toISOString(), nextCursor, partial: Boolean(payload.error), configured: true, networks: selectedNetworks.map(id => ({ id, name: NETWORK_LABELS[id] })) };
  }

  async function loadOwnedNft(addressValue, key) {
    const address = normalizeEvmAddress(addressValue);
    const [network, contract, token, ...extra] = String(key || '').split(':');
    if (!apiKey || !address || extra.length || !supportedNftNetworks.includes(network) || !normalizeEvmAddress(contract)
      || !/^\d{1,78}$/.test(token || '') || BigInt(token) >= 2n ** 256n) return null;
    const host = `https://${network}.g.alchemy.com`;
    const cached = metadataCache.get(key);
    let nft = cached && cached.expires > now() ? await cached.promise : null;
    if (!nft || !['ERC721', 'ERC1155'].includes(nft.tokenType)) {
      const query = new URLSearchParams({ contractAddress: contract, tokenId: token, tokenUriTimeoutInMs: '4000', refreshCache: 'true' });
      const response = await fetchImpl(`${host}/nft/v3/${encodeURIComponent(apiKey)}/getNFTMetadata?${query}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(9000) });
      if (!response.ok) throw new Error('NFT metadata lookup is unavailable.');
      const metadata = await response.json();
      if (metadata.raw?.error) throw new Error('NFT metadata lookup is unavailable.');
      nft = sanitizeNftRows({ ownedNfts: [{ ...metadata, network }] }, { preferOriginal: true }).find(item => item.key === key);
      if (nft && (nft.spamReasons.every(reason => reason === 'unverified') || liveMetadataCollection(nft))) {
        const live = await readLiveMetadata([nft], { fetchImpl, rpcUrl: `${host}/v2/${encodeURIComponent(apiKey)}`, trustedMediaUrl, onError: metadataError });
        if (live.has(key)) nft = { ...nft, ...live.get(key) };
      }
      if (nft) metadataCache.set(key, { promise: Promise.resolve(nft), expires: now() + 5 * 60 * 1000, checkedAt: new Date(now()).toISOString() });
    }
    if (!nft || !['ERC721', 'ERC1155'].includes(nft.tokenType)) return null;
    const tokenWord = BigInt(token).toString(16).padStart(64, '0');
    const callData = nft.tokenType === 'ERC721' ? `0x6352211e${tokenWord}` : `0x00fdd58e${address.slice(2).padStart(64, '0')}${tokenWord}`;
    const proof = await postJson(`${host}/v2/${encodeURIComponent(apiKey)}`, { jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: contract, data: callData }, 'latest'] });
    if (proof.error || !/^0x[\da-f]{64}$/i.test(proof.result || '')) return null;
    const owns = nft.tokenType === 'ERC721' ? proof.result.toLowerCase() === `0x${address.slice(2).padStart(64, '0')}` : BigInt(proof.result) > 0n;
    return owns ? nft : null;
  }

  async function load(addressValue) {
    const address = normalizeEvmAddress(addressValue);
    if (!address) throw new Error('A verified EVM wallet is required.');
    let tokens = [];
    let nfts = [];
    let partial = false;
    if (apiKey) {
      const base = `https://api.g.alchemy.com/data/v1/${encodeURIComponent(apiKey)}/assets`;
      const tokenLoads = [];
      const established = tokenNetworks.filter(network => !['robinhood-mainnet', 'monad-mainnet'].includes(network));
      const tokenBatches = [];
      for (let offset = 0; offset < established.length; offset += 5) tokenBatches.push(established.slice(offset, offset + 5));
      for (const network of tokenNetworks.filter(network => !established.includes(network))) tokenBatches.push([network]);
      for (const batch of tokenBatches) tokenLoads.push(postJson(`${base}/tokens/by-address`, {
          addresses: [{ address, networks: batch }],
          withMetadata: true,
          withPrices: true,
          includeNativeTokens: true,
          includeErc20Tokens: true,
          includeBlockMetadata: false
        }));
      const nftLoads = [];
      for (let offset = 0; offset < networks.length; offset += 15) nftLoads.push(loadNfts(address, `batch:${offset / 15}:`));
      const [tokenResults, nftResults] = await Promise.all([
        Promise.allSettled(tokenLoads),
        Promise.allSettled(nftLoads)
      ]);
      for (const tokenResult of tokenResults) {
        if (tokenResult.status === 'fulfilled') { tokens.push(...sanitizeTokenRows(tokenResult.value, { tripCoin })); partial ||= Boolean(tokenResult.value.error || tokenResult.value.data?.pageKey); }
        else partial = true;
      }
      for (const [index, nftResult] of nftResults.entries()) {
        if (nftResult.status === 'fulfilled') {
          nfts.push(...nftResult.value.items);
          partial ||= nftResult.value.partial || Boolean(nftResult.value.nextCursor && nftResult.value.nextCursor !== `batch:${index + 1}:`);
        } else partial = true;
      }
    } else {
      tokens = await fallbackEthereumBalance(address).catch(() => []);
      partial = true;
    }
    if (apiKey && tokenNetworks.includes('monad-mainnet') && !tokens.some(token => token.network === 'monad-mainnet' && token.native)) {
      try {
        const balance = await postJson(`https://monad-mainnet.g.alchemy.com/v2/${encodeURIComponent(apiKey)}`, { jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'] });
        if (balance.error || !/^0x[\da-f]+$/i.test(balance.result || '')) throw new Error('Monad balance unavailable');
        tokens.push(...sanitizeTokenRows({ data: { tokens: [{ network: 'monad-mainnet', tokenBalance: balance.result }] } }));
      } catch { partial = true; }
    }
    if (apiKey && tokenNetworks.includes(EMO.network) && !tokens.some(token => token.network === EMO.network && token.tokenAddress === EMO.contract)) {
      try {
        const balance = await postJson(`https://monad-mainnet.g.alchemy.com/v2/${encodeURIComponent(apiKey)}`, { jsonrpc: '2.0', id: 2, method: 'eth_call', params: [{ to: EMO.contract, data: '0x70a08231' + address.slice(2).padStart(64, '0') }, 'latest'] });
        if (balance.error || !/^0x[\da-f]{64}$/i.test(balance.result || '')) throw new Error('EMO balance unavailable');
        tokens.push(...sanitizeTokenRows({ data: { tokens: [{ network: EMO.network, tokenAddress: EMO.contract, tokenBalance: balance.result, tokenMetadata: { name: 'Emonad', symbol: 'EMO', decimals: 18 } }] } }));
      } catch { partial = true; }
    }
    tokens = await market.enrich(tokens);
    return {
      address,
      provider: apiKey ? 'alchemy' : 'ethereum-rpc',
      partial,
      tokens,
      nfts,
      tripCoin: tripCoinFromTokens(tokens, tripCoin),
      updatedAt: new Date().toISOString()
    };
  }

  return { configured: Boolean(apiKey || rpcUrl), load, loadNfts, loadOwnedNft };
}

module.exports = {
  DEFAULT_NETWORKS,
  DEFAULT_DISCOVERY_NETWORKS,
  TOKEN_NETWORKS,
  NETWORK_LABELS,
  NEXUS_COMPANION_KEY,
  mergeCryptoProfiles,
  createCryptoProfileClient,
  formatAtomic,
  normalizeEvmAddress,
  sanitizeNftRows,
  sanitizeTokenRows,
  selectedNftAvatar,
  trustedMediaUrl,
  tripCoinFromTokens
};
