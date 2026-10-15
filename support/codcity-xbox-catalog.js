'use strict';
const REQUIRED_PRODUCTS = Object.freeze({ C2N2L6MHMV34: 'cod3', C1K9426124PR: 'cod4', C4P9QWXCHKNJ: 'waw', BVMGCSX6XPC9: 'black-ops', BXZLCHZT8NDF: 'mw3' });
const KINDS = new Set(['Game', 'Durable', 'Consumable', 'UnmanagedConsumable']);
const fail = () => { throw new Error('Invalid Xbox catalog'); };
function validateCatalog(value) {
  if (value?.schema !== 1 || !Array.isArray(value.products) || !value.products.length || value.products.length > 3000) fail();
  const ids = new Set();
  const products = value.products.map(product => {
    if (!/^[A-Z0-9]{12}$/.test(product?.productId || '') || ids.has(product.productId)
        || !KINDS.has(product.kind) || typeof product.name !== 'string' || !product.name.trim() || product.name.length > 240
        || !Array.isArray(product.skuIds) || !product.skuIds.length || product.skuIds.length > 100
        || product.skuIds.some(id => !/^[A-Z0-9]{4}$/.test(id)) || new Set(product.skuIds).size !== product.skuIds.length) fail();
    ids.add(product.productId);
    // Access-policy bindings are code-owned, not supplied by a catalog/editor.
    const requiredTitle = REQUIRED_PRODUCTS[product.productId];
    if (product.requiredTitle && (product.requiredTitle !== requiredTitle || product.kind !== 'Game')) fail();
    return { productId: product.productId, name: product.name, kind: product.kind, skuIds: [...product.skuIds],
      platforms: (product.platforms || []).filter(p => typeof p === 'string' && /^[A-Za-z0-9.|_-]{1,40}$/.test(p)).slice(0,12),
      ...(requiredTitle && product.kind === 'Game' ? { requiredTitle } : {}) };
  });
  return { generatedAt: Number.isFinite(Date.parse(value.generatedAt)) ? value.generatedAt : null,
    markets: (value.markets || []).filter(m => /^[A-Z]{2}$/.test(m)).slice(0,10), products };
}
function requiredMap(catalog) {
  return Object.fromEntries(catalog.products.filter(p => p.requiredTitle).map(p => [p.requiredTitle,
    p.skuIds.map(skuId => ({ productId: p.productId, skuId, platform: 'Xbox', visibilityConfirmed: false }))]));
}
function entitlementStatus(items, productId, skuId, kind, now, confirmed = false) {
  const matches = items.filter(item => item?.productId === productId && item.skuId === skuId);
  if (matches.some(item => ['Revoked','Banned','Suspended'].includes(item.status))) return { status: 'not-found', expiresAt: 0 };
  const valid = matches.filter(item => item.status === 'Active' && item.productKind === kind
    && Number.isFinite(Date.parse(item.startDate)) && Date.parse(item.startDate) <= now
    && Number.isFinite(Date.parse(item.endDate)) && Date.parse(item.endDate) > now
    && item.trialData?.isTrial === false && item.trialData?.isInTrialPeriod === false
    && (!['Consumable','UnmanagedConsumable'].includes(kind) || (Number.isSafeInteger(item.quantity) && item.quantity > 0)));
  return valid.length ? { status: 'verified', expiresAt: Math.max(...valid.map(item => Date.parse(item.endDate))) }
    : { status: confirmed || matches.length ? 'not-found' : 'unconfirmed', expiresAt: 0 };
}
function catalogSummary(catalog, results, now, tokenExpiry) {
  const entries = catalog.products.map(product => {
    const skus = product.skuIds.map(skuId => {
      const result = results.get(`${product.productId}:${skuId}`);
      const claim = result?.items ? entitlementStatus(result.items, product.productId, skuId, product.kind, now) : { status: result?.error || 'service-unavailable', expiresAt: 0 };
      return { skuId, status: claim.status, expiresAt: claim.status === 'verified' ? Math.min(now + 120000, tokenExpiry, claim.expiresAt) : 0 };
    });
    return { productId: product.productId, name: product.name, kind: product.kind, platforms: product.platforms, skus,
      status: skus.some(s => s.status === 'verified') ? 'verified' : skus.some(s => s.status === 'unconfirmed') ? 'unconfirmed' : skus[0].status };
  });
  return { generatedAt: catalog.generatedAt, markets: catalog.markets, complete: entries.every(p => p.skus.every(s => ['verified','unconfirmed','not-found'].includes(s.status))),
    visibilityConfirmed: false, entries };
}
module.exports = { REQUIRED_PRODUCTS, validateCatalog, requiredMap, entitlementStatus, catalogSummary };
