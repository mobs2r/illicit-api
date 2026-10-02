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
      nameColor: /^[a-f\d]{6}$/i.test(item.name_color || '') ? `#${item.name_color}` : null,
      tags: (Array.isArray(item.tags) ? item.tags : []).slice(0, 40).map(tag => ({
        category: String(tag.category || '').slice(0, 80), categoryName: String(tag.localized_category_name || tag.category || '').slice(0, 80),
        value: String(tag.internal_name || '').slice(0, 100), name: String(tag.localized_tag_name || tag.name || '').slice(0, 100)
      })).filter(tag => tag.category && tag.value),
      inspectUrl: steamInspectUrl(item, { steamId, appId, assetId: id }),
      tradable: Number(item.tradable) === 1, marketable: Number(item.marketable) === 1,
      onSiteTradable: false,
      inventoryUrl: `https://steamcommunity.com/profiles/${steamId}/inventory/#${appId}_${contextId}_${id}`,
      marketUrl: Number(item.marketable) === 1 && item.market_hash_name
        ? `https://steamcommunity.com/market/listings/${appId}/${encodeURIComponent(item.market_hash_name)}` : null
    };
  }).filter(Boolean);
  return { items, nextCursor: payload.more_items && /^\d+$/.test(String(payload.last_assetid)) ? String(payload.last_assetid) : null, total: Number(payload.total_inventory_count) || items.length };
}

function steamInspectUrl(item, { steamId, appId, assetId }) {
  if (String(appId) !== '730' || !/^\d{17}$/.test(String(steamId)) || !/^\d+$/.test(String(assetId))) return null;
  for (const action of [...(Array.isArray(item.actions) ? item.actions : []), ...(Array.isArray(item.owner_actions) ? item.owner_actions : [])]) {
    const link = String(action.link || '').replaceAll('%owner_steamid%', steamId).replaceAll('%assetid%', assetId);
    // Only Valve's CS2 preview command; never forward arbitrary Steam launch arguments.
    if (/^steam:\/\/rungame\/730\/\d{1,20}\/(?:\+|%2B)csgo_econ_action_preview(?:%20| )S\d{17}A\d{1,20}D\d{1,20}$/i.test(link)) return link;
  }
  return null;
}

function steamInventoryApps(html) {
  // Steam embeds JSON here. Parse data only, never execute the remote page.
  const marker = /(?:var\s+)?g_rgAppContextData\s*=\s*/g.exec(html);
  if (!marker) throw new Error('Steam inventory list is unavailable.');
  const start = marker.index + marker[0].length;
  let depth = 0, quoted = false, escaped = false, end = -1;
  if (html[start] !== '{') throw new Error('Invalid Steam inventory list.');
  for (let i = start; i < html.length; i++) {
    const char = html[i];
    if (quoted) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quoted = false; }
    else if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) { end = i + 1; break; }
  }
  if (end < 0) throw new Error('Incomplete Steam inventory list.');
  return Object.values(JSON.parse(html.slice(start, end))).slice(0, 2000).flatMap(app => {
    const appId = String(app.appid || '');
    if (!/^[1-9]\d{0,9}$/.test(appId) || app.owner_only) return [];
    const contexts = Object.values(app.rgContexts || {}).filter(context => !context.owner_only && !context.hide_context && /^[1-9]\d{0,19}$/.test(String(context.id))).map(context => ({ id: String(context.id), name: String(context.name || 'Inventory').slice(0, 100), count: Math.max(0, Number(context.asset_count) || 0) }));
    if (!contexts.length) return [];
    let icon = null;
    try { const url = new URL(app.icon); if (url.protocol === 'https:' && /^(?:shared|cdn|community)\.(?:fastly|akamai|cloudflare)\.steamstatic\.com$/.test(url.hostname) && !url.username && !url.password) icon = url.href; } catch {}
    return [{ appId, name: String(app.name || `App ${appId}`).slice(0, 120), icon, count: contexts.reduce((sum, context) => sum + context.count, 0), contexts }];
  }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

async function fetchSteamInventoryApps(steamId, fetchImpl = globalThis.fetch) {
  if (!/^\d{17}$/.test(String(steamId))) throw new Error('Invalid Steam account.');
  let url = `https://steamcommunity.com/profiles/${steamId}/inventory/?l=english`;
  let response;
  const signal = AbortSignal.timeout(12000);
  for (let redirects = 0; redirects < 4; redirects++) {
    response = await fetchImpl(url, { signal, redirect: 'manual', headers: { 'User-Agent': 'IllicitInventory/1.0 (+https://illicit.page)' } });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const target = new URL(response.headers.get('location'), url);
    await response.body?.cancel?.();
    if (target.origin !== 'https://steamcommunity.com' || target.username || target.password || !/^\/(?:id|profiles)\/[^/]+\/inventory\/?$/.test(target.pathname)) throw new Error('Unexpected Steam redirect.');
    url = target.href;
  }
  if (!response.ok) throw new Error('Steam inventory list is unavailable.');
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('Steam inventory list is too large.');
    chunks.push(chunk);
  }
  return steamInventoryApps(Buffer.concat(chunks).toString('utf8'));
}

module.exports = { WALLET_APPS, walletApp, steamInventoryParams, steamInventoryPage, steamInspectUrl, steamInventoryApps, fetchSteamInventoryApps };
