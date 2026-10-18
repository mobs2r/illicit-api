<h1 align="center">Created by: Whacko Mastermind</h1>

### Economy Desk: Bonds and Treasury Default

Liquid coins remain spendable; bonded principal is locked and hidden from inactivity tax. The desk shows liquid, bonded, and treasury balances separately. Bonds retain their existing **7-day 0.5%** and **30-day 2%** term coupons (not annual rates). Coupons are paid only from the treasury: an empty reserve returns principal only, and a partly funded reserve pays a partial coupon. Unpaid yield is not minted or owed later.

Early breaks return principal minus **10% for 7-day bonds** or **20% for 30-day bonds**, with no coupon. The haircut funds the treasury. Outstanding principal is capped at **10,000 coins per account**; new deposits cannot raise global unpaid coupons above twice the current treasury balance. Inactivity tax funds lottery and treasury equally, with any indivisible milli-coin going to lottery.

Coins are a closed grind economy, not a cash product. No coin packs, paid luck, paid gameplay caps, or cash-funded boosters are introduced here.

<p align="center">
  <img src="https://readme-typing-svg.demolab.com?font=Fira+Code&pause=1000&color=F78FC3&center=true&vCenter=true&width=435&lines=68;487;535;1025;1337;1848;2161;2545;3222;3957;5110;7215;147966;346106;1728131;2009158571;540623756;1081247513;3324247572;3362030272;76561199041513241" alt="Typing SVG" />
</p>
<p align="center">
  🌈🥀💕🕸️³🍁🦊🍄✳️🐾🌴💫
</p>
<p align="center">
  "The future doesn't belong to the architects building polished skyscrapers, it belongs to the scientists building spaceships never designed to return home. Those who aren't doing things that may fail probably aren't doing anything interesting at all."
</p>
<br>

# Vandambash

This branch is **Vandambash** (`vandambash.com`), a separate chat world forked from Omerta. It does not share accounts, sessions, wallets, or balances with Omerta, Atlantis, or Vandamebash. The interface, mail, and SEO tags are Russian (`lang="ru"`). The sketchy Illicit look stays; the name does not.

The art gallery, the in-app guide, donations, and the legal and about pages are not part of this world. Their nav tabs, pages, footer links, and Quick Find entries are omitted from the served app. `/art`, `/furry`, `/donate`, `/donations`, `/info`, `/faq`, `/legal`, `/support`, `/about`, `/privacy`, `/terms`, `/api/art/*`, `/api/admin/art/*`, `/api/guide`, and the crypto-donation APIs answer 404. Embed wrappers still frame the app. They no longer open those sections. The founder biography is not served, and the founder's name is omitted from pages, mail, the manifest, and this README.

## Deploy on Railway

1. Create a **new** Railway service from the `vandambash` branch. Do not change the live Omerta, Atlantis, or `main` services.
2. Create a **new** Supabase project. Set `DATABASE_URL` to that project's server connection string only. Apply `support/start-up.sql` there. The process refuses to boot in production if that database already has player rows without a Vandambash marker, or if the marker names another product.
3. Set `NODE_ENV=production`, a fresh `API_SECRET`, and a different `SESSION_SECRET` of at least 32 characters. Set `FRONTEND_URL` and `API_BASE_URL` to `https://vandambash.com` after the custom domain is attached. `GET /health` must report `"product": "vandambash"`.
4. Session cookies are `vandambash.sid` and `vandambash_session_token`. They are not Omerta's cookies. The Postgres session table is still named `session` inside this database only.

Social sign-in follows Omerta's account-first rule: email and password create the account, then Steam, VK ID, Yandex ID, or Telegram can sign in after they are linked. A brand-new social identity does not create a player. Providers outside this list stay disabled even if their env vars are present. VK and Yandex belong on Vandambash only.

## Sign-in providers

Register these callback URLs on the public origin (`https://vandambash.com` once the domain is attached, or the Railway HTTPS origin until then). No trailing slash.

