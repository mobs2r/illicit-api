'use strict';

function assetKey(value) {
  const key = String(value || '').trim();
  if (key.length > 192) return null;
  return /^(?:[a-z0-9-]+:0x[0-9a-f]{40}:\d{1,78}|wax:atomicassets:\d{1,20}|solana:[1-9A-HJ-NP-Za-km-z]{32,44}|steam:\d{17}:\d{1,10}:\d{1,20}:\d{1,20})$/.test(key) ? key : null;
}

function hiddenAssetKeys(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(assetKey).filter(Boolean))].slice(0, 500);
}

function assetLabel(value, fallback = 'NFT') {
  return String(value || fallback).replace(/[<>\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 160) || fallback;
}

function nftSpamReasons(row = {}) {
  const reasons = [];
  if (String(row.isSpam) === 'true' || String(row.contract?.isSpam) === 'true'
    || row.contract?.spamClassifications?.length || row.spamInfo?.classifications?.length) reasons.push('provider');
  const title = String(row.name || row.content?.metadata?.name || row.data?.name || '');
  const description = String(row.description || row.raw?.metadata?.description || row.metadata?.description || row.content?.metadata?.description || row.data?.description || '');
  const text = `${title} ${description}`.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 12000);
  const link = /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|xyz|top|click|site|live|io|app)\b/i;
  if (link.test(title)) reasons.push('link-title');
  if (link.test(text) && /\b(claim|redeem|airdrop|reward|giveaway|free mint|voucher|validate|synchroni[sz]e)\b/i.test(text)) reasons.push('claim-link');
  if (/\b(enter|share|verify|send|provide|import)\b.{0,50}\b(seed phrase|recovery phrase|private key)\b/i.test(text)
    || /(?:javascript:|<script\b|<iframe\b|onerror\s*=)/i.test(text)) reasons.push('unsafe-content');
  return reasons;
}

function withItemVisibility(page, settings = {}) {
  const hidden = new Set(hiddenAssetKeys(settings?.hiddenExternalItems));
  return { ...page, items: (page.items || []).map(item => ({ ...item, hidden: hidden.has(item.key) })) };
}

module.exports = { assetKey, assetLabel, hiddenAssetKeys, nftSpamReasons, withItemVisibility };
