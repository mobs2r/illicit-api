# Account, assets and emotes

## Delivered in this pass

Settings and Edit Profile share an in-window Settings section, replacing the current content instead of opening an overlay. Profile appearance, identity fields, privacy, preferences, connections, security and unavailable integrations have distinct pages. Signed-out visitors see sign-in and local preferences only; account-only panels and their navigation stay hidden. Planned connections have no repeated availability captions; Google products are excluded from that list and Microsoft uses its consumer-facing name. Multiple EVM wallets can be attached to one Illicit account. Every address requires its own one-use SIWE proof; a wallet already attached to another account cannot be silently moved. Brand names are cosmetic peer-metadata hints, not proof of a wallet application's identity. Unknown apps retain the WalletConnect icon.

The existing `auth_identities` primary key `(provider, provider_user_id)` already supports several wallets per account. No duplicate profile table or wallet address array is added. Public visibility remains per identity, with separate balance/NFT opt-ins. EVM signing currently requires Ethereum mainnet; Phantom means its Ethereum account, not its Solana account. Ethereum contract-wallet verification does not establish ownership of unrelated smart wallets on other chains.

Backpack pages separate Illicit inventory, Steam inventories and NFTs. The single NFTs page includes EVM networks plus WAX and Solana watch-only viewers. The network selector distinguishes those capabilities. External assets never become rows in `user_inventory` and cannot enter the local salvage, gifting or trade-up paths. Metadata and pagination responses are short-lived caches, not a second permanent database copy of chain or Steam inventories.

NFT indexing uses Alchemy's Portfolio API for 16 EVM networks: Ethereum, Base, Polygon, Arbitrum, Optimism, Shape, ApeChain, Abstract, Avalanche, ZKsync Era, Blast, Soneium, Scroll, Lens, Rootstock and Linea. `ALCHEMY_DATA_API_KEY` must be configured and enabled for those networks. Requests respect the provider limits of 15 NFT networks or five token-balance networks per address/request. Inventory cursors retain both the network batch and the provider page; individual networks can also be selected. Profile summaries read one page per network batch and mark additional pages as partial. HTTP 200 responses with partial network failures remain visibly partial.

One Avatar selector now contains both connected-account avatars and owned NFTs; the NFT wallet selector is only a source filter. Profile pictures get a separate exact ERC721 `ownerOf` or ERC1155 `balanceOf` check, so items beyond the first inventory page can still be used. Failures remove the NFT avatar rather than granting stale ownership. The ownership cache lasts 30 seconds; public profile response caching can add up to 45 seconds.

Hide/Unhide controls apply to external NFT and Steam items. Hidden items are accessible from the Hidden view, excluded from public NFT showcases and avatar choices, and clear an equipped NFT avatar. Preferences store at most 500 validated asset keys in the existing private `user_settings.settings` JSONB; no new inventory table or migration is needed. Per-account visibility is applied after reading shared provider caches, never written into them. Hiding affects this app only, not public blockchain/Steam records. JSONB missing-preference and per-account behavior was checked with a read-only SQL fixture on Omerta; production rows were not changed.

Provider spam flags and conservative metadata rules filter obvious claim/reward links, URL-bearing NFT titles, seed-phrase requests and executable markup. Display labels drop control/bidi characters, metadata descriptions are not rendered as HTML, and outbound marketplace/explorer URLs are constructed from validated asset IDs. This is heuristic screening, not a guarantee of safe artwork or a comprehensive moderation system. Legitimate metadata can be filtered; images can still contain misleading text. Manual hiding remains available for items that pass screening.

The supplied Nexus Companion link identifies exactly:

`eth-mainnet:0x495f947276749ce646f68ac8c248420045cb7b5e:5282012821643790892607587694071597866601650992635957773471669036244661174302`

This is an Ethereum URL, not an Abstract URL. The allowlist recognizes only that asset, not the entire shared OpenSea contract or an NFT with a matching name. It gets the Nexus cosmetic label and external marketplace link, remains NFT-only, and can be used as a verified profile picture. A separate Abstract version needs its own confirmed contract and token identifier. A rendered companion in game scenes is not implemented.

