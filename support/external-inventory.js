'use strict';

const WALLET_APPS = Object.freeze({
  robinhood: { name: 'Robinhood Wallet', domain: 'robinhood.com' },
  metamask: { name: 'MetaMask', domain: 'metamask.io' },
  phantom: { name: 'Phantom', domain: 'phantom.com' },
  rainbow: { name: 'Rainbow', domain: 'rainbow.me' },
  rabby: { name: 'Rabby', domain: 'rabby.io' },
  trust: { name: 'Trust Wallet', domain: 'trustwallet.com' },
  coinbase: { name: 'Coinbase Wallet', domain: 'coinbase.com' },
  ledger: { name: 'Ledger', domain: 'ledger.com' },
  walletconnect: { name: 'WalletConnect', domain: 'walletconnect.com' }
});

function walletApp(value) {
  const key = String(value || '').toLowerCase();
  return Object.hasOwn(WALLET_APPS, key) ? key : 'walletconnect';
}

function steamInventoryParams(query = {}) {
  const appId = String(query.appId || '730');
  const contextId = String(query.contextId || '2');
  const cursor = query.cursor ? String(query.cursor) : null;
  if (!/^[1-9]\d{0,9}$/.test(appId) || !/^[1-9]\d{0,19}$/.test(contextId)
    || (cursor && !/^\d{1,20}$/.test(cursor))) throw new Error('Enter a valid Steam app and inventory context.');
  return { appId, contextId, cursor };
}

function steamInventoryPage(payload, { steamId, appId, contextId }) {
  const descriptions = new Map((payload.descriptions || []).map(item => [`${item.classid}:${item.instanceid || '0'}`, item]));
  const items = (payload.assets || []).map(asset => {
    const item = descriptions.get(`${asset.classid}:${asset.instanceid || '0'}`) || {};
    const id = String(asset.assetid || '');
    if (!/^\d+$/.test(id)) return null;
    const icon = /^[A-Za-z0-9_\/-]+$/.test(item.icon_url || '') ? `https://community.akamai.steamstatic.com/economy/image/${item.icon_url}/256fx256f` : null;
    return {
      key: `steam:${steamId}:${appId}:${contextId}:${id}`, source: 'steam', assetId: id,
      appId, contextId, name: String(item.market_name || item.name || 'Steam item').slice(0, 200),
      type: String(item.type || '').slice(0, 160), quantity: String(asset.amount || '1'), imageUrl: icon,
      tradable: Number(item.tradable) === 1, marketable: Number(item.marketable) === 1,
      onSiteTradable: false,
      inventoryUrl: `https://steamcommunity.com/profiles/${steamId}/inventory/#${appId}_${contextId}_${id}`,
      marketUrl: Number(item.marketable) === 1 && item.market_hash_name
        ? `https://steamcommunity.com/market/listings/${appId}/${encodeURIComponent(item.market_hash_name)}` : null
    };
  }).filter(Boolean);
  return { items, nextCursor: payload.more_items && /^\d+$/.test(String(payload.last_assetid)) ? String(payload.last_assetid) : null, total: Number(payload.total_inventory_count) || items.length };
}

module.exports = { WALLET_APPS, walletApp, steamInventoryParams, steamInventoryPage };
