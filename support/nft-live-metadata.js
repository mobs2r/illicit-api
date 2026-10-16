'use strict';
const { decodeAbiParameters } = require('viem');
const { nftSpamReasons, assetLabel } = require('./asset-safety');

// Confirmed stale indexer token URIs after a reveal. Match contracts, not names.
const LIVE_COLLECTIONS = new Set([
  'robinhood-mainnet:0xf560ae80ba2c121b18de114c3ab0fb5663ab0190',
  'robinhood-mainnet:0x2c921bdec09d1cf3a94a1c442eff442d47e9e9af',
  'robinhood-mainnet:0xfc02048498b65040a4e21a2eba54cfc48846e2ad',
  'eth-mainnet:0xaebbeaf2dc377a5646e47e2b8dee46bd164a9e46'
]);
const MAX_BYTES = 128 * 1024;
function liveMetadataCollection(item) { return LIVE_COLLECTIONS.has(`${item.network}:${item.contractAddress}`); }
function ipfsMetadataUrl(uri, tokenId) {
  const value = String(uri || '').replace(/\{id\}/g, BigInt(tokenId).toString(16).padStart(64, '0'));
  const match = /^ipfs:\/\/(?:ipfs\/)?(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{20,120})(\/[^?#]*)?$/.exec(value);
  if (!match) return null;
  const path = match[2] || '';
  if (path.length > 512 || /[\\\s\u0000-\u001f]/.test(path) || /%(?:2e|2f|5c|25)/i.test(path)
    || path.split('/').some(part => part === '..' || part === '.')) return null;
  return `https://gateway.pinata.cloud/ipfs/${match[1]}${path}`;
}
async function boundedJson(response) {
  if (!response.ok || Number(response.headers?.get('content-length')) > MAX_BYTES) throw Error('metadata_response');
  const reader = response.body?.getReader();
  if (!reader) throw Error('metadata_body');
  const chunks = []; let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BYTES) throw Error('metadata_size');
      chunks.push(Buffer.from(value));
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!result || Array.isArray(result) || typeof result !== 'object') throw Error('metadata_shape');
  return result;
}
async function readLiveMetadata(batch, { fetchImpl, rpcUrl, trustedMediaUrl, onError = () => {} }) {
  const targets = batch.filter(liveMetadataCollection), found = new Map();
  if (!targets.length) return found;
  try {
    const calls = targets.map((item, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'eth_call', params: [{
      to: item.contractAddress, data: (item.tokenType === 'ERC1155' ? '0x0e89341c' : '0xc87b56dd') + BigInt(item.tokenId).toString(16).padStart(64, '0')
    }, 'latest'] }));
    const response = await fetchImpl(rpcUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(calls), signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw Error('rpc_http');
    const rows = await response.json();
    if (!Array.isArray(rows)) throw Error('rpc_shape');
    const uris = new Map();
    for (const row of rows) {
      if (!Number.isInteger(row.id) || row.id < 1 || row.id > targets.length || row.error || !/^0x[\da-f]{128,4096}$/i.test(row.result || '')) continue;
      try { uris.set(row.id, decodeAbiParameters([{ type: 'string' }], row.result)[0]); } catch { /* Keep the indexed fallback. */ }
    }
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(3, targets.length) }, async () => {
      while (index < targets.length) {
        const i = index++, item = targets[i], uri = uris.get(i + 1), url = ipfsMetadataUrl(uri, item.tokenId);
        if (!url) continue;
        try {
          const metadata = await boundedJson(await fetchImpl(url, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10000) }));
          if (nftSpamReasons({ metadata }).length) continue;
          const imageUrl = trustedMediaUrl(metadata.image || metadata.image_url);
          if (!imageUrl) continue;
          found.set(item.key, { name: assetLabel(metadata.name, item.name), metadataHasName: Boolean(metadata.name), imageUrl,
            imageFallbacks: [], metadataUpdatedAt: null, metadataSource: 'onchain-ipfs' });
        } catch { onError(item.network, 'onchain_metadata_unavailable'); }
      }
    }));
  } catch { onError(targets[0].network, 'onchain_uri_unavailable'); }
  return found;
}
module.exports = { readLiveMetadata, liveMetadataCollection, ipfsMetadataUrl, boundedJson };
