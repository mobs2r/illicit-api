# Asset visibility and portfolio prices

Suspected spam is retained, not deleted. The owner can open **Hidden assets** on their profile or **Hidden** in the NFT backpack and unhide individual assets. These preferences are stored in the existing authenticated account settings. Public sharing switches still apply. Explicit hides override explicit shows.

NFTs without provider collection verification or an exact reviewed identity default to hidden. Provider spam flags, link-like titles, wallet-secret requests, vouchers and claim promotions also default to hidden, including on verified collections. This is conservative filtering, not an artwork scanner or a guarantee against scams. Names are never collection identity. WAX and Solana collections can be reviewed by their exact collection identifiers; entering a watch-only address never grants ownership.

Optional `NFT_REVIEWED_COLLECTIONS` is a comma-separated list of exact `network:contract` identities, for example `base-mainnet:0x...`, `wax-mainnet:collectionname`, or `solana-mainnet:collectionMint`. Only add independently confirmed identities. Never review the entire shared OpenSea storefront contract to enable a single item. The Nexus Companion exception matches its complete Ethereum contract and token ID.

Tokens with spam signals or no reliable price default to hidden, except native currency and the configured TripCoin contract. Unpriced does not necessarily mean spam. The per-account `shownExternalItems` and `hiddenExternalItems` lists each accept up to 500 exact asset keys. A token key contains its network and contract, so restoring an asset does not whitelist similarly named tokens or another chain.

Hidden artwork is not loaded in the profile or backpack. Unhiding allows the artwork to load but never bypasses URL sanitization, verification status or ownership checks. Marketplace/explorer links are constructed from chain identifiers. Website/X links require provider-verified collection metadata and no spam signals; arbitrary NFT description links are never rendered.

USD estimates come from Alchemy Portfolio. Historical prices use the existing server-side Alchemy key, exact network/contract lookup for ERC20s, and symbol lookup only for native currency. At most 12 priced, non-hidden-by-default assets per wallet receive 24-hour changes, with four concurrent requests and 15-minute shared history caching. Stale, missing, unsupported or failed data displays N/A, not a fabricated zero. No wallet transactions or additional purchases are performed. Account-level provider availability and supported history determine live coverage.

Avalanche, Polygon, USDC and ApeCoin balls are ordinary arcade cosmetics purchased with in-game coins. They do not represent tokens, provide ownership benefits or enable additional donation networks.

Asset preference saves skip the unrelated adult-controls refresh, which used to clear the open profile. The real-profile browser regression checks Unhide followed by reload, not just an isolated portfolio component. Both `openseaMetadata` (Portfolio API) and `openSeaMetadata` (NFT API) are recognized. Broken token images fall back to their symbol; native ETH artwork falls back by chain/native identity, never an ERC20's claimed symbol.

Robinhood Wallet is recognized through WalletConnect and displayed with its own brand. Account linking still requests an Ethereum signature, including Ethereum-only EIP-1271 verification. Robinhood brokerage accounts are not linked or imported. Never expand signing chains without updating contract-wallet signature verification too.

Robinhood Chain mainnet is included in NFT and token lookups, with Blockscout explorer links. Monad mainnet is included in token lookups, with a direct MON balance RPC fallback if the Portfolio API does not return it. New token networks are requested separately so unsupported-network errors cannot discard established-chain balances. Account-level provider permissions still determine live coverage. Monad NFT discovery and avatars are not enabled because current Alchemy API documentation does not list NFT support there. Missing prices remain N/A; a partial response is never claimed to be a complete portfolio.

Provider references: https://www.alchemy.com/docs/robinhood-chain/robinhood-chain-api-overview and https://www.alchemy.com/docs/monad/monad-api-overview. Wallet compatibility: https://robinhood.com/us/en/support/articles/connect-to-dapps/.

Checks: `node --test support/asset-portfolio.test.js support/account-workspace.test.js support/crypto-profile.test.js`, frontend build, `support/account-workspace-browser-check.cjs` and `support/portfolio-profile-browser-check.cjs` against the built frontend.