Steam viewing accepts any numeric app/context pair and preserves asset IDs as strings. Default shortcuts cover CS2, TF2, Dota 2 and Community inventories. It requires a linked Steam account; private inventories and provider rate limits remain limitations. This does not promise compatibility with every private/custom game inventory. Steam items link to their native inventory and market listings. No Steam API key is requested merely to display a public inventory.

WAX uses AtomicAssets to show public collections. Solana uses Alchemy DAS `getAssetsByOwner` when enabled for the server key, with NFT-only and owner filtering. Entering either account/address is explicitly watch-only, not identity linking, and cannot unlock avatars/cosmetics or import tradable items. WAX/Solana signature verification and transfers are not implemented. These viewers share the NFT page, not separate backpack tabs.

Magic Money and ChainLens were reviewed as references, but balance visibility is not equivalent to NFT indexing, ownership proof or transaction support. Their additional Bitcoin, Dogecoin, Cardano, Polkadot, Tron, privacy-chain and other EVM coverage is not implied by this release. Each requires a supported provider/adapter and chain-appropriate ownership verification before enabling those capabilities.

## Legacy CS:GO coordinator boundary

The user plans a modified Theeto-related `csgo_gc` fork hosted on Kinguin or Dathost, but has no running coordinator yet. The exact fork/commit and importer contract are not confirmed. `GT-610/csgo-gc` is a possible reference, not a confirmed deployment target. No live synchronization is implemented or claimed.

A future adapter must map the authenticated Illicit account to its verified Steam ID and use fresh ownership snapshots. Retain source owner/app/context/asset IDs and preserve paint, wear, seed, stickers and other supported attributes only when verified by an authorized inspect/parser source. The public Steam inventory summary alone is not a complete GC item definition. Require a server-authenticated, idempotent importer and explicit legacy-schema compatibility; recheck ownership and revoke access after transfers. GC cosmetics must remain distinct from genuine Steam inventory issuance. A Steam Web API key cannot mint items into Valve's official inventory. Confirm that the chosen host permits the coordinator process and integration endpoint before enabling synchronization.

## Emote storage findings and changes

Read-only Omerta inspection on 2026-09-27: `player_emotes` used 1,344 kB including indexes, with 2,091 ownership rows, 1,983 unique names and approximately 482 kB of icon/name metadata. The duplicate count maps in `b1_inventory_cache` used about 16 kB. This is the largest application table, but not a storage emergency. Only 108 rows duplicated an existing name, so a schema rewrite would bring limited immediate savings.

Refresh now upserts only changed rows and deletes only items absent from a successful snapshot. Incomplete fetches retain the previous inventory. Successful refreshes stop duplicating counts in the unused cache JSON field. The differential SQL was verified against a temporary fixture in an explicitly rolled-back transaction on the Omerta database. Production rows were not modified during that check. These changes reduce future writes; they do not reclaim disk pages immediately or prove a live size reduction.

Future normalization should use one shared provider catalog keyed by `(provider, external_emote_id)` plus narrow ownership rows keyed by `(account_id, catalog_id)`. Preserve entitlement source, verification time and expiry separately from display metadata. Backfill and compare counts before changing readers, then remove duplicate columns only in a reviewed migration. Do not store image blobs, full remote API responses or repeated pack manifests per user.

Telegram support accepts administrator-approved public sticker sets through `TELEGRAM_STICKER_SETS` (comma-separated names) and `TELEGRAM_BOT_TOKEN`. Set names are validated, at most ten packs/120 stickers per pack load, animated/video stickers use static thumbnails, manifests are cached in memory and images are bounded to 1 MiB with a 32-entry cache. Browser URLs never contain the bot token. No per-user sticker inventory is written. Configure only packs you have permission to use and that fit the site's moderation policy. No packs are enabled by default. OAuth sign-in is not proof of personal sticker/NFT ownership; those integrations remain unavailable.

