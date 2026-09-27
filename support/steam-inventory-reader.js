'use strict';

function createInventoryReader({ fetchImpl = globalThis.fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now } = {}) {
  const pending = new Map();
  let cooldownUntil = 0;
  async function request(steamId, cursor, appId, contextId) {
    if (!/^\d{17}$/.test(String(steamId)) || !/^\d+$/.test(String(appId)) || !/^\d+$/.test(String(contextId)) || (cursor && !/^\d+$/.test(String(cursor)))) throw new Error('Invalid Steam inventory request');
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (now() < cooldownUntil) throw new Error('Steam inventory requests are rate limited; retry after ' + new Date(cooldownUntil).toISOString());
      const params = new URLSearchParams({ l:'english', count:attempt ? '500' : '2000' });
      if (cursor) params.set('start_assetid', cursor);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      let retryDelay = 750 * (attempt + 1);
      try {
        const response = await fetchImpl(`https://steamcommunity.com/inventory/${steamId}/${appId}/${contextId}/?${params}`, {
          signal:controller.signal, headers:{'User-Agent':'IllicitInventory/1.0 (+https://illicit.page)'}
        });
        if (!response.ok) {
          const error = new Error(response.status === 403 ? 'Steam inventory is private or access was denied' : `Steam inventory HTTP ${response.status}`);
          error.retryable = response.status === 429 || response.status >= 500;
          if (response.status === 429) {
            const retry = response.headers?.get('retry-after');
            const seconds = Number(retry) || Math.max(0, (Date.parse(retry) - now()) / 1000) || 900;
            cooldownUntil = Math.max(cooldownUntil, now() + Math.max(60, seconds) * 1000);
            error.retryable = false;
            error.message = 'Steam inventory HTTP 429; retry after ' + new Date(cooldownUntil).toISOString();
          }
          throw error;
        }
        const data = await response.json();
        if (data?.success !== 1 && data?.success !== true) throw new Error('Steam inventory response was unsuccessful');
        if (!Array.isArray(data.assets) && Number(data.total_inventory_count) !== 0) throw new Error('Steam inventory response was incomplete');
        if (data.assets?.length && !Array.isArray(data.descriptions)) throw new Error('Steam inventory descriptions were missing');
        return data;
      } catch (error) {
        lastError = error;
        if (error.retryable === false) throw error;
      } finally { clearTimeout(timeout); }
      if (attempt < 2) await sleep(retryDelay);
    }
    throw lastError;
  }
  function page(steamId, cursor = null, appId = '753', contextId = '6') {
    const key = [steamId,appId,contextId,cursor || ''].join(':');
    if (!pending.has(key)) pending.set(key, request(steamId,cursor,appId,contextId).finally(() => pending.delete(key)));
    return pending.get(key);
  }
  return { page };
}

function nextInventoryCursor(data, visited) {
  const more = [1,true,'1'].includes(data.more_items);
  if (!more) return null;
  const cursor = String(data.last_assetid || '');
  if (!data.assets?.length || !/^\d+$/.test(cursor) || visited.has(cursor)) throw new Error('Steam inventory pagination was incomplete; keeping the previous count');
  visited.add(cursor);
  return cursor;
}

module.exports = { createInventoryReader, nextInventoryCursor };
