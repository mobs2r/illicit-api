# Portfolio data

Alchemy (`ALCHEMY_DATA_API_KEY`) remains the wallet discovery/ownership source.
Missing native decimals always mean 18 for the supported EVM chains; missing
ERC20 decimals mean unknown units and no portfolio valuation, never zero decimals.
Atomic balances retain full fractional precision. Unpriced is not the same as zero.

Optional server-only variables:

- `OPENSEA_API_KEY`: metadata/artwork fallback for already indexed NFTs only.
  Obtain a production key at https://opensea.io/settings/developer.
- `COINGECKO_DEMO_API_KEY`: known native-coin prices/24h movements by CoinGecko
  ID, never ERC20 symbol matches. Obtain at https://www.coingecko.com/en/developers/dashboard.

No key reaches the browser. No OpenSea response grants ownership or clears spam
flags. Artwork hosts remain allowlisted, with IPFS/Arweave normalization and
up to five browser-side fallback URLs. Metadata checks include NFTs that already
have artwork, not just missing images. They use per-chain Alchemy metadata batches
of up to 100 indexed assets, at most three batches concurrently, with five-minute
per-asset promise caching. Failed checks retain the existing artwork and retry
after a short cache. A batch can update only exact network/contract/token keys
already returned by ownership discovery. Refreshed raw names and original artwork
take priority over the provider's stale thumbnail. Missing names cannot overwrite
a legitimate existing title. Avatar reads reuse refreshed metadata while still
performing their separate onchain ownership proof.

Four revealed collections (Beleaf, Nekoadz, Zorpians on Robinhood and Raticals on
Ethereum) additionally resolve their live `tokenURI`/`uri` with read-only RPC.
Their indexer can retain an old token URI even with `refreshCache=true`.
Exact RPC response IDs are matched to already-discovered items. Only IPFS URIs
are fetched through a fixed Pinata gateway: no arbitrary HTTPS origins, redirects,
path traversal or response bodies over 128 KiB. Reads use three workers per chain,
ten-second timeouts and the same five-minute metadata cache. Unsafe or failed
reads preserve the existing fallback; metadata never grants ownership or unhides
an item. Live metadata has a check time, not a fabricated publisher-update time.

Inventory refresh requests provider metadata refresh for every safe item on that
page, including items after the former 20-item cutoff, at most three times per
minute/account. Profile/avatar caches are invalidated after the refresh finishes.
This is not a guarantee of immediate upstream reindexing or a publisher reveal.
Profiles cache complete snapshots for 60 seconds and partial ones for 15 seconds.
Profile HTTP responses and lookup redirects are no-store: authenticated owner
data must never enter an edge/browser cache. Public-only payload caching stays
inside the server. Versioned profile query URLs bypass pre-fix edge entries.
The visible timestamp is the snapshot fetch time, not a claim of onchain finality.

`nft-apps.js` holds exact network/contract editorial links, not access grants.
TokenGators → Otherside/SuperTripLand, 64 BIT SPECTRUM → SuperTripLand,
MarsCatVoyage Shadows (ApeChain) → Otherside and REDACTED → ChainLens were supplied
by the operator. Sappy Seals' Meme Machine was checked against its own site.
Unknown collections get no invented integration.
Spectrum's website also overrides the provider's old Linktree URL with SuperTripLand.
Emonad's exact Monad contract and icon were checked at https://emonad.lol/emo.html.

API references checked 2026-10-15:

- https://www.alchemy.com/docs/data/portfolio-apis/portfolio-api-endpoints/portfolio-api-endpoints/get-tokens-by-address
- https://www.alchemy.com/docs/reference/nft-api-endpoints/nft-api-endpoints/nft-metadata-endpoints/refresh-nft-metadata-v-3
- https://docs.opensea.io/reference/get_nft
- https://docs.opensea.io/reference/api-keys
- https://docs.coingecko.com/docs/setting-up-your-api-key

Abstract is excluded from automatic token/profile discovery and the all-networks
NFT scan at the operator's request, without asserting a shutdown date. It remains
in the manual NFT network selector and exact NFT ownership/avatar lookups. Explicit
server-side network configuration may still opt into it. No onchain assets or
user visibility preferences are deleted. This pass does not modify wallet linking, privacy preferences,
ownership checks, NFTs, trades, or any Chaster-Strike behavior.