Ordinary JS/CSS/HTML comments are stripped from the deployed frontend build, without deleting license notices or changing source-level identifiers. The approximately 2.2 MB source becomes approximately 1.8 MB before HTTP compression. Source comments remain for maintainability; removing them cannot shrink database tables.

## Remaining integration boundaries

- SuperTripLand statistics need an official endpoint, identity mapping and permission to import the data. TripCoin tracking continues to require an exact configured contract/network, never a symbol match.
- VGO needs an authoritative collection contract and evidence of the specific legacy CS:GO integration. An NFT name or historical OPSkins record is not a Steam inventory entitlement.
- WAX needs native account-signature verification, including multisig/permission handling, before linking or granting cosmetics.
- Telegram NFT stickers need an identified collection, chain, verifiable ownership and permitted image use. Telegram OAuth alone does not supply those rights.
- Steam API keys expose documented inventory/trade-history operations; they do not by themselves create a trade offer. Keep users on Steam's confirmation flow. Never ask for Steam session cookies or mobile-authenticator secrets.
- On-chain trading is not implemented. Start with one chain and a reviewed settlement protocol, not a universal unchecked transaction endpoint. Require an explicit offer, exact asset/amount/chain preview, expiry, nonce, recipient verification, current ownership, simulation and wallet confirmation. Never sign automatically or request blanket approvals as a login step.
- Steam trades and blockchain transfers have different custody and rollback rules. They cannot be presented as an atomic cross-platform swap without an explicit escrow design and security review. Cross-chain swaps need additional audited bridging/settlement rules; the current backpack grants no spending authority.

Future identifiers should distinguish chain/account/contract/token (CAIP-style namespaces where practical) from Steam's owner/app/context/asset tuple. Quantities, token IDs and asset IDs must remain integer strings. Separate account links, asset references, ownership observations, cosmetic grants and trade intents. Ownership observations are expiring evidence; they are not permanent item issuance.

## Verification

`node --test support/account-workspace.test.js` covers authenticated handlers, foreign-wallet rejection, exact NFT proof, Nexus identity, WAX/Solana watch-only boundaries, Telegram credential privacy/caching, Steam IDs, partial results, multiwallet sums, 16-network pagination, provider batch limits, private hiding, spam screening and frontend compaction.

`support/account-workspace-browser-check.cjs` exercises the real page with mocked providers, desktop/mobile bounds, one Avatar selector, shared inputs, the repeatable wallet button, coming-soon grouping, merged NFT sources, hidden-item recovery and save-failure rollback. Live wallet signatures, provider credentials and real game/NFT inventories still need a signed-in acceptance test. The Atlantis branch and database are not changed by this release.

## References

- [Alchemy NFT portfolio API](https://www.alchemy.com/docs/data/portfolio-apis/portfolio-api-endpoints/portfolio-api-endpoints/get-nfts-by-address)
- [Alchemy token portfolio API](https://www.alchemy.com/docs/data/portfolio-apis/portfolio-api-endpoints/portfolio-api-endpoints/get-tokens-by-address)
- [Alchemy Solana DAS](https://www.alchemy.com/docs/reference/alchemy-das-apis-for-solana/solana-das-api-endpoints/get-assets-by-owner)
- [Magic Money reference](https://github.com/M2AF/Magic-Money-Wallet)
- [ChainLens network catalog](https://chainlensnft.info/chain-catalog.js)
- [Possible legacy coordinator reference](https://github.com/GT-610/csgo-gc)
- [Alchemy NFT metadata](https://www.alchemy.com/docs/reference/nft-api-endpoints/nft-api-endpoints/nft-metadata-endpoints/get-nft-metadata-v-3)
- [WAX AtomicAssets](https://docs.wax.io/apis/atomic-api.htm)
- [Telegram Bot API](https://core.telegram.org/bots/api)
- [Steam trade API](https://partner.steamgames.com/doc/webapi/IEconService)