| Provider | Console | Callback |
|---|---|---|
| Steam OpenID | [Steam Web API key](https://steamcommunity.com/dev/apikey) | `https://vandambash.com/auth/steam/callback` (realm `https://vandambash.com/`) |
| VK ID | [VK ID application cabinet](https://id.vk.com/) | `https://vandambash.com/auth/vk/callback` |
| Yandex ID | [Yandex OAuth](https://oauth.yandex.com/) | `https://vandambash.com/auth/yandex/callback` |
| Telegram Login | [@BotFather](https://t.me/BotFather) `/setdomain` → `vandambash.com` | `https://vandambash.com/auth/telegram/callback` |

Steam OpenID does not use a client secret. The return URL must sit on the realm. VK ID uses OAuth 2.1 with PKCE and the numeric application id; this server does not send a VK client secret. Yandex uses the client id and secret. Telegram Login checks the bot token HMAC. Use a new bot and new OAuth apps. Do not reuse Omerta's credentials.

### Variables

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | New Supabase/Postgres database for Vandambash only |
| `API_SECRET` | Yes in production | Private API key, at least 32 characters, different from `SESSION_SECRET` |
| `SESSION_SECRET` | Yes in production | Session secret, at least 32 characters |
| `API_BASE_URL` | Yes in production | Public origin used to build callbacks, `https://vandambash.com` |
| `FRONTEND_URL` | Yes in production | Where sign-in returns, `https://vandambash.com` |
| `STEAM_API_KEY` | For profile enrichment | Steam Web API key. OpenID sign-in itself does not need it |
| `STEAM_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/steam/callback` |
| `STEAM_REALM` | Optional | Defaults to `<API_BASE_URL>/` |
| `VK_CLIENT_ID` | For VK ID | Numeric VK ID application id |
| `VK_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/vk/callback` |
| `YANDEX_CLIENT_ID` | For Yandex ID | Yandex OAuth client id |
| `YANDEX_CLIENT_SECRET` | For Yandex ID | Yandex OAuth client secret |
| `YANDEX_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/yandex/callback` |
| `TELEGRAM_BOT_TOKEN` | For Telegram Login | Bot token from BotFather. Also used for sticker packs. Never commit it |
| `TELEGRAM_BOT_USERNAME` | For Telegram Login | Bot username without `@` |
| `TELEGRAM_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/telegram/callback` |

Google, Discord, and every other OAuth client in `.env.example` are ignored for sign-in on this branch.

### Russian services

These belong to Vandambash only. Each one stays off until its own variables are set. Nothing here talks to Sber, YooMoney, T-Bank, VTB, Mir, or GigaChat.

| Service | Where to register | What to set | Callback or URL |
|---|---|---|---|
| VK ID (VK, OK, Mail.ru) | [VK ID cabinet](https://id.vk.com/) | `VK_CLIENT_ID` | `https://vandambash.com/auth/vk/callback` |
| VK Mini App | Same cabinet, mini app, protected key | `VK_MINIAPP_APP_ID`, `VK_MINIAPP_SECRET` | Site URL `https://vandambash.com/` |
| VK Video embeds | No key. Set `VK_VIDEO_EMBEDS=1` | Flag only | Embeds `https://vk.com/video_ext.php` |
| Rutube embeds | No key. Set `RUTUBE_EMBEDS=1` | Flag only | Embeds `https://rutube.ru/play/embed/` |
| Yandex Maps | [Yandex Maps API](https://developer.tech.yandex.ru/services/3) | `YANDEX_MAPS_API_KEY` | Place canvas tiles. There is no other map. |
| SpeechKit | [Yandex Cloud](https://console.cloud.yandex.ru/) | `YANDEX_SPEECHKIT=1`, `YANDEX_SPEECHKIT_API_KEY`, `YANDEX_SPEECHKIT_FOLDER_ID` | Server-side `POST /api/speech/transcribe` |
| Yandex Translate | Same Cloud folder | `YANDEX_TRANSLATE=1`, `YANDEX_TRANSLATE_API_KEY`, `YANDEX_TRANSLATE_FOLDER_ID` | `POST /api/chat/translate` |
| YandexGPT | Same Cloud folder | `YANDEX_GPT=1`, `YANDEX_GPT_API_KEY`, `YANDEX_GPT_FOLDER_ID` | `POST /api/assistant/message` |
| MAX bot | [@MasterBot](https://max.ru/) in MAX, chatbot settings | `MAX_BOT_TOKEN`, `MAX_WEBHOOK_SECRET` | Webhook `https://vandambash.com/api/max/webhook` |
| Yandex Metrica | [Metrica](https://metrica.yandex.com/) | `YANDEX_METRICA_COUNTER_ID` | Counter loads in the page |

VK ID's hosted screen is where a player picks a VK, OK, or Mail.ru account. The button on this fork reads `VK ID (ВК, OK и Mail.ru)` and the authorize request sends `lang=ru`. A VK Mini App launch verifies `sign` on the server, then signs the player in as that VK user. MAX login verifies `initData` the same way Telegram verifies its login hash, and only when the page is opened inside MAX. The chat tools Перевести, Голос, and Спросить appear only after their flags are on.

The rest of this file describes the shared engine.

# Illicit API

A unified cross-platform currency & economy system powering [illicit.page](https://illicit.page) — tracks player balances, runs live arcade games in the browser, handles multi-provider authentication (Steam, Google, Discord), and exposes a clean private API for any game server to plug into. Built with Node.js, Express, Supabase (PostgreSQL), and WebSockets.

---

## Overview

IllicitCoins are a persistent virtual currency earned and spent across every platform connected to the Illicit API. Players accumulate coins through web arcade games at [illicit.page](https://illicit.page), daily rewards, and in-game activity — then spend them in the shop, at the lottery, or carry them across into supported game integrations. One account, one wallet, everywhere.

Deployment scope is intentionally simple:
- **Front-end:** Railway serves the full application document; mmm.page is the primary `illicit.page` shell, with optional one-file relays for other static/community hosts
- **API middle-man:** this Railway Node app, centered on the existing `server.js`
- **Back-end database:** Supabase Postgres

Do not paste the full 1 MB+ `index.html` document into mmm.page. Full document tags, global `html`/`body` styles, and mmm.page's desktop-sized canvas block conflict on portrait screens. Paste the contents of [`support/mmm-page-embed.html`](support/mmm-page-embed.html) into the mmm.page Code Embed instead. It is a small responsive iframe shell; `index.html` remains the compressed Railway-hosted app and activates its host-safe layout through `?embed=mmm`. Embedded OAuth uses an origin-checked popup handoff so sign-in does not replace the mmm.page canvas. The legacy direct-paste path also has a viewport escape rule so an existing block can be updated before it is replaced.

The iframe shell forwards the published page's query string and hash to Railway and mirrors in-app route changes back into the outer URL. Naked route links such as `/?art`, `/?arcade`, `/?music`, `/?stats`, `/?shop`, and `/?loadout`, plus profile links such as `/?id=1`, therefore work on both the Railway document and the published illicit.page wrapper. Keep the shell's origin check when changing the Railway domain.

The mmm.page Code Embed is a separately published wrapper: pushing this repository or redeploying Railway does not update it. Whenever [`support/mmm-page-embed.html`](support/mmm-page-embed.html) changes, replace the entire live Code Embed with that fragment and publish the mmm.page site. A static iframe containing only `?embed=mmm` will load the app, but it will silently discard `illicit.page` query routes such as `?art` and `?id=1`.

Optional standalone layers for Neocities, Tumblr, GitHub Pages, Cloudflare Pages, Hot Page, and generic HTTPS static hosts live beside the mmm.page fragment in `support/`. They use the same route contract while keeping project-site path prefixes intact. Follow [`support/EMBED-LAYERS.md`](support/EMBED-LAYERS.md) and add each exact published origin to `EMBED_ALLOWED_ORIGINS`; do not place public community-host origins in the credentialed `ALLOWED_ORIGINS` list.

The deployed app exposes the current embed fragment and game integration packages at [`https://illicit.page/?downloads`](https://illicit.page/?downloads). Archives are assembled from the exact files deployed on Railway, so they cannot drift behind the source commit. Publishing destinations and install locations are documented in [`support/DISTRIBUTION.md`](support/DISTRIBUTION.md).

---

## Current Test Lane

The public experience is intentionally narrower than the long-term integration catalogue. Promote one lane only after it passes the previous lane:

1. **Web arcade + wallet** — sign-in, balance, rewards, inventory, transactions, and reconnect behavior.
2. **Community chat + provider emotes** — public chat, DMs, moderation, Steam backpack ownership, Twitch subscription entitlements, reactions, mobile portrait layout, and keyboard access.
3. **WEBFISHING** — confirm the website wallet/avatar appears in game while the native save remains untouched underneath.
4. **Garry's Mod** — confirm server-side balance reads and audited rewards/deductions with no API key in client files.
5. **Counter-Strike** — test the SFW wallet/inventory bridge only after the first two game paths are dependable.

The picker has separate Steam, Kick, and Twitch sections and no anonymous/default emote inventory. Steam's nine standard `steam*` chat emotes require a linked Steam identity; `:B1:` and other backpack emotes require a successful Steam inventory sync. Twitch requests `user:read:emotes` and returns only subscriber emotes from Twitch's official Get User Emotes endpoint. Existing Twitch links must be reconnected once to approve that scope. Kick accounts can be linked, but Kick currently exposes neither viewer subscription entitlements nor emotes through its official public API, so that section remains disabled instead of trusting scraped or client-claimed ownership.

### Universal Inventory Model

The inventory is intentionally game-neutral. A new player only needs the Backpack actions: equip, favorite, protect, and inspect. Optional depth unfolds through item nicknames, provenance, deterministic condition, use-based mastery, collection discovery, exact salvage quotes, workshop materials, and recipes with known outputs. Counter-Strike-style float, paint, and trade-up fields remain as compatibility metadata, but no single game's economy defines the public inventory language.

Workshop salvage is not a loot box. The API quotes the exact material return, signs that quote for five minutes, re-locks and revalidates every item at commit time, and requires a separate confirmation. Equipped, favorite, protected, bound, default, Genuine, and Vintage items are excluded. Workshop outputs are deterministic and do not touch native connected-game saves.

---

## Platform Integrations

The private API is designed to plug into any game server or runtime. Supported integration targets share the same core contract: server-side code authenticates with `X-Api-Key`, maps game events into balance or inventory changes, and keeps every mutation auditable through `transactions`, `user_inventory`, `items`, and `active_effects`.

Thin integration snippets live in [`support/integrations`](support/integrations/README.md) and can also be served from a running API at `/support/integrations`. They are examples for existing game servers/mods to call the one Railway API, not separate replacement backends.

`GET /api/integrations/downloads` returns the public package manifest. Ready packages, test packages, and source-only developer kits are labeled separately; a generated ZIP does not imply that an adapter has passed live-server validation.

### Game Status

[![Game status](support/game-status.svg)](support/game-status.svg)

The grid tracks compatibility layers rather than every file in the tree. Yellow cells mean the Resupply Locker layer exists locally and calls the Railway Illicit API, but has not been tested stable yet. Flip a cell green only after that exact framework layer mirrors IllicitCoins correctly on a live server.

### Supported Targets

**illicit.page (Web Arcade)**
The primary hub. Players earn and spend IllicitCoins directly in the browser through the following live arcade games:
- **Pachinko** — real-time physics-based ball drop game synced over WebSockets; supports per-ball cosmetic trails and items
- **Roulette** — server-authoritative 20-second spin cycles with live WebSocket broadcast; supports number, color, and range bets
- **Daily Spin** — one free spin per day with configurable reward tiers
- **Type Run** — solo, quickplay, and private-lobby races with equipped Arcade balls/trails, timed and sprint passages, live WPM/accuracy, personal history, server-verified rewards, and optional Monkeytype ApeKey comparison stats
- **Lottery** — jackpot draws with ticket purchases and configurable winning number sets

**Crab Quest (GMod — Custom Gamemode)**
The original integration. The Lua game server calls `/api/private/add` and `/api/private/deduct` to reward or deduct IllicitCoins on kill events, quest completions, and special interactions. Inventory items and equipped cosmetics are readable server-side via `/api/private/inventory/:steamId`.

**GMod DarkRP**

Drop-in integration for DarkRP servers. The private API maps naturally onto DarkRP's job/salary system, prop purchases, and custom entities — servers use the balance endpoints as a cross-server wallet layer, letting players carry coins between DarkRP servers sharing the same API key.

**Counter-Strike (CS:S / CS:GO / CS2)**
Counter-Strike servers can connect through framework-specific compatibility layers: SourceMod for CS:S and legacy CS:GO, CounterStrikeSharp for CS2, and a plain HTTP bridge for custom game coordinator or private server stacks. The Downloads tab publishes these as three independent ResupplyLocker artifacts. These layers can mirror IllicitCoin balances into server-side economy state, award match or kill rewards, charge entry fees, and grant account-linked inventory items. The `user_inventory` and `items` tables support `color_data` and `properties` JSONB columns for skin metadata such as paint data, sticker data, rarity, float-like values, unlock source, and custom server state. See [`support/integrations/counter_strike`](support/integrations/counter_strike/README.md).

**FiveM / RedM / AltV**
GTA V and Red Dead Redemption 2 multiplayer frameworks can connect through server-side Lua or JS HTTP clients. FiveM, RedM, and alt:V each have an independent ResupplyLocker download and target-specific manifest. Resource scripts can mirror IllicitCoin balances into ESX/QBCore/VORP-style economy state, reward or deduct coins for jobs, races, heists, shop purchases, bounties, playtime, and server events, and use the shared wallet across multiple servers. See [`support/integrations/fivem_redm_altv`](support/integrations/fivem_redm_altv/README.md).

**WEBFISHING (Lure / GDWeave / BepInEx)**
WEBFISHING compatibility layers treat IllicitCoins and the Illicit WEBFISHING profile as the only source of truth. Because WEBFISHING is a public client mod, it does not ship `API_SECRET`; instead it verifies the local Steam session with Steam, maps that Steam profile to an existing linked Illicit account, or creates a Steam-backed Omerta profile on first launch. The mod preserves native WEBFISHING save data in the background, skips the tutorial flow while enabled, overlays the Illicit profile, and only allows Resupply Locker / Illicit API players into the shared economy path. If the mod is disabled later, the player's native WEBFISHING save can still be used outside the Illicit economy. Scoped WEBFISHING endpoints handle balance mirroring, public read-only SteamID balance discovery, active in-game presence, Season 0 stats/compendium sync, profile/avatar loadout, item definitions, condition/wear/repair, trade offers, fish sales, shop purchases, and server membership checks. Synced profiles receive Simple Fishing Rod as WEBFISHING starter inventory proof. The game money display is derived from CrabCoin and rounded up for WEBFISHING's integer money UI. Server-side Steam ticket validation requires a Steam key authorized for WEBFISHING ticket auth. See [`support/integrations/webfishing_lure`](support/integrations/webfishing_lure/README.md).

**Minecraft**
Minecraft integration works through a Paper/Vault economy provider for plugins such as Towny, Factions, shop plugins, and Essentials-style economy commands; loader-specific Fabric and Forge/NeoForge starter packages; and a separate Bedrock proxy helper. Servers can mirror IllicitCoin balances and reward coins for playtime, kills, achievements, quests, voting, and server events. The `transactions` table provides a full audit trail compatible with server-side economy plugins. See [`support/integrations/minecraft`](support/integrations/minecraft/README.md).

**Project Zomboid**
Server mods can use the game's Lua server API and HTTP utilities to award coins for survival milestones, rare loot finds, safehouse events, faction activity, and challenge runs. See [`support/integrations/project_zomboid`](support/integrations/project_zomboid/README.md).

**Other Lua-based / HTTP-capable Games**
Any game with a server-side Lua runtime, JS runtime, plugin system, or HTTP-capable proxy can integrate with minimal boilerplate. LÖVE2D servers, Roblox experiences through an external trusted proxy, custom launchers, Discord bots, and private community tools can all use the same add, deduct, inventory, and audit endpoints. See [`support/integrations/generic_http`](support/integrations/generic_http/README.md).

---

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | ✅ Yes | PostgreSQL connection string (Supabase or any Postgres host) |
| `API_SECRET` | ✅ Yes | Long random string used by game servers to authenticate private API calls via `X-Api-Key` header |
| `SESSION_SECRET` | ✅ Yes in production | A separate random session secret of at least 32 characters. Production refuses to boot without it |
| `RESEND_API_KEY` | No | Enables password-reset email through Resend; leave empty to keep email delivery disabled |
| `PASSWORD_RESET_FROM_EMAIL` | With Resend | Verified sender, e.g. `OMERTA <no-reply@auth.illicit.page>` |
| `PASSWORD_RESET_PUBLIC_ORIGIN` | No | Public frontend that receives `?reset=` links; defaults to `FRONTEND_URL` |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM_NUMBER` | No | Enables verified-phone setup and SMS reset; leave empty for a strictly zero-cost deployment |
| `STEAM_API_KEY` / `STEAM_WEB_API_KEY` / `STEAM_KEY` | For CS2 history | Server-owned Steam Web API key used for profile enrichment and `GetNextMatchSharingCode`. Steam OpenID sign-in itself does not require it |
| `STEAM_CALLBACK_URL` | Optional | e.g. `https://your-app.up.railway.app/auth/steam/callback`; defaults from `API_BASE_URL` / Railway domain |
| `STEAM_REALM` | Optional | OpenID realm, e.g. `https://your-app.up.railway.app`; defaults from `API_BASE_URL` / Railway domain |
| `SAR_STATS_API_BASE_URL` | No | Third-party Super Animal Royale stats API; defaults to `https://sar.fisk.cc/api` |
| `SAR_LEVEL_CACHE_HOURS` | No | SAR level refresh interval; defaults to 6 hours |
| `SAR_LEVEL_BONUS_PER_LEVEL` | No | Coin bonus per displayed SAR level; defaults to `0.0001` (+0.01%) |
| `SAR_LEVEL_BONUS_MAX` | No | Maximum additive SAR coin bonus; defaults to `1` (+100%) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_ID` / `OAUTH_GOOGLE_CLIENT_ID` | For Google | Google OAuth2 client ID. Enable YouTube Data API v3 and Google Play Games Services in the same Google Cloud project to inherit those profile showcases |
| `GOOGLE_CLIENT_SECRET` / `GOOGLE_OAUTH_CLIENT_SECRET` / `OAUTH_GOOGLE_CLIENT_SECRET` | For Google | Google OAuth2 client secret. The consent screen requests read-only YouTube channel and Google Play Games player-profile scopes |
| `GOOGLE_CALLBACK_URL` / `GOOGLE_CALLBACK` / `GOOGLE_REDIRECT_URI` | Optional | e.g. `https://your-app.up.railway.app/auth/google/callback`; defaults from `API_BASE_URL` / Railway domain |
| `DISCORD_CLIENT_ID` / `DISCORD_OAUTH_CLIENT_ID` / `OAUTH_DISCORD_CLIENT_ID` | For Discord | Discord OAuth2 application client ID |
| `DISCORD_CLIENT_SECRET` / `DISCORD_OAUTH_CLIENT_SECRET` / `OAUTH_DISCORD_CLIENT_SECRET` | For Discord | Discord OAuth2 client secret |
| `DISCORD_CALLBACK_URL` / `DISCORD_CALLBACK` / `DISCORD_REDIRECT_URI` | Optional | e.g. `https://your-app.up.railway.app/auth/discord/callback`; defaults from `API_BASE_URL` / Railway domain |
| `DISCORD_BOT_TOKEN` | For Discord application emoji | Bot token for the same Discord application. Linked Discord users can use that application's own emojis; this does not import emojis from their guilds. Never expose this token to the browser |
| `YANDEX_CLIENT_ID` / `YANDEX_CLIENT_SECRET` | For Yandex | Yandex ID OAuth application credentials |
| `YANDEX_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/yandex/callback` |
| `VK_CLIENT_ID` | For VK | Numeric VK ID application ID. The OAuth 2.1 PKCE flow does not use a client secret |
| `VK_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/vk/callback` |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | For automatic Spotify presence | Link-only Spotify OAuth credentials. Spotify cannot create an Illicit account |
| `SPOTIFY_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/spotify/callback` |
| `SOUNDCLOUD_CLIENT_ID` / `SOUNDCLOUD_CLIENT_SECRET` | For SoundCloud sign-in and identity linking | SoundCloud OAuth 2.1 credentials. Public embeds do not require them |
| `SOUNDCLOUD_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/soundcloud/callback` |
| `RADIO_BROWSER_API_BASE_URL` | No | Radio Browser mirror; defaults to `https://de1.api.radio-browser.info` |
| `MONKEYTYPE_API_BASE_URL` | No | Official Monkeytype API origin. Each user enters their own ApeKey in Account Settings; ApeKeys are encrypted in Postgres |
| `LASTFM_API_KEY` / `LASTFM_SHARED_SECRET` / `YOUTUBE_API_KEY` | For those music APIs | Shared application credentials. ListenBrainz personal tokens are entered per user |
| `BATTLENET_*`, `OSU_*`, `STRAVA_*` | For those sign-ins | Provider client/secret/callback settings wired into shared account sign-in and linking |
| `BITBUCKET_*`, `PATREON_*`, `TIKTOK_*` | For those sign-ins | Developer, creator, and social OAuth credentials wired into shared account sign-in and linking |
| `RIOT_CLIENT_ID` / `RIOT_CLIENT_SECRET` | For Riot RSO | Riot Sign On credentials. A production key and Riot approval are still required before this can be enabled publicly |
| `GITLAB_*`, `DIGITALOCEAN_*`, `HEROKU_*` | For developer sign-ins | Client ID, client secret, and optional `*_CALLBACK_URL`; each callback defaults to `<API_BASE_URL>/auth/<provider>/callback` |
| `LINKEDIN_*`, `ENTRA_*`, `SLACK_*`, `ATLASSIAN_*` | For professional sign-ins | Client ID/secret pairs. Entra also accepts the `AZURE_AD_*` aliases |
| `STRIPE_CONNECT_*`, `PAYPAL_*`, `COINBASE_*` | For account linking | Finance-provider credentials. These providers are link-only and can never create or sign into an Illicit account |
| `PINTEREST_*`, `LINE_*`, `APPLE_*` | For lifestyle sign-ins | Client ID/secret pairs. `APPLE_CLIENT_SECRET` must be Apple's signed client-secret JWT, not the downloaded private key |
| `BUNGIE_*`, `EVE_*`, `HUGGINGFACE_*`, `NETLIFY_*`, `SCHOOL42_*` | For game/developer sign-ins | Official OAuth application credentials and optional callback overrides |
| `NAVER_*`, `KAKAO_*`, `SALESFORCE_*`, `BOX_*` | For regional/enterprise sign-ins | Official OAuth application credentials and optional callback overrides |
| `LINEAR_*`, `NOTION_*`, `DROPBOX_*`, `ETSY_*` | For account linking | Official workspace/shop OAuth credentials. These are link-only and cannot create or sign into an Illicit account |
| `WALLETCONNECT_PROJECT_ID` | Optional | Enables WalletConnect sign-in/linking through an allowlisted Reown project; the server issues and verifies one-use SIWE challenges. Allowlist the actual app origin (`https://illicit.up.railway.app` for the Omerta iframe), not only its Neocities wrapper (`https://omerta.chat`) |
| `CRYPTO_DONATION_ETH_ADDRESS`, `CRYPTO_DONATION_BTC_ADDRESS`, `CRYPTO_DONATION_SOL_ADDRESS` | Recommended | Public donation recipients used by exact, expiring account quotes; each independently confirmed donation worth at least $2 can mint another matching tradable Crypto Ball |
| `RESUPPLY_OPERATOR_CHECKOUT_ENABLED` | No | Gates the new prepaid $5 USD / 30-day Resupply operator checkout; keep `false` until a paid staging transaction and license check are reconciled, then activate its database product/offer as well |
| `COMMERCE_ETH_ADDRESS`, `COMMERCE_BTC_ADDRESS`, `COMMERCE_SOL_ADDRESS` | No | Paid checkout recipients, deliberately blank and separate from the supplied donation wallets until the operator explicitly chooses where business sales go |

The Illicit Corporation commerce audit, boundary map, API contract, and staged activation checklist are in [`support/COMMERCE-ARCHITECTURE.md`](support/COMMERCE-ARCHITECTURE.md). Arcade coins remain separate from money and Resupply plan entitlements.
| `TUMBLR_CONSUMER_KEY` / `TUMBLR_CONSUMER_SECRET` / `TUMBLR_CALLBACK_URL` | For Tumblr sign-in | OAuth 2 callback defaults to `<API_BASE_URL>/auth/tumblr/callback` |
| `TRAKT_*`, `ANILIST_*`, `MYANIMELIST_*` | Catalog only | Reserved application settings; these provider-specific flows are not advertised as working sign-ins yet |
| `RIOT_API_KEY` | For Riot API access | Server-owned Riot developer/production key; production RSO remains subject to Riot approval |
| `OPENWEATHER_API_KEY` | For profile weather | Shared weather API key. The user-selected location is stored separately |
| `FRONTEND_URL` | No | Where to redirect after successful login. Defaults to `https://illicit.page` |
| `ALLOWED_ORIGINS` | No | Comma-separated exact CORS origins, including the precise Woolgather/mmm.page publication URL when used. Wildcard tenant access is intentionally not allowed |
| `EMBED_ALLOWED_ORIGINS` | No | Comma-separated exact origins allowed to frame the app without becoming credentialed CORS origins; use this for Neocities, Tumblr, GitHub Pages, Cloudflare Pages, Hot Page, and other public wrappers |
| `API_BASE_URL` / `PUBLIC_API_URL` | No | Base URL for constructing OAuth callback URLs. Auto-detected from Railway if unset |

### OAuth dashboard callback URLs

New Illicit accounts are created through email/password registration. Social and
wallet authentication can sign into an already linked account, or link to the
signed-in account using a short-lived link ticket. An unknown identity never
creates a player or UID, and a link owned by another account returns a conflict.
Existing social accounts keep their current IDs and can add a local password
from Settings → Security.

Settings → Security supports up to ten additional recovery emails. Each requires
a six-digit verification code before it can receive password resets. Delivery
uses `RESEND_API_KEY` and `PASSWORD_RESET_FROM_EMAIL`; unavailable delivery keeps
new email verification disabled. Recovery emails are private, owned by one
account, and cascade with account deletion.

Cod.City Steam and Xbox sign-in both go through `/auth/codcity` (Xbox adds
`?provider=xbox`). The bridge returns a one-use launch ticket to Cod.City;
Microsoft's registered callback remains `/auth/xbox/callback`.

For the current Railway deployment, register these exact redirect/callback URLs with the providers. They must match byte-for-byte, with no trailing slash:

| Provider | Dashboard field | Exact value |
|---|---|---|
| Steam | OpenID return URL / callback | `https://illicit.up.railway.app/auth/steam/callback` |
| Google | Authorized redirect URI | `https://illicit.up.railway.app/auth/google/callback` |
| Discord | OAuth2 Redirects | `https://illicit.up.railway.app/auth/discord/callback` |
| Spotify | Redirect URI | `https://illicit.up.railway.app/auth/spotify/callback` |
| SoundCloud | Redirect URI | `https://illicit.up.railway.app/auth/soundcloud/callback` |
| Yandex ID | Redirect URI | `https://illicit.up.railway.app/auth/yandex/callback` |
| VK ID | Redirect URL | `https://illicit.up.railway.app/auth/vk/callback` |
| Battle.net | Allowed Callback URL | `https://illicit.up.railway.app/auth/battlenet/callback` |
| osu! | Application Callback URL | `https://illicit.up.railway.app/auth/osu/callback` |
| Strava | Authorization Callback Domain / redirect URI | `https://illicit.up.railway.app/auth/strava/callback` |
| Bitbucket | Callback URL | `https://illicit.up.railway.app/auth/bitbucket/callback` |
| Patreon | Redirect URI | `https://illicit.up.railway.app/auth/patreon/callback` |
| TikTok Login Kit | Redirect URI | `https://illicit.up.railway.app/auth/tiktok/callback` |
| Expanded providers | Redirect URI | `https://illicit.up.railway.app/auth/<provider>/callback`, where `<provider>` is one of the configured names in `.env.example` (for example `bungie`, `eve`, `huggingface`, `netlify`, `linear`, `school42`, `naver`, `kakao`, `salesforce`, `notion`, `box`, `dropbox`, or `etsy`) |

Google should also have `https://illicit.page` and `https://illicit.up.railway.app` in Authorized JavaScript origins. Discord's "Invalid OAuth2 redirect_url" and Google's `redirect_uri_mismatch` both mean the provider dashboard is not using the exact callback URL above.

Google is a private sign-in parent, not a public profile badge. On each Google sign-in the server attempts to resolve the signed-in user's own YouTube channel and Google Play Games player profile. Available child profiles appear below Google in Account Settings with separate visibility controls; a missing or disabled child API does not fail sign-in. Existing linked Google accounts need one fresh Google sign-in after this migration to populate the child snapshots.

### `resupply.locker` profile domain

Point `resupply.locker` at the Railway app if you want `https://resupply.locker/id/<username>` to render the profile widget directly. Add the custom domain in Railway first, then copy the exact DNS records Railway gives you into Hover:

| Host | Type | Value |
|---|---|---|
| `@` | Hover ALIAS/ANAME or Railway-provided root-compatible CNAME target | Use the CNAME/target value Railway shows |
| `@` or Railway-provided verification host | `TXT` | Use the verification token Railway shows |
| `www` | `CNAME` | Use the CNAME/target value Railway shows |

Railway currently requires both the CNAME-style routing record and the TXT ownership record. Requests can return `404` until the TXT record verifies and Railway issues HTTPS. If Hover does not allow a root CNAME/ALIAS style record, point only `www.resupply.locker` at Railway and redirect the root to `www`.

---

## API Reference

### Authentication — multi-provider OAuth

| Method | Path | Description |
|---|---|---|
| GET | `/api/auth/config` | Public, secret-safe auth provider status and missing Railway env var names |
| POST | `/api/auth/link-ticket` | Issue a two-minute, one-use account-linking ticket; login tokens are never placed in OAuth URLs |
| GET | `/auth/steam` | Redirect to Steam OpenID login |
| GET | `/auth/steam/callback` | Steam redirects here after login |
| GET | `/auth/google` | Redirect to Google OAuth2 login with read-only YouTube and Play Games profile scopes |
| GET | `/auth/google/callback` | Google redirects here after login |
| PATCH | `/api/me/google-profile-display` | Toggle YouTube or Google Play Games profile visibility without exposing the parent Google identity |
| GET | `/auth/discord` | Redirect to Discord OAuth2 login |
| GET | `/auth/discord/callback` | Discord redirects here after login |
| GET | `/auth/yandex` | Redirect to Yandex ID login |
| GET | `/auth/yandex/callback` | Yandex redirects here after login |
| GET | `/auth/vk` | Redirect to VK ID OAuth 2.1 login with PKCE |
| GET | `/auth/vk/callback` | VK redirects here with the authorization code and device ID |
| GET | `/auth/battlenet`, `/auth/osu`, `/auth/strava` | Start game/activity OAuth sign-in or authenticated account linking |
| GET | `/auth/bitbucket`, `/auth/patreon`, `/auth/tiktok` | Start developer/creator/social OAuth sign-in or authenticated account linking |
| GET | `/auth/riot`, `/auth/gitlab`, `/auth/digitalocean`, `/auth/heroku` | Start approved game/developer OAuth sign-in or account linking |
| GET | `/auth/linkedin`, `/auth/entra`, `/auth/slack`, `/auth/atlassian` | Start professional/workspace OAuth sign-in or account linking |
| GET | `/auth/pinterest`, `/auth/line`, `/auth/apple` | Start lifestyle OAuth sign-in or account linking |
| GET | `/auth/bungie`, `/auth/eve`, `/auth/huggingface`, `/auth/netlify`, `/auth/school42` | Start game/developer OAuth sign-in or authenticated account linking |
| GET | `/auth/naver`, `/auth/kakao`, `/auth/salesforce`, `/auth/box` | Start regional/enterprise OAuth sign-in or authenticated account linking |
| GET | `/auth/linear`, `/auth/notion`, `/auth/dropbox`, `/auth/etsy` | Link a workspace or shop to an existing account; never primary sign-in |
| GET | `/auth/stripe`, `/auth/paypal`, `/auth/coinbase` | Link a finance account to an already signed-in Illicit account; never primary sign-in |
| GET | `/auth/{provider}/callback` | Finish the corresponding provider flow using the exact registered callback URL |
| GET | `/auth/spotify` | Link Spotify to an existing signed-in account |
| GET | `/auth/spotify/callback` | Spotify redirects here after account linking |
| GET | `/auth/soundcloud` | Link SoundCloud to an existing signed-in account |
| GET | `/auth/soundcloud/callback` | SoundCloud redirects here after account linking |
| POST | `/api/auth/register` | Create a local Illicit account with login username, recovery email, and hashed password |
| POST | `/api/auth/local` | Sign in with local username/email and password |
| POST | `/api/auth/2fa/verify` | Finish a five-minute, one-use TOTP challenge with a six-digit authenticator code or recovery key |
| POST | `/api/auth/recovery/request` | Request a generic, anti-enumeration email or SMS reset challenge |
| POST | `/api/auth/recovery/reset` | Consume an email/SMS challenge or one-time recovery key, reset the password, and revoke old sessions |
| GET | `/api/me` | Get current user profile. Requires `Authorization: Bearer <token>` |
| POST | `/api/me/credentials` | Set or update local login username, recovery email, display name, and password |
| GET | `/api/me/recovery` | Read masked recovery status and remaining one-time key count |
| POST | `/api/me/recovery-codes` | Revoke unused keys and generate eight new one-time recovery keys; plaintext is returned once |
| POST | `/api/me/phone/request`, `/api/me/phone/verify` | Verify an E.164 phone number when Twilio is configured |
| GET | `/api/me/2fa` | Read authenticator-app status and remaining recovery-key count |
| POST | `/api/me/2fa/setup`, `/api/me/2fa/enable` | Create an encrypted pending TOTP secret, return a local QR data URL, and enable it after code verification |
| DELETE | `/api/me/2fa` | Disable TOTP after a valid authenticator code or one-time recovery key |
| GET | `/api/me/identities` | List linked Steam/Google/Discord/local identities |
| PATCH | `/api/me/identity-display` | Toggle whether a linked identity appears on the public profile |
| POST | `/api/me/refresh-b1` | Re-sync the authenticated user's `:B1:` Steam emote count and cached SAR level |
| POST | `/api/me/refresh-sar` | Re-sync the authenticated user's Super Animal Royale level from royale.pet |
| POST | `/api/logout` | Invalidate the current session token |

Steam, Google, Discord, Yandex, VK, WalletConnect, and local credentials can link to the same player account via the `auth_identities` table. WalletConnect requires a deployed Project ID, the Railway iframe origin on its Reown allowlist, and a signed, one-use SIWE challenge; it never requests a transaction. Spotify, SoundCloud, Stripe, PayPal, and Coinbase are deliberately link-only and cannot become login methods. PSN and WeChat remain visibly disabled until partner-approved login details exist. Steam inventory emotes refresh automatically during Steam authentication; there is no separate emote-sync action.

Authenticator-app 2FA uses the open TOTP standard from RFC 6238, so Google Authenticator, Authy, Microsoft Authenticator, 1Password, and compatible apps work without an Authy API account or recurring provider cost. TOTP secrets and pending setup secrets are AES-256-GCM encrypted at rest. Sign-in challenges expire after five minutes, are one-use, stop after five failed attempts, and reject reuse of an already accepted time counter. QR images are generated locally with the pinned `qrcode` package; secrets are not sent to a third-party QR service. Existing one-time recovery keys are accepted as the backup factor and are consumed when used.

Linked Steam accounts also receive a cached Super Animal Royale level lookup. The level bonus is additive with the existing `:B1:` bonus on coin-earning paths, is capped by configuration, and never blocks an award when the third-party stats service is unavailable.

---

### Music, radio, and game presence

| Method | Path | Description |
|---|---|---|
| POST | `/api/music/resolve` | Validate a Spotify, SoundCloud, Yandex Music, YouTube/YouTube Music, Apple Music, Deezer, or Mixcloud URL and return its allowlisted embed URL |
| GET / PUT / DELETE | `/api/music/presence` | Read, update, or clear the signed-in user's listening presence |
| GET | `/api/music/spotify/current` | Refresh official Spotify currently-playing state for a linked account |
| GET | `/api/radio/stations` | Search healthy HTTPS Radio Browser streams by name, state, and country code |
| PUT / DELETE | `/api/game/presence` | Publish or clear the active built-in Arcade game |

Public profiles and the leaderboard expose fresh music/game metadata only when Profile Activity is public. Steam game state is refreshed through `GetPlayerSummaries`; recent WEBFISHING activity and the active browser Arcade game provide fallbacks. Audio bytes are never stored in Postgres.

Linked EVM wallets can optionally expose a read-only, multi-chain profile portfolio. Balance and NFT visibility are separate privacy controls, and a verified owned NFT may be selected as the profile picture without publishing the wallet address. The server uses Alchemy's Portfolio API when `ALCHEMY_DATA_API_KEY` is set, filters spam and untrusted NFT media, and never accepts private keys or signing authority. TripCoin appears in Stats only when its exact network and contract are configured; the server never infers an asset by ticker alone.

Yandex ID is used only for account identity. Yandex Music playback uses the public album/track iframe format; the app does not claim an undocumented consumer playback API. YouTube uses the privacy-enhanced iframe player, while Apple Music, Deezer, and Mixcloud use their public web widgets. Provider iframe origins must remain synchronized in both the HTML meta CSP and the server CSP header.

---

### External API connections

Account Settings contains one catalog for Monkeytype, Last.fm, ListenBrainz, YouTube, Battle.net, Riot, Bluesky, Mastodon, Tumblr, GitLab, Bitbucket, Patreon, Ko-fi, Plex, Jellyfin, Navidrome, TikTok, osu!, Trakt, Strava, Letterboxd, Duolingo, Chess.com, Lichess, AniList, MyAnimeList, GitHub activity, weather, Home Assistant, Nintendo, PlayStation, Spotify, SoundCloud, Yandex Music, and Radio Browser. The catalog distinguishes working linked accounts, per-user tokens, Railway app credentials, public-profile-only connections, and partner-gated/unavailable APIs.

The settings UI keeps one-click OAuth providers in Account & OAuth and places manual usernames, personal API credentials, and site-managed widgets in a separate API keys & data widgets section. Weather resolves the saved location through OpenWeather only when the user saves or explicitly refreshes it, then stores a profile-safe current-condition snapshot; there is no weather cron and the Railway API key is never sent to the browser.

Monkeytype is the first fully verified personal-key adapter. It sends the saved secret only as the official `Authorization: ApeKey ...` header, imports stats/personal-best/streak data, and exposes the normalized result in Type Run and public profiles when the user enables display. Other personal tokens are encrypted and stored for their named provider but are not claimed as live-synced until a provider adapter exists.

| Method | Path | Description |
|---|---|---|
| GET | `/api/integrations/catalog` | Public provider capabilities and missing Railway variable names; never returns values |
| GET | `/api/me/api-connections` | Current user's connection state with credentials reduced to a boolean |
| PUT | `/api/me/api-connections/:provider` | Save a profile/token connection; verifies Monkeytype ApeKeys immediately |
| POST | `/api/me/api-connections/:provider/refresh` | Refresh a provider with a live verifier (currently Monkeytype) |
| DELETE | `/api/me/api-connections/:provider` | Remove the connection and its encrypted credential |

#### Client-fetched profile widgets

The `players.chaotic_integrations` JSONB column contains public handles only. The existing public-profile endpoint reads and allowlists those handles from Supabase/Postgres, then the browser fetches the external metrics on demand. There is no background job, cron task, server-side scraper, or stored API token for these widgets. Direct browser requests are attempted first; `https://allorigins.win` is used only as a fallback when a public API blocks CORS. Results stay in a five-minute in-memory browser cache.

Supported keys are `github`, `gitlab`, `chesscom`, `lichess`, `listenbrainz`, and `codewars`:

```json
{
  "github": { "enabled": true, "username": "mobs2r" },
  "gitlab": { "enabled": true, "username": "example" },
  "chesscom": { "enabled": true, "username": "example" },
  "lichess": { "enabled": true, "username": "example" },
  "listenbrainz": { "enabled": true, "username": "example" },
  "codewars": { "enabled": true, "username": "example" }
}
```

Only those provider names and their fixed official HTTPS API hosts are accepted. Do not place access tokens, email addresses, arbitrary URLs, or private profile data in this object. To configure a profile directly in Supabase, edit the player's `chaotic_integrations` JSON value; `support/start-up.sql` adds the column non-destructively for existing databases.

---

### Public — website origin required (`Origin` header checked against allowlist`)

| Method | Path | Description |
|---|---|---|
| GET | `/api/public/leaderboard` | Top players by balance (respects `hide_from_leaderboard`) |
| GET | `/api/public/global-stats` | Aggregate economy stats (total supply, player count, etc.) |
| GET | `/api/public/b1count/:steamId` | Get a player's `:B1:` Steam emote count and last sync time |
| GET | `/api/public/player-emotes/:steamId` | Get all tracked emote counts for a player |
| GET | `/api/public/top-emotes` | Leaderboard of most-used emotes across all players |
| GET | `/api/public/profile/:accountId` | Public profile by internal account id |
| GET | `/api/public/profile/username/:username` | Public profile by login/display username |
| GET | `/id/:username` | Profile deep link route for `resupply.locker` / Railway-hosted widget |

---

### Game (session token required — `Authorization: Bearer <token>`)

These are used by the illicit.page web arcade. All endpoints verify the player's session token and operate on their account.

| Method | Path | Description |
|---|---|---|
| POST | `/api/game/deduct-coins` | Deduct coins from the authenticated player (bets, entries, purchases) |
| POST | `/api/game/send` | Transfer coins from the authenticated player to another player |
| POST | `/api/game/pachinko-score` | Submit a pachinko landing score for coin payout |
| GET | `/api/game/daily-spin` | Get the player's daily spin status (availability, history) |
| POST | `/api/game/daily-spin` | Claim the daily spin reward |
| POST | `/api/game/typing/start` | Issue a signed, account-bound typing challenge |
| POST | `/api/game/typing/submit` | Verify and store one typing result, then settle any capped reward |
| GET | `/api/game/typing/stats` | Get personal bests, recent runs, accuracy, today's unlimited earnings, input device, and optional Monkeytype comparison stats |
| POST | `/api/game/typing/races/quickplay` | Match racers using identical passage settings |
| POST | `/api/game/typing/races` | Create a private race lobby and share its six-character code |
| POST | `/api/game/typing/races/:code/join` | Join a private race lobby |
| POST | `/api/game/typing/races/:code/start` | Start a host-controlled private race |

**Lottery**

| Method | Path | Description |
|---|---|---|
| GET | `/api/lottery/current` | Get the current active lottery draw |
| POST | `/api/lottery/buy` | Purchase a lottery ticket for the current draw |

**Inventory & Shop**

| Method | Path | Description |
|---|---|---|
| GET | `/api/inventory` | Get the authenticated player's full inventory |
| GET | `/api/inventory/overview` | Get material balances, deterministic recipes, workshop progress, and Codex discovery totals |
| PATCH | `/api/inventory/:instanceId/preferences` | Favorite, protect, or nickname one owned item instance |
| POST | `/api/inventory/equip` | Equip or unequip an inventory item |
| POST | `/api/inventory/repair` | Repair a worn Arcade item with coins or a Repair Kit |
| POST | `/api/inventory/use` | Use a consumable item (applies effects, deducts uses) |
| POST | `/api/inventory/salvage/quote` | Validate selected instances and return an exact, signed five-minute material quote |
| POST | `/api/inventory/salvage/commit` | Revalidate and commit a quoted salvage operation |
| POST | `/api/inventory/workshop/craft` | Spend materials on a deterministic workshop recipe |
| GET | `/api/inventory/effects` | Get active item effects for the authenticated player |
| GET | `/api/arcade/shop` | Get the canonical daily, nightly, weekly, and utility shop rotation |
| POST | `/api/arcade/buy` | Purchase an item from the active canonical rotation; `/api/shop/items` and `/api/shop/buy` remain compatibility aliases |

**Social**

| Method | Path | Description |
|---|---|---|
| GET | `/api/friends` | Get the authenticated player's friends list with statuses |
| POST | `/api/friends/add` | Send a friend request to another player |
| POST | `/api/friends/accept` | Accept a pending friend request |
| DELETE | `/api/friends/remove` | Remove or block a friend |

**Quests & Achievements**

| Method | Path | Description |
|---|---|---|
| GET | `/api/quests/daily` | Get today's daily quests and the player's progress |
| POST | `/api/quests/claim` | Claim the coin reward for a completed daily quest |
| GET | `/api/achievements` | Get all achievements and the player's progress |

**Settings**

| Method | Path | Description |
|---|---|---|
| GET | `/api/settings` | Get the authenticated player's saved settings |
| POST | `/api/settings` | Save player settings (JSONB blob) |

---

### Private — game server API key required (`X-Api-Key` header)

These endpoints are for game server backends. Do not expose your `API_SECRET` to clients.

**Economy**

| Method | Path | Description |
|---|---|---|
| POST | `/api/private/add` | Add IllicitCoins to a player's balance; auto-creates the player if new |
| POST | `/api/private/deduct` | Deduct IllicitCoins (returns 400 if balance insufficient) |
| GET | `/api/private/balance/:accountId` | Read a player's IllicitCoin balance for server-side economy mirroring |
| POST | `/api/private/refresh-emotes` | Force a re-sync of a player's Steam emote counts |

**Moderation**

| Method | Path | Description |
|---|---|---|
| POST | `/api/private/hide-player` | Hide a player from leaderboard and search results |
| POST | `/api/private/unhide-player` | Restore a hidden player to public visibility |

**B1 Emote System**

| Method | Path | Description |
|---|---|---|
| POST | `/api/private/set-b1` | Manually set a player's B1 emote count |
| POST | `/api/private/set-b1-classid` | Update the global B1 ClassID used for emote detection |

**Inventory & Shop Management**

| Method | Path | Description |
|---|---|---|
| POST | `/api/private/create-item` | Create or update a universal item definition; supports domain, category, stack policy, collection, tags, capabilities, and progression metadata |
| POST | `/api/private/add-inventory-item` | Grant an item directly to a player's inventory |
| GET | `/api/private/inventory/:steamId` | Read active inventory and loadout for a server-side integration |

---

### WebSocket — real-time game state

Connect to `wss://your-app.up.railway.app` and send/receive JSON messages.

**Pachinko**

| Message type (send) | Description |
|---|---|
| `pachinko_join` | Subscribe to pachinko state broadcasts |
| `pachinko_leave` | Unsubscribe |
| `pachinko_drop` | Drop a ball (deducts bet, triggers physics simulation) |

| Message type (receive) | Description |
|---|---|
| `pachinko_snapshot` | Full game state: all active balls, positions, velocities, viewer count |
| `pachinko_drop` | Broadcast when any player drops a ball |
| `pachinko_score` | Broadcast when a ball lands with score and balance update |
| `pachinko_bet_accepted` | Confirmation of a bet with new balance |
| `pachinko_error` | Error response |

**Roulette**

| Message type (send) | Description |
|---|---|
| `roulette_join` | Subscribe to roulette state |
| `roulette_leave` | Unsubscribe |
| `roulette_bet` | Place a bet during the betting phase |

| Message type (receive) | Description |
|---|---|
| `roulette_snapshot` | Current phase, timer, and open bets |
| `roulette_spin` | Spin result, payouts, next spin timer |
| `roulette_bet_accepted` | Bet confirmation with new balance |
| `roulette_error` | Error response |

---

### Utility

| Method | Path | Description |
|---|---|---|
| GET | `/health` | Railway-safe liveness check. Always returns HTTP 200 while Node can answer; the payload still reports database readiness and any degraded checks |
| GET | `/ready` | Strict application readiness check. Returns HTTP 200 only after Postgres, schema, parameter-reuse, and auth-session checks pass; otherwise HTTP 503 |

---

## Deploying to Railway

1. Fork or push this repo to GitHub.
2. In Railway, click **New Project → Deploy from GitHub repo** and select the repo.
3. Railway will detect `package.json` and run `npm start` automatically.
4. Go to **Variables** and add `DATABASE_URL`, a 32+ character `API_SECRET`, and a different 32+ character `SESSION_SECRET`.
5. Add the relevant OAuth variables for each provider you want enabled.
6. Set `FRONTEND_URL` to `https://illicit.page` (or your frontend URL).
7. Railway will redeploy on every push to the default branch.
8. Run [`support/start-up.sql`](support/start-up.sql) against a new Supabase database once to initialize all tables.
9. Run `npm run check` before deployment. It validates server and inline-script syntax, every web-embed contract, route duplication, authentication declarations, dependency use, the read-only WEBFISHING public endpoint, and server/browser shop-catalog consistency.
10. With a PostgreSQL connection string loaded, run `npm run check:postgres`. It executes four parameter-reuse query shapes against temporary tables inside a rolled-back transaction, so it verifies PostgreSQL parsing without touching application rows.

Railway does not create secret variables from code. Add provider secrets in the Railway dashboard:
`STEAM_API_KEY` (or `STEAM_WEB_API_KEY`), `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`,
and `DISCORD_CLIENT_ID` + `DISCORD_CLIENT_SECRET`. The server also accepts the OAuth alias names listed above.

---

## Local Development

```bash
npm install
npm start
```

The server listens on `PORT` (default `3000`). Copy `.env.example` to `.env` and fill in your credentials. Development can use the documented fallbacks; production fails fast unless `DATABASE_URL`, `API_SECRET`, `SESSION_SECRET`, and an HTTPS public API origin are configured safely.

---

## Database Schema Summary

For a new fork or empty Supabase project, run [`support/start-up.sql`](support/start-up.sql) once. It creates the foundational economy tables and applies every current authentication, inventory, promo, Season 0, and milli-coin upgrade in one transaction. Existing deployments also apply compatible schema additions during the normal server bootstrap after redeploy.

For an existing CrabCoin database that already includes the cached SAR-level and Type Run schema from commit `ab383aa`, apply the single local `support/continued-dev.sql` migration. It contains only later additive changes, is transactional, and is safe to rerun after an interrupted deployment.

Key tables:

- `players` — core account record; holds balance, username, avatar, admin flag, local login username, recovery email, password hash, encrypted TOTP state, and the cached SAR level snapshot
- `auth_identities` — one row per provider per player; supports Steam, Google, Discord, and local credentials
- `auth_totp_setups` / `auth_two_factor_challenges` — short-lived encrypted setup state and hashed, one-use second-factor login challenges
- `account_recovery_codes` / `account_recovery_challenges` — hashed one-time recovery keys and short-lived email/SMS reset challenges
- `web_sessions` — configured-lifetime session tokens issued only after all required sign-in factors pass
- `transactions` — full audit log of every balance change
- `items` — universal definitions with domain, category, stack policy, collection key, tags, capabilities, progression, and legacy-compatible JSONB presentation data
- `user_inventory` — durable per-copy ownership with instance UUID, preferences, binding, mastery, use count, traits, provenance, acquisition/condition history, and legacy paint metadata
- `inventory_materials` — compact account material balances used by deterministic recipes
- `inventory_discoveries` — account Codex history, acquisition/craft/salvage totals, and peak mastery by item definition
- `inventory_events` — append-only acquisition, salvage, and crafting history for item provenance/auditing
- `inventory_workshop_progress` — account workshop XP, level, and lifetime craft/salvage counters
- `promo_codes` / `promo_code_redemptions` — transactional coin or Genuine-item rewards with per-account and global redemption limits; add active promo strings privately in Supabase, not in source. For hidden coupons, store a non-secret label in `code` and the SHA-256 hash of the uppercased redeem string in `code_hash`.
- `shop_items` — retained only for legacy schema compatibility; live rotations come from the canonical source catalog
- `active_effects` — time- or use-limited item effects currently applied to a player
- `daily_spins` — spin history and cooldown tracking
- `pachinko_scores` — per-ball landing scores
- `lottery_draws` / `lottery_tickets` — jackpot draw management
- `webfishing_profiles` / `webfishing_item_definitions` / `webfishing_season_stats` — WEBFISHING profile overlay, synced item definitions, in-game presence, and Season 0 compendium stats
- `daily_quests` / `user_daily_quests` — per-day quest progress
- `achievements` / `user_achievements` — persistent achievement tracking
- `player_emotes` — Steam emote count tracking (used for the B1 bonus multiplier system)
- `friends` — friend relationships with `pending` / `accepted` / `blocked` states
- `user_settings` — arbitrary per-player settings JSONB
- `app_config` — runtime configuration key/value store

---

## Game Server Integration — Quick Start

Any server with an HTTP client and your `API_SECRET` can integrate in minutes.

**GMod Lua example:**
```lua
local API_URL = "https://your-app.up.railway.app"
local API_KEY = "your_api_secret_here"

-- Award coins on kill
hook.Add("PlayerDeath", "IllicitCoins_OnKill", function(victim, inflictor, attacker)
  if not IsValid(attacker) or not attacker:IsPlayer() then return end
  local steamId = attacker:SteamID64()

  http.Post(API_URL .. "/api/private/add", {
    steam_id = steamId,
    amount = 50,
    reason = "kill_reward"
  }, function(body)
    print("[Illicit] Coins awarded to " .. attacker:Nick())
  end, nil, { ["X-Api-Key"] = API_KEY })
end)
```

**Node.js / fetch example:**
```js
await fetch("https://your-app.up.railway.app/api/private/add", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Api-Key": process.env.API_SECRET },
  body: JSON.stringify({ steam_id: "76561198...", amount: 100, reason: "quest_complete" })
});
```


## Cod.City Xbox game-license verification

Microsoft profile login remains unchanged. Xbox license access is a separate,
explicit consent in Cod.City Settings, bound to an already signed-in Illicit ID.
It reuses the registered `/auth/xbox/callback`; no new callback URI is needed.
The consenting licensing account can differ from the Microsoft profile account;
it never replaces that profile identity or creates another Illicit ID.

Configure these **only on the Omerta backend**, never the Cod.City frontend:

| Variable | Value |
| --- | --- |
| `CODCITY_XBOX_LICENSE_ENABLED` | `true` permits checks; it does not declare Microsoft product visibility or ownership. |
| `CODCITY_XBOX_LICENSE_SANDBOX` | `RETAIL` for real Xbox accounts. |
| `CODCITY_XBOX_PFX_BASE64` | Base64 bytes of the password-protected Business Partner PFX, including its certificate chain. |
| `CODCITY_XBOX_PFX_PASSWORD` | That PFX's password; enter privately in Railway. |
| `CODCITY_XBOX_LICENSE_CATALOG` | `bundled` loads the checked-in public Microsoft catalog, including CoD editions and DLC. |
| `CODCITY_XBOX_LICENSE_PRODUCTS` | Optional exact required-game overrides; `{}` uses the bundled bindings. |

`XBOX_CLIENT_ID`, `XBOX_CLIENT_SECRET`, and `XBOX_CALLBACK_URL` use the existing
Microsoft application. Do not mix `User.Read` with Xbox scopes: the new consent
requests only `xboxlive.signin xboxlive.offline_access`, with PKCE and a one-use,
session-bound state. The ordinary Graph login retains its existing scope.

Product configuration is an object keyed by `cod3`, `cod4`, `waw`, `black-ops`,
and `mw3`. Each value is an array of entries with `productId` (12-character Store
ID), `skuId` (4-character SKU), `platform: "Xbox"`, and
`visibilityConfirmed: false`. Only set that flag true after Microsoft/product-owner
configuration independently confirms this service's product visibility. It is
not required to attempt a check. Unmapped/empty visibility results are unconfirmed,
not proof of non-ownership. No title IDs or SKU defaults are guessed; no Game Pass subscription ID unlocks a base game, and
cross-platform/content-delivery permission is not inferred from ownership.

The bundled catalog is a generated snapshot of public US/CA Xbox storefront
search results, per-game add-on channels, and Microsoft DisplayCatalog SKU data.
Refresh with `npm run refresh:xbox-catalog` and review its coverage warnings before
committing. It includes Microsoft PC and console editions; it is not a complete
archive of delisted products, every region, Steam or PlayStation products.
Trial/demo SKUs are excluded. Each product retains its authoritative public
catalog URL. No prices, descriptions, game packages or personal data are stored.

Settings provides a searchable games/DLC/currency list with individual SKU
statuses. Catalog checks are bounded and batched; an unavailable optional batch
does not erase a valid required-game result. Microsoft permission/rate errors
remain unavailable, and unconfirmed visibility never becomes a missing-license
claim. Currency checks require positive quantity, never grant permanent content,
and never consume balances. A DLC, bundle upgrade or newer game does not replace
one of the five code-owned required legacy base-game bindings.

The service signs XSAS, Xbox user-token, XSTS and Collections requests using an
ephemeral ES256 proof key. Only XSAS receives the client TLS certificate. Tokens
are encrypted using the existing server credential encryption in `oauth_tokens`
under `codcity_xbox_licenses`; no XUID, user hash or Microsoft response body is
persisted. Queries are deduplicated/cached per account, never shared across users.
Disconnect removes the token grant. No database schema change is required.

Runtime diagnostics use `Cod.City Xbox request` with fixed stage/outcome labels,
elapsed time, HTTP status, numeric Xbox error codes and UUID request IDs only.
TLS errors are reduced to fixed categories. Never add raw responses, headers,
tokens, XUIDs, account identifiers, certificates or passwords to those logs.
Ordinary successful grant reads are not logged.

The exact product and SKU must be an active, non-trial base-game entitlement
with valid start/end dates. Purchase and subscription-derived entitlements are
both accepted; revoked, expired, missing, DLC-only and unknown entries are not.
Partial results never satisfy the existing all-required-titles gate. Provider
errors/permissions failures remain distinct from an empty successful query.
Hosted asset delivery remains independently blocked without distribution
permission, even if game-license verification succeeds.

Validation: `npm run check:xbox-licenses` uses Microsoft-response fixtures, not
real credentials or evidence of publisher approval. After approval/configuration,
test a permitted account, a non-entitled account, revocation/expiry, reconnect,
and a second account before enabling the service publicly.

Microsoft references:
- [Website Xbox sign-in](https://learn.microsoft.com/en-us/gaming/gdk/docs/services/fundamentals/s2s-auth-calls/service-authentication/live-website-authentication)
- [Signed server calls](https://learn.microsoft.com/en-us/gaming/gdk/docs/services/fundamentals/s2s-auth-calls/s2s-calls/live-title-service-calls-xbox-live)
- [Product visibility and service authentication](https://learn.microsoft.com/en-us/gaming/gdk/docs/store/commerce/service-to-service/xstore-authenticating-your-service)
- [Collections publisherQuery](https://learn.microsoft.com/en-us/gaming/gdk/docs/store/commerce/service-to-service/microsoft-store-apis/xstore-v9-query-for-products)
