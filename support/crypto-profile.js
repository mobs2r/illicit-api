'use strict';

const DEFAULT_NETWORKS = Object.freeze([
  'eth-mainnet',
  'base-mainnet',
  'matic-mainnet',
  'arb-mainnet',
  'opt-mainnet'
]);

const NETWORK_LABELS = Object.freeze({
  'eth-mainnet': 'Ethereum',
  'base-mainnet': 'Base',
  'matic-mainnet': 'Polygon',
  'arb-mainnet': 'Arbitrum',
  'opt-mainnet': 'Optimism'
});

const TRUSTED_MEDIA_HOSTS = new Set([
  'nft-cdn.alchemy.com',
  'res.cloudinary.com',
  'static.alchemyapi.io',
  'i.seadn.io'
]);

function normalizeEvmAddress(value) {
  const address = String(value || '').trim();
  return /^0x[0-9a-fA-F]{40}$/.test(address) ? address.toLowerCase() : null;
}

function normalizeNetwork(value) {
  const network = String(value || '').trim().toLowerCase();
  return DEFAULT_NETWORKS.includes(network) ? network : null;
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
    if (url.protocol !== 'https:' || !TRUSTED_MEDIA_HOSTS.has(url.hostname.toLowerCase())) return null;
    url.username = '';
    url.password = '';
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
    nft.contract?.openSeaMetadata?.imageUrl,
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
    if (!network || atomic === '0') return [];
    const isTripCoin = Boolean(tripContract && network === tripNetwork && tokenAddress === tripContract);
    const metadataDecimals = Number(row?.tokenMetadata?.decimals);
    const decimals = Math.max(0, Math.min(36,
      Number.isInteger(metadataDecimals) && metadataDecimals >= 0
        ? metadataDecimals
        : isTripCoin ? Number(options.tripCoin?.decimals) || 18 : 0
    ));
    const balance = formatAtomic(atomic, decimals);
    const symbol = String(row?.tokenMetadata?.symbol || (tokenAddress ? 'TOKEN' : network === 'matic-mainnet' ? 'POL' : 'ETH')).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 16) || 'TOKEN';
    const price = Number((Array.isArray(row?.tokenPrices) ? row.tokenPrices : []).find(item => String(item?.currency).toLowerCase() === 'usd')?.value);
    const balanceNumber = Number(balance);
    const usdValue = Number.isFinite(price) && Number.isFinite(balanceNumber)
      ? Number((price * balanceNumber).toFixed(2))
      : null;
    return [{
      network,
      networkLabel: NETWORK_LABELS[network] || network,
      tokenAddress,
      name: String(row?.tokenMetadata?.name || symbol).slice(0, 80),
      symbol,
      balance,
      usdValue,
      native: !tokenAddress,
      isTripCoin
    }];
  }).sort((left, right) => Number(right.usdValue || 0) - Number(left.usdValue || 0)).slice(0, 30);
}

function sanitizeNftRows(payload) {
  const rows = Array.isArray(payload?.data?.ownedNfts)
    ? payload.data.ownedNfts
    : Array.isArray(payload?.ownedNfts) ? payload.ownedNfts : [];
  const unique = new Set();
  return rows.flatMap(row => {
    const network = normalizeNetwork(row?.network || 'eth-mainnet');
    const contractAddress = normalizeEvmAddress(row?.contract?.address || row?.contractAddress);
    const tokenId = String(row?.tokenId || row?.token_id || '').trim().slice(0, 160);
    const spam = row?.contract?.isSpam === true
      || row?.isSpam === true
      || (Array.isArray(row?.contract?.spamClassifications) && row.contract.spamClassifications.length > 0)
      || (Array.isArray(row?.spamInfo?.classifications) && row.spamInfo.classifications.length > 0);
    if (!network || !contractAddress || !tokenId || spam) return [];
    const key = `${network}:${contractAddress}:${tokenId}`;
    if (unique.has(key)) return [];
    unique.add(key);
    return [{
      key,
      network,
      networkLabel: NETWORK_LABELS[network] || network,
      contractAddress,
      tokenId,
      tokenType: String(row?.tokenType || row?.contract?.tokenType || '').slice(0, 20),
      collection: String(row?.contract?.name || row?.contract?.openSeaMetadata?.collectionName || 'NFT').replace(/[<>]/g, '').slice(0, 100),
      name: String(row?.name || `Token #${tokenId}`).replace(/[<>]/g, '').slice(0, 120),
      imageUrl: firstMediaUrl(row)
    }];
  }).slice(0, 48);
}

function selectedNftAvatar(nfts, key) {
  const selected = (Array.isArray(nfts) ? nfts : []).find(item => item.key === String(key || ''));
  return selected?.imageUrl ? { ...selected } : null;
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

function createCryptoProfileClient(options = {}) {
  const fetchImpl = options.fetchImpl || global.fetch;
  const apiKey = String(options.alchemyApiKey || '').trim();
  const rpcUrl = String(options.ethereumRpcUrl || '').trim();
  const networks = (Array.isArray(options.networks) ? options.networks : DEFAULT_NETWORKS).map(normalizeNetwork).filter(Boolean);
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
    return [{ network: 'eth-mainnet', networkLabel: 'Ethereum', tokenAddress: null, name: 'Ethereum', symbol: 'ETH', balance: formatAtomic(atomic, 18), usdValue: null, native: true, isTripCoin: false }];
  }

  async function load(addressValue) {
    const address = normalizeEvmAddress(addressValue);
    if (!address) throw new Error('A verified EVM wallet is required.');
    let tokens = [];
    let nfts = [];
    let partial = false;
    if (apiKey) {
      const base = `https://api.g.alchemy.com/data/v1/${encodeURIComponent(apiKey)}/assets`;
      const [tokenResult, nftResult] = await Promise.allSettled([
        postJson(`${base}/tokens/by-address`, {
          addresses: [{ address, networks }],
          withMetadata: true,
          withPrices: true,
          includeNativeTokens: true,
          includeErc20Tokens: true,
          includeBlockMetadata: false
        }),
        postJson(`${base}/nfts/by-address`, {
          addresses: [{ address, networks, excludeFilters: ['SPAM'], spamConfidenceLevel: 'MEDIUM' }],
          withMetadata: true,
          pageSize: 48,
          orderBy: 'transferTime',
          sortOrder: 'desc'
        })
      ]);
      if (tokenResult.status === 'fulfilled') tokens = sanitizeTokenRows(tokenResult.value, { tripCoin });
      else partial = true;
      if (nftResult.status === 'fulfilled') nfts = sanitizeNftRows(nftResult.value);
      else partial = true;
    } else {
      tokens = await fallbackEthereumBalance(address).catch(() => []);
      partial = true;
    }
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

  return { configured: Boolean(apiKey || rpcUrl), load };
}

module.exports = {
  DEFAULT_NETWORKS,
  createCryptoProfileClient,
  formatAtomic,
  normalizeEvmAddress,
  sanitizeNftRows,
  sanitizeTokenRows,
  selectedNftAvatar,
  trustedMediaUrl,
  tripCoinFromTokens
};
