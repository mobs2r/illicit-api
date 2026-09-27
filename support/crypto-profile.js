'use strict';
const { assetLabel, collectionMetadata, nftSpamReasons, reviewedCollection, safeAssetLink } = require('./asset-safety');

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

const TRUSTED_MEDIA_HOSTS = new Set([
  'nft-cdn.alchemy.com',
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
  const fraction = (absolute % scale).toString().padStart(places, '0').replace(/0+$/, '').slice(0, 8);
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

function hexToAtomic(value) {
  const raw = String(value || '0').trim();
  try { return BigInt(raw.startsWith('0x') ? raw : raw || '0').toString(); } catch { return '0'; }
}

function trustedMediaUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !TRUSTED_MEDIA_HOSTS.has(url.hostname.toLowerCase())) return null;
    return url.toString().slice(0, 1200);
  } catch {
    return null;
  }
}

function firstMediaUrl(nft = {}) {
  const candidates = [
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
  for (const candidate of candidates) {
    const safe = trustedMediaUrl(candidate);
    if (safe) return safe;
  }
  return null;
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
    const metadataDecimals = Number(row?.tokenMetadata?.decimals);
    const decimals = Math.max(0, Math.min(36,
      Number.isInteger(metadataDecimals) && metadataDecimals >= 0
        ? metadataDecimals
        : !tokenAddress ? 18 : isTripCoin ? Number(options.tripCoin?.decimals) || 18 : 0
    ));
    const balance = formatAtomic(atomic, decimals);
    const symbol = String(row?.tokenMetadata?.symbol || (tokenAddress ? 'TOKEN' : ({ 'matic-mainnet': 'POL', 'avax-mainnet': 'AVAX', 'apechain-mainnet': 'APE', 'rootstock-mainnet': 'RBTC', 'lens-mainnet': 'GHO', 'monad-mainnet': 'MON' }[network] || 'ETH'))).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 16) || 'TOKEN';
    const priceRow = (Array.isArray(row?.tokenPrices) ? row.tokenPrices : []).find(item => String(item?.currency).toLowerCase() === 'usd');
    const price = Number(priceRow?.value);
    const spamReasons = nftSpamReasons(row);
    if (row?.tokenMetadata?.isSpam === true) spamReasons.push('provider');
    if (tokenAddress && !isTripCoin && !(Number.isFinite(price) && price > 0)) spamReasons.push('unpriced');
    const balanceNumber = Number(balance);
    const usdValue = Number.isFinite(price) && price > 0 && Number.isFinite(balanceNumber)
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
      usdValue,
      priceUsd: Number.isFinite(price) && price > 0 ? price : null,
      priceUpdatedAt: priceRow?.lastUpdatedAt || null,
      imageUrl: trustedMediaUrl(row?.tokenMetadata?.logo) || (!tokenAddress && symbol === 'ETH' ? 'https://static.alchemyapi.io/images/assets/1027.png' : null),
      change24h: null,
      explorerUrl: tokenAddress ? `${EXPLORERS[network] || 'https://blockscan.com'}/address/${tokenAddress}` : null,
      native: !tokenAddress,
      isTripCoin
    }];
  }).sort((left, right) => Number(left.defaultHidden) - Number(right.defaultHidden) || Number(right.usdValue || 0) - Number(left.usdValue || 0)).slice(0, 500);
}

function sanitizeNftRows(payload) {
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
      name: assetLabel(row?.name, `Token #${tokenId}`),
      imageUrl: firstMediaUrl(row),
      collectionVerified,
      websiteUrl: collectionVerified && !spamReasons.length ? safeAssetLink(collectionMetadata(row).externalUrl) : null,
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
  const rpcUrl = String(options.ethereumRpcUrl || '').trim();
  const market = require('./token-market').createTokenMarket({apiKey,fetchImpl,now:options.now || Date.now});
  const tokenNetworks = [...new Set((Array.isArray(options.networks) ? options.networks : TOKEN_NETWORKS).map(normalizeNetwork).filter(Boolean))];
  const networks = tokenNetworks.filter(network => DEFAULT_NETWORKS.includes(network));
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

  async function loadNfts(addressValue, pageKey = '', networkFilter = '') {
    const address = normalizeEvmAddress(addressValue);
    if (!address) throw new Error('A verified EVM wallet is required.');
    if (!apiKey) return { items: [], nextCursor: null, partial: true, configured: false };
    if (typeof pageKey !== 'string' || pageKey.length > 8192) throw new Error('Invalid inventory cursor.');
    if (networkFilter && !networks.includes(networkFilter)) throw new Error('Unsupported NFT network.');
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
    return { items: sanitizeNftRows(payload), nextCursor, partial: Boolean(payload.error), configured: true, networks: selectedNetworks.map(id => ({ id, name: NETWORK_LABELS[id] })) };
  }

  async function loadOwnedNft(addressValue, key) {
    const address = normalizeEvmAddress(addressValue);
    const [network, contract, token, ...extra] = String(key || '').split(':');
    if (!apiKey || !address || extra.length || !networks.includes(network) || !normalizeEvmAddress(contract)
      || !/^\d{1,78}$/.test(token || '') || BigInt(token) >= 2n ** 256n) return null;
    const host = `https://${network}.g.alchemy.com`;
    const query = new URLSearchParams({ contractAddress: contract, tokenId: token, tokenUriTimeoutInMs: '1000' });
    const response = await fetchImpl(`${host}/nft/v3/${encodeURIComponent(apiKey)}/getNFTMetadata?${query}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(9000) });
    if (!response.ok) throw new Error('NFT metadata lookup is unavailable.');
    const metadata = await response.json();
    const nft = sanitizeNftRows({ ownedNfts: [{ ...metadata, network }] }).find(item => item.key === key);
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
