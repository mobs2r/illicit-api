'use strict';

// Contract-keyed editorial links, not entitlements. Never match an NFT title.
// TokenGators, SuperTripLand, Mars Cat and ChainLens links are operator confirmed;
// Sappy's Meme Machine was checked on 2026-10-15.
const EMO = Object.freeze({ network: 'monad-mainnet', contract: '0x81a224f8a62f52bde942dbf23a56df77a10b7777', imageUrl: 'https://emonad.lol/favicon-32x32.png', source: 'https://emonad.lol/emo.html' });
const REGISTRY = Object.freeze({
  'eth-mainnet:0x4fb7363cf6d0a546cc0ed8cc0a6c99069170a623': [
    { name: 'Otherside', url: 'https://www.otherside.xyz/', kind: 'Community integration', source: 'Operator confirmed' },
    { name: 'SuperTripLand', url: 'https://supertrip.land/', kind: 'Community integration', source: 'Operator confirmed' }
  ],
  'eth-mainnet:0x364c828ee171616a39897688a831c2499ad972ec': [
    { name: 'Meme Machine', url: 'https://mememachine.sappyseals.io/', kind: 'Avatar / meme tool', source: 'https://mememachine.sappyseals.io/' }
  ],
  'eth-mainnet:0x48fbfdf6e6d361339e575e6a4efa2ff8cbbec107': [
    { name: 'SuperTripLand', url: 'https://supertrip.land/', kind: 'Community integration', source: 'Operator confirmed' }
  ],
  'apechain-mainnet:0xca76944acbc4675f566d062d658bfadf6f469ca7': [
    { name: 'Otherside', url: 'https://www.otherside.xyz/', kind: 'Community integration', source: 'Operator confirmed' }
  ],
  'robinhood-mainnet:0x0351566c7e98780a591c08000576a01801241b31': [
    { name: 'ChainLens', url: 'https://chainlensnft.info/', iconUrl: 'https://chainlensnft.info/favicon/favicon-96x96.png', kind: 'Collection app', source: 'Operator confirmed' }
  ]
});
function nftApps(network, contract) { return (REGISTRY[`${network}:${contract}`] || []).map(app => ({ ...app, iconUrl: app.iconUrl || new URL('/favicon.ico', app.url).href })); }
// Explicit operator correction takes precedence over stale provider website data.
function nftWebsite(network, contract) {
  return network === 'eth-mainnet' && contract === '0x48fbfdf6e6d361339e575e6a4efa2ff8cbbec107' ? 'https://supertrip.land/' : null;
}
module.exports = { nftApps, nftWebsite, EMO };
