'use strict';
const { assetLabel, nftSpamReasons, reviewedCollection } = require('./asset-safety');

function waxAccount(value) {
  const account = String(value || '').trim().toLowerCase();
  return /^[a-z1-5][a-z1-5.]{0,11}$/.test(account) ? account : null;
}

function waxAsset(item, account) {
  const id = String(item?.asset_id || '');
  if (!/^\d{1,20}$/.test(id) || item.owner !== account || item.burned_at_block) return null;
  const spamReasons = nftSpamReasons(item);
  if (!reviewedCollection(item, 'wax-mainnet', item.collection?.collection_name)) spamReasons.push('unverified');
  const media = String(item.data?.img || '');
  const imageUrl = /^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z2-7]{20,120})(?:\/[\w.-]+)*$/.test(media) ? `https://ipfs.io/ipfs/${media}` : null;
  return {
    key: `wax:atomicassets:${id}`, assetId: id, network: 'wax-mainnet', networkLabel: 'WAX',
    defaultHidden: spamReasons.length > 0, spamReasons,
    collection: String(item.collection?.collection_name || '').slice(0, 100),
    name: assetLabel(item.data?.name, `WAX asset #${id}`), imageUrl,
    marketplaceUrl: `https://wax.atomichub.io/explorer/asset/wax-mainnet/${id}`,
    marketplaceLabel: 'View on AtomicHub', onSiteTradable: false, verifiedWalletOwner: false,
    cosmetic: null
  };
}

async function loadWaxInventory(accountValue, cursor = '1', fetchImpl = global.fetch) {
  const account = waxAccount(accountValue);
  if (!account || !/^[1-9]\d{0,3}$/.test(String(cursor))) throw new Error('Enter a valid WAX account name and page.');
  const query = new URLSearchParams({ owner: account, page: String(cursor), limit: '100', order: 'desc', sort: 'asset_id', burned: 'false' });
  const response = await fetchImpl(`https://wax.api.atomicassets.io/atomicassets/v1/assets?${query}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(9000) });
  if (!response.ok) throw new Error('WAX inventory provider is unavailable.');
  const payload = await response.json();
  if (payload.success !== true || !Array.isArray(payload.data)) throw new Error('WAX inventory response was invalid.');
  return { account, watchOnly: true, items: payload.data.map(item => waxAsset(item, account)).filter(Boolean), nextCursor: payload.data.length === 100 && Number(cursor) < 9999 ? String(Number(cursor) + 1) : null, partial: false };
}

module.exports = { waxAccount, waxAsset, loadWaxInventory };
