'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  formatAtomic,
  normalizeEvmAddress,
  sanitizeNftRows,
  sanitizeTokenRows,
  selectedNftAvatar,
  trustedMediaUrl,
  tripCoinFromTokens
} = require('./crypto-profile');

test('wallet addresses and atomic balances are normalized without floating point loss', () => {
  assert.equal(normalizeEvmAddress('0xE7e7f86B917CCE369991d0DA51D61b3e183C9718'), '0xe7e7f86b917cce369991d0da51d61b3e183c9718');
  assert.equal(normalizeEvmAddress('not-a-wallet'), null);
  assert.equal(formatAtomic('1234567890000000000', 18), '1.23456789');
});

test('portfolio tokens identify only the configured TripCoin contract', () => {
  const contract = '0x1111111111111111111111111111111111111111';
  const tokens = sanitizeTokenRows({ data: { tokens: [{
    network: 'base-mainnet', tokenAddress: contract, tokenBalance: '0x3b9aca00',
    tokenMetadata: { decimals: 6, symbol: 'TRIP', name: 'TripCoin' },
    tokenPrices: [{ currency: 'usd', value: '0.25' }]
  }] } }, { tripCoin: { contractAddress: contract, network: 'base-mainnet' } });
  assert.equal(tokens[0].balance, '1000');
  assert.equal(tokens[0].isTripCoin, true);
  assert.equal(tripCoinFromTokens(tokens, { contractAddress: contract, network: 'base-mainnet' }).balance, '1000');
  const metadataFallback = sanitizeTokenRows({ data: { tokens: [{
    network: 'base-mainnet', tokenAddress: contract, tokenBalance: '1000000', tokenMetadata: { symbol: 'TRIP' }
  }] } }, { tripCoin: { contractAddress: contract, network: 'base-mainnet', decimals: 6 } });
  assert.equal(metadataFallback[0].balance, '1');
});

test('NFT rows retain recoverable spam while rejecting untrusted avatar media', () => {
  const contract = '0x2222222222222222222222222222222222222222';
  const rows = sanitizeNftRows({ data: { ownedNfts: [
    { network: 'eth-mainnet', contract: { address: contract, name: 'Good' }, tokenId: '1', name: 'Good #1', image: { cachedUrl: 'https://nft-cdn.alchemy.com/a.png' } },
    { network: 'eth-mainnet', contract: { address: contract, name: 'Spam', isSpam: true }, tokenId: '2', image: { cachedUrl: 'https://nft-cdn.alchemy.com/b.png' } },
    { network: 'eth-mainnet', contract: { address: contract, name: 'Tracker' }, tokenId: '3', image: { cachedUrl: 'https://tracker.invalid/pixel.svg' } }
  ] } });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].imageUrl, 'https://nft-cdn.alchemy.com/a.png');
  assert.equal(rows[1].defaultHidden, true);
  assert.equal(rows[2].imageUrl, null);
  assert.equal(selectedNftAvatar(rows, rows[0].key)?.name, 'Good #1');
  assert.equal(trustedMediaUrl('http://nft-cdn.alchemy.com/a.png'), null);
});
