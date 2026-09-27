'use strict';
const { assetLabel, nftSpamReasons, reviewedCollection } = require('./asset-safety');

function solanaAddress(value) {
  const address = String(value || '').trim();
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) ? address : null;
}

async function loadSolanaInventory(owner, cursor = '1', apiKey = '', fetchImpl = global.fetch) {
  if (!solanaAddress(owner) || !/^[1-9]\d{0,3}$/.test(String(cursor))) throw new Error('Enter a valid Solana address and page.');
  if (!apiKey) return { items: [], configured: false, watchOnly: true, nextCursor: null };
  const response = await fetchImpl(`https://solana-mainnet.g.alchemy.com/v2/${encodeURIComponent(apiKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(9000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAssetsByOwner', params: { ownerAddress: owner, page: Number(cursor), limit: 100, sortBy: { sortBy: 'created', sortDirection: 'desc' }, options: { showUnverifiedCollections: true, showFungible: false, showZeroBalance: false } } })
  });
  const payload = await response.json();
  if (!response.ok || payload.error || !Array.isArray(payload.result?.items)) throw new Error('Solana NFT provider is unavailable.');
  const rows = payload.result.items;
  const items = rows.filter(item => solanaAddress(item.id) && item.ownership?.owner === owner && !item.burnt
    && ['V1_NFT', 'ProgrammableNFT', 'MplCoreAsset'].includes(item.interface)).map(item => {
    const spamReasons = nftSpamReasons(item);
    const collection = item.grouping?.find(group => group.group_key === 'collection')?.group_value;
    if (!reviewedCollection(item, 'solana-mainnet', collection)) spamReasons.push('unverified');
    let imageUrl = null;
    try {
      const image = new URL(item.content?.links?.image || '');
      if (image.protocol === 'https:' && ['arweave.net', 'ipfs.io', 'nft-cdn.alchemy.com'].includes(image.hostname) && !image.username && !image.password) imageUrl = image.href;
    } catch {}
    return { key: `solana:${item.id}`, defaultHidden: spamReasons.length > 0, spamReasons, assetId: item.id, name: assetLabel(item.content?.metadata?.name), network: 'solana-mainnet', networkLabel: 'Solana', imageUrl, marketplaceUrl: `https://solscan.io/token/${item.id}`, marketplaceLabel: 'View on Solscan', verifiedWalletOwner: false, onSiteTradable: false, cosmetic: null };
  });
  return { account: owner, items, watchOnly: true, configured: true, partial: false, nextCursor: rows.length === 100 && Number(cursor) < 9999 ? String(Number(cursor) + 1) : null };
}

module.exports = { solanaAddress, loadSolanaInventory };
