'use strict';
// Public metadata only. No account credentials, packages, downloads or ownership.
const fs = require('node:fs/promises');
const path = require('node:path');
const SEARCH = 'https://emerald.xboxservices.com/xboxcomfd/search/';
const DISPLAY = 'https://displaycatalog.mp.microsoft.com/v7.0/products';
const REQUIRED = { C2N2L6MHMV34: 'cod3', C1K9426124PR: 'cod4', C4P9QWXCHKNJ: 'waw', BVMGCSX6XPC9: 'black-ops', BXZLCHZT8NDF: 'mw3' };
const TERMS = ['call of duty', 'black ops', 'modern warfare', 'warzone'];
const PUBLISHER = /^Activision(?: Publishing)?(?: Inc\.?)?$/i;
const ID = /^[A-Z0-9]{12}$/;
async function json(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error(`Catalog HTTP ${response.status}: ${new URL(url).pathname}`);
  return response.json();
}
async function search(term, channel, market, summaries) {
  let continuation, pages = 0; const seen = new Set();
  do {
    const data = await json(`${SEARCH}${channel}?locale=en-${market}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MS-API-Version': '1.1', 'MS-CV': 'Q29kQ2l0eUNhdGFsb2cAAA.0' },
      body: JSON.stringify({ Query: term, ChannelId: channel, ReturnFilters: false,
        ChannelKeyToBeUsedInResponse: 'COD', ...(continuation ? { EncodedCT: continuation } : {}) })
    });
    const result = data.channels?.COD;
    if (!result) throw Error('Invalid catalog search response');
    for (const product of data.productSummaries || []) {
      if (ID.test(product.productId) && PUBLISHER.test(product.publisherName || '')
          && /call of duty|warzone/i.test(product.title || '')) summaries.set(product.productId, product);
    }
    continuation = result.encodedCT;
    if (++pages > 60 || (continuation && seen.has(continuation))) throw Error('Catalog pagination did not terminate');
    if (continuation) seen.add(continuation);
  } while (continuation);
  return { term, channel, market, pages };
}
async function refresh() {
  const summaries = new Map(), scans = [], failures = [], related = new Set(Object.keys(REQUIRED));
  // Public storefront search is fuzzy. Publisher + title checks are mandatory;
  // a second market and title-specific searches recover regional/low-ranked IDs.
  for (const market of ['US', 'CA']) for (const term of TERMS) for (const channel of ['games', 'addons']) {
    try { scans.push(await search(term, channel, market, summaries)); }
    catch (error) { failures.push({ term, channel, market, error: error.message }); }
    console.error(`Search ${market}/${channel}/${term}: ${summaries.size} candidates`);
  }
  const seeds = [...summaries.values()].filter(p => p.productKind === 'Game');
  // Storefront parent relationships recover DLC whose names omit the franchise.
  let seedIndex = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (seedIndex < seeds.length) {
      const seed = seeds[seedIndex++];
      try {
        const url = `https://www.xbox.com/en-US/games/store/_/${seed.productId}`;
        const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
        if (!response.ok) throw Error(`HTTP ${response.status}`);
        const html = await response.text();
        const match = html.match(/window\.__PRELOADED_STATE__ = (.*);/);
        if (!match) throw Error('No public storefront data');
        const core = JSON.parse(match[1]).core2;
        const channel = core?.channels?.channelData?.[`PRODUCTADDONS_${seed.productId}`]?.data;
        for (const product of channel?.products || []) if (ID.test(product.productId)) related.add(product.productId);
        for (const holder of Object.values(core?.products?.productSummaries || {})) {
          const product = holder?.data;
          if (product && ID.test(product.productId) && PUBLISHER.test(product.publisherName || '')
              && (/call of duty|warzone/i.test(product.title || '') || related.has(product.productId))) summaries.set(product.productId, product);
        }
        if (channel && channel.totalItems > (channel.products || []).length) failures.push({ parent: seed.productId, error: 'Add-on channel is truncated; search also scanned' });
      } catch (error) { failures.push({ parent: seed.productId, error: error.message }); }
    }
  }));
  const ids = [...new Set([...summaries.keys(), ...related])].sort(), products = [], rejected = [];
  const queue = Array.from({ length: Math.ceil(ids.length / 15) }, (_, i) => ids.slice(i * 15, i * 15 + 15));
  let batchIndex = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (batchIndex < queue.length) {
      const batch = queue[batchIndex++];
      const url = `${DISPLAY}?bigIds=${batch.join(',')}&market=US&languages=en-US&fieldsTemplate=Details`;
      const data = await json(url);
      for (const product of data.Products || []) {
        const loc = product.LocalizedProperties?.[0], id = product.ProductId;
        if (!ID.test(id) || !PUBLISHER.test(loc?.PublisherName || '')
            || (!/call of duty|warzone/i.test(loc?.ProductTitle || '') && !related.has(id))) continue;
        const skuIds = [...new Set((product.DisplaySkuAvailabilities || []).filter(({ Sku }) =>
          Sku?.Properties?.IsTrial === false && Sku.SkuType !== 'trial' && /^[A-Z0-9]{4}$/.test(Sku.SkuId))
          .map(({ Sku }) => Sku.SkuId))].sort();
        const summary = summaries.get(id);
        const platforms = summary?.availableOn || [...new Set((product.DisplaySkuAvailabilities || [])
          .flatMap(s => s.Sku?.Properties?.Packages || []).flatMap(p => p.PlatformDependencies || []).map(p => p.PlatformName))];
        if (!skuIds.length || product.Properties?.IsDemo === true || !['Game', 'Durable', 'Consumable', 'UnmanagedConsumable'].includes(product.ProductKind)) {
          rejected.push({ productId: id, reason: 'No supported non-trial SKU' }); continue;
        }
        products.push({ productId: id, name: loc.ProductTitle, kind: product.ProductKind, skuIds, platforms,
          ...(REQUIRED[id] ? { requiredTitle: REQUIRED[id] } : {}),
          source: `${DISPLAY}/${id}?market=US&languages=en-US&fieldsTemplate=Details` });
      }
      console.error(`Verified batch ${batchIndex}/${queue.length}: ${products.length} products`);
    }
  }));
  for (const [id, title] of Object.entries(REQUIRED)) if (!products.some(p => p.productId === id && p.requiredTitle === title)) throw Error(`Required title missing: ${title}`);
  products.sort((a, b) => a.productId.localeCompare(b.productId));
  const catalog = { schema: 1, generatedAt: new Date().toISOString(), markets: ['US', 'CA'],
    scope: 'Public Microsoft Store CoD games, editions and add-ons; Xbox console and Microsoft PC. Not a complete archive of delisted or all regional listings.',
    visibilityConfirmed: false, scans, coverageWarnings: failures, excluded: rejected, products };
  const target = path.join(__dirname, 'codcity-xbox-catalog.json');
  // Generated public metadata; never stores prices, descriptions, assets or tokens.
  await fs.writeFile(target, JSON.stringify(catalog, null, 2) + '\n');
  console.error(JSON.stringify({ products: products.length, skus: products.reduce((n, p) => n + p.skuIds.length, 0), warnings: failures.length, target }));
}
if (require.main === module) refresh().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { search, refresh };
