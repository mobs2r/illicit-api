'use strict';

function assetKey(value) {
  const key = String(value || '').trim();
  if (key.length > 192) return null;
  return /^(?:token:[a-z0-9-]+:(?:0x[0-9a-f]{40}|native)|[a-z0-9-]+:0x[0-9a-f]{40}:\d{1,78}|wax:atomicassets:\d{1,20}|solana:[1-9A-HJ-NP-Za-km-z]{32,44}|steam:\d{17}:\d{1,10}:\d{1,20}:\d{1,20})$/.test(key) ? key : null;
}

function hiddenAssetKeys(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(assetKey).filter(Boolean))].slice(0, 500);
}

function assetLabel(value, fallback = 'NFT') {
  return String(value || fallback).replace(/[<>\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 160) || fallback;
}

function collectionMetadata(row = {}) {
  return row.contract?.openseaMetadata || row.contract?.openSeaMetadata || {};
}

function nftSpamReasons(row = {}) {
  const reasons = [];
  if (String(row.isSpam) === 'true' || String(row.contract?.isSpam) === 'true'
    || row.contract?.spamClassifications?.length || row.spamInfo?.classifications?.length) reasons.push('provider');
  const title = [row.name, row.raw?.metadata?.name, row.metadata?.name, row.symbol, row.tokenMetadata?.name, row.tokenMetadata?.symbol, row.contract?.name, collectionMetadata(row).collectionName, row.collection?.collection_name, row.content?.metadata?.name, row.data?.name].filter(Boolean).join(' ');
  const description = String(row.description || row.raw?.metadata?.description || row.metadata?.description || row.content?.metadata?.description || row.data?.description || '');
  const text = `${title} ${description}`.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 12000);
  const link = /https?:\/\/|www\.|\b[a-z0-9-]+\.[a-z]{2,24}(?:\b|\/)/i;
  const cleanTitle = title.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  if (link.test(cleanTitle) || link.test(cleanTitle.replace(/\s+/g, ''))) reasons.push('link-title');
  if (link.test(text) && /\b(claim|redeem|airdrop|reward|giveaway|free mint|voucher|validate|synchroni[sz]e)\b/i.test(text)) reasons.push('claim-link');
  if (/\b(enter|share|verify|send|provide|import)\b.{0,50}\b(seed phrase|recovery phrase|private key)\b/i.test(text)
    || /(?:javascript:|<script\b|<iframe\b|onerror\s*=)/i.test(text)) reasons.push('unsafe-content');
  if (/\b(seed\s*phrase|recovery\s*phrase|private\s*key|voucher|casino|claim\s*(?:now|reward|airdrop)|wallet\s*validat(?:e|ion))\b/i.test(text)) reasons.push('scam-promotion');
  return reasons;
}

function reviewedCollection(row, network, contract, key = '') {
  if (key === 'eth-mainnet:0x495f947276749ce646f68ac8c248420045cb7b5e:5282012821643790892607587694071597866601650992635957773471669036244661174302') return true;
  const reviewed = String(process.env.NFT_REVIEWED_COLLECTIONS || '').split(',').map(value => value.trim());
  if (reviewed.includes(`${network}:${contract}`)) return true;
  return String(collectionMetadata(row).safelistRequestStatus || '').toLowerCase() === 'verified';
}

function safeAssetLink(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !/^[a-z0-9.-]+\.[a-z]{2,24}$/i.test(url.hostname)
      || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(url.hostname) || /^xn--|\.xn--/i.test(url.hostname)) return null;
    return url.href.slice(0, 1000);
  } catch { return null; }
}

function withItemVisibility(page, settings = {}) {
  const hidden = new Set(hiddenAssetKeys(settings?.hiddenExternalItems));
  const shown = new Set(hiddenAssetKeys(settings?.shownExternalItems));
  return { ...page, items: (page.items || []).map(item => ({ ...item, hidden: hidden.has(item.key) || (item.defaultHidden === true && !shown.has(item.key)) })) };
}

module.exports = { assetKey, assetLabel, collectionMetadata, hiddenAssetKeys, nftSpamReasons, reviewedCollection, safeAssetLink, withItemVisibility };
