<h1 align="center">Created by: Whacko Mastermind</h1>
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

# Illicit API

A unified cross-platform currency & economy system powering [illicit.page](https://illicit.page) — tracks player balances, runs live arcade games in the browser, handles multi-provider authentication (Steam, Google, Discord), and exposes a clean private API for any game server to plug into. Built with Node.js, Express, Supabase (PostgreSQL), and WebSockets.

---

## Overview

IllicitCoins are a persistent virtual currency earned and spent across every platform connected to the Illicit API. Players accumulate coins through web arcade games at [illicit.page](https://illicit.page), daily rewards, and in-game activity — then spend them in the shop, at the lottery, or carry them across into supported game integrations. One account, one wallet, everywhere.

Deployment scope is intentionally simple:
- **Front-end:** [mmm.page](https://mmm.page/) hosts a small Code Embed shell; Railway serves the full application document inside it
- **API middle-man:** this Railway Node app, centered on the existing `server.js`
- **Back-end database:** Supabase Postgres

Do not paste the full 1 MB+ `index.html` document into mmm.page. Full document tags, global `html`/`body` styles, and mmm.page's desktop-sized canvas block conflict on portrait screens. Paste the contents of [`support/mmm-page-embed.html`](support/mmm-page-embed.html) into the mmm.page Code Embed instead. It is a small responsive iframe shell; `index.html` remains the compressed Railway-hosted app and activates its host-safe layout through `?embed=mmm`. Embedded OAuth uses an origin-checked popup handoff so sign-in does not replace the mmm.page canvas. The legacy direct-paste path also has a viewport escape rule so an existing block can be updated before it is replaced.

The iframe shell forwards the published page's query string and hash to Railway and mirrors in-app route changes back into the outer URL. Naked route links such as `/?art`, `/?arcade`, `/?music`, `/?stats`, `/?shop`, and `/?loadout`, plus profile links such as `/?id=1`, therefore work on both the Railway document and the published illicit.page wrapper. Keep the shell's origin check when changing the Railway domain.

The mmm.page Code Embed is a separately published wrapper: pushing this repository or redeploying Railway does not update it. Whenever [`support/mmm-page-embed.html`](support/mmm-page-embed.html) changes, replace the entire live Code Embed with that fragment and publish the mmm.page site. A static iframe containing only `?embed=mmm` will load the app, but it will silently discard `illicit.page` query routes such as `?art` and `?id=1`.

---

## Current Test Lane

The public experience is intentionally narrower than the long-term integration catalogue. Promote one lane only after it passes the previous lane:

1. **Web arcade + wallet** — sign-in, balance, rewards, inventory, transactions, and reconnect behavior.
2. **Community chat + Steam emotes** — public chat, DMs, moderation, owned-emote sync, reactions, mobile portrait layout, and keyboard access.
3. **WEBFISHING** — confirm the website wallet/avatar appears in game while the native save remains untouched underneath.
4. **Garry's Mod** — confirm server-side balance reads and audited rewards/deductions with no API key in client files.
5. **Counter-Strike** — test the SFW wallet/inventory bridge only after the first two game paths are dependable.

Twitch and Kick emotes remain a later entitlement layer. Their future adapters must verify account ownership and current subscription access server-side through Railway before returning provider emotes to chat. Adult-only modules remain a separate, verified 18+ session and are not part of this test lane. Signed adult-session proofs expire after 12 hours, are tied to the current login token, remain browser-session scoped, and are rechecked by every adult API/chat surface.

### Universal Inventory Model

The inventory is intentionally game-neutral. A new player only needs the Backpack actions: equip, favorite, protect, and inspect. Optional depth unfolds through item nicknames, provenance, deterministic condition, use-based mastery, collection discovery, exact salvage quotes, workshop materials, and recipes with known outputs. Counter-Strike-style float, paint, and trade-up fields remain as compatibility metadata, but no single game's economy defines the public inventory language.

Workshop salvage is not a loot box. The API quotes the exact material return, signs that quote for five minutes, re-locks and revalidates every item at commit time, and requires a separate confirmation. Equipped, favorite, protected, bound, default, Genuine, and Vintage items are excluded. Workshop outputs are deterministic and do not touch native connected-game saves.

---

## Platform Integrations

The private API is designed to plug into any game server or runtime. Supported integration targets share the same core contract: server-side code authenticates with `X-Api-Key`, maps game events into balance or inventory changes, and keeps every mutation auditable through `transactions`, `user_inventory`, `items`, and `active_effects`.

Thin integration snippets live in [`support/integrations`](support/integrations/README.md) and can also be served from a running API at `/support/integrations`. They are examples for existing game servers/mods to call the one Railway API, not separate replacement backends.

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

**Garry's Lock / Locked Launch**
The files in `support/garrys_lock` connect a Garry's Mod server to a temporary Locked Launch tracking session. Chaster OAuth tokens remain encrypted in the API database; the addon receives a per-session bridge token, displays read-only synchronized lock state, and forwards server/player events for auditing. Ending tracking never changes or unlocks the Chaster lock. PiShock is currently a profile/audit-event bridge and Lovense is profile-only; neither integration sends device commands.

**Counter-Strike (CS:S / CS:GO / CS2)**
Counter-Strike servers can connect through framework-specific compatibility layers: SourceMod for CS:S and legacy CS:GO, CounterStrikeSharp for CS2, and a plain HTTP bridge for custom game coordinator or private server stacks. These layers can mirror IllicitCoin balances into server-side economy state, award match or kill rewards, charge entry fees, and grant account-linked inventory items. The `user_inventory` and `items` tables support `color_data` and `properties` JSONB columns for skin metadata such as paint data, sticker data, rarity, float-like values, unlock source, and custom server state. See [`support/integrations/counter_strike`](support/integrations/counter_strike/README.md).

The CS2 game detail also contains **Chaster-Strike**, with a direct route at `/chaster-strike` that opens the same full application shell. It uses the existing Omerta login and session; after signing in normally, a user completes the existing 18+ check, links Steam and Chaster through Connected Accounts, and connects Steam match history with the revocable Game Authentication Code and Most Recently Completed Match Token from [CS2 Personal Game Data](https://steamcommunity.com/my/gcpd/730/?tab=authcodes). Credentials and sharing codes are AES-GCM encrypted at rest; only masked token hints return to the browser. The API follows Valve's `GetNextMatchSharingCode` chain into a private queue, stores minimal wearer/keyholder snapshots from Chaster, and reuses the existing `auth_identities` rows for linked Steam and Chaster profiles.

An authenticated adult user can analyze a queued token, paste a sharing code, or upload a decompressed `.dem`, select one player and a consequence preset, review kills/deaths/KD/rounds/MVPs, and explicitly approve any Chaster action. The native demo parser runs in an isolated child process, uploads are streamed to temporary disk, results are stored in `chasterstrike_demo_logs`, and a result can claim its remote action only once. Valve's match-history API enumerates sharing codes but does not return demo bytes, so sharing-code analysis still needs `CS2_DEMO_RESOLVER_URL`; direct `.dem` uploads work without one.

**FiveM / RedM / AltV**
GTA V and Red Dead Redemption 2 multiplayer frameworks can connect through server-side Lua or JS HTTP clients. Resource scripts can mirror IllicitCoin balances into ESX/QBCore/VORP-style economy state, reward or deduct coins for jobs, races, heists, shop purchases, bounties, playtime, and server events, and use the shared wallet across multiple servers. See [`support/integrations/fivem_redm_altv`](support/integrations/fivem_redm_altv/README.md).

**WEBFISHING (Lure / GDWeave / BepInEx)**
WEBFISHING compatibility layers treat IllicitCoins and the Illicit WEBFISHING profile as the only source of truth. Because WEBFISHING is a public client mod, it does not ship `API_SECRET`; instead it verifies the local Steam session with Steam, maps that Steam profile to an existing linked Illicit account, or creates a Steam-backed Omerta profile on first launch. The mod preserves native WEBFISHING save data in the background, skips the tutorial flow while enabled, overlays the Illicit profile, and only allows Resupply Locker / Illicit API players into the shared economy path. If the mod is disabled later, the player's native WEBFISHING save can still be used outside the Illicit economy. Scoped WEBFISHING endpoints handle balance mirroring, public read-only SteamID balance discovery, active in-game presence, Season 0 stats/compendium sync, profile/avatar loadout, item definitions, condition/wear/repair, trade offers, fish sales, shop purchases, and server membership checks. Synced profiles receive Simple Fishing Rod as WEBFISHING starter inventory proof. The game money display is derived from CrabCoin and rounded up for WEBFISHING's integer money UI. Server-side Steam ticket validation requires a Steam key authorized for WEBFISHING ticket auth. See [`support/integrations/webfishing_lure`](support/integrations/webfishing_lure/README.md).

**Minecraft**
Minecraft integration works through a Paper/Vault economy provider for plugins such as Towny, Factions, shop plugins, and Essentials-style economy commands; a Fabric/Forge helper for server mods; and a Bedrock proxy helper for non-Java servers. Servers can mirror IllicitCoin balances and reward coins for playtime, kills, achievements, quests, voting, and server events. The `transactions` table provides a full audit trail compatible with server-side economy plugins. See [`support/integrations/minecraft`](support/integrations/minecraft/README.md).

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
| `STEAM_API_KEY` / `STEAM_WEB_API_KEY` / `STEAM_KEY` | For CS2 history | Server-owned Steam Web API key used for profile enrichment and `GetNextMatchSharingCode`. Steam OpenID sign-in itself does not require it |
| `STEAM_CALLBACK_URL` | Optional | e.g. `https://your-app.up.railway.app/auth/steam/callback`; defaults from `API_BASE_URL` / Railway domain |
| `STEAM_REALM` | Optional | OpenID realm, e.g. `https://your-app.up.railway.app`; defaults from `API_BASE_URL` / Railway domain |
| `SAR_STATS_API_BASE_URL` | No | Third-party Super Animal Royale stats API; defaults to `https://sar.fisk.cc/api` |
| `SAR_LEVEL_CACHE_HOURS` | No | SAR level refresh interval; defaults to 6 hours |
| `SAR_LEVEL_BONUS_PER_LEVEL` | No | Coin bonus per displayed SAR level; defaults to `0.0001` (+0.01%) |
| `SAR_LEVEL_BONUS_MAX` | No | Maximum additive SAR coin bonus; defaults to `1` (+100%) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_ID` / `OAUTH_GOOGLE_CLIENT_ID` | For Google | Google OAuth2 client ID |
| `GOOGLE_CLIENT_SECRET` / `GOOGLE_OAUTH_CLIENT_SECRET` / `OAUTH_GOOGLE_CLIENT_SECRET` | For Google | Google OAuth2 client secret |
| `GOOGLE_CALLBACK_URL` / `GOOGLE_CALLBACK` / `GOOGLE_REDIRECT_URI` | Optional | e.g. `https://your-app.up.railway.app/auth/google/callback`; defaults from `API_BASE_URL` / Railway domain |
| `DISCORD_CLIENT_ID` / `DISCORD_OAUTH_CLIENT_ID` / `OAUTH_DISCORD_CLIENT_ID` | For Discord | Discord OAuth2 application client ID |
| `DISCORD_CLIENT_SECRET` / `DISCORD_OAUTH_CLIENT_SECRET` / `OAUTH_DISCORD_CLIENT_SECRET` | For Discord | Discord OAuth2 client secret |
| `DISCORD_CALLBACK_URL` / `DISCORD_CALLBACK` / `DISCORD_REDIRECT_URI` | Optional | e.g. `https://your-app.up.railway.app/auth/discord/callback`; defaults from `API_BASE_URL` / Railway domain |
| `YANDEX_CLIENT_ID` / `YANDEX_CLIENT_SECRET` | For Yandex | Yandex ID OAuth application credentials |
| `YANDEX_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/yandex/callback` |
| `VK_CLIENT_ID` | For VK | Numeric VK ID application ID. The OAuth 2.1 PKCE flow does not use a client secret |
| `VK_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/vk/callback` |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | For automatic Spotify presence | Link-only Spotify OAuth credentials. Spotify cannot create an Illicit account |
| `SPOTIFY_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/spotify/callback` |
| `SOUNDCLOUD_CLIENT_ID` / `SOUNDCLOUD_CLIENT_SECRET` | For SoundCloud identity linking | Link-only SoundCloud OAuth credentials. Public embeds do not require them |
| `SOUNDCLOUD_CALLBACK_URL` | Optional | Defaults to `<API_BASE_URL>/auth/soundcloud/callback` |
| `RADIO_BROWSER_API_BASE_URL` | No | Radio Browser mirror; defaults to `https://de1.api.radio-browser.info` |
| `MONKEYTYPE_API_BASE_URL` | No | Official Monkeytype API origin. Each user enters their own ApeKey in Account Settings; ApeKeys are encrypted in Postgres |
| `LASTFM_API_KEY` / `LASTFM_SHARED_SECRET` / `YOUTUBE_API_KEY` | For those music APIs | Shared application credentials. ListenBrainz personal tokens are entered per user |
| `BATTLENET_*`, `OSU_*`, `STRAVA_*` | For those sign-ins | Provider client/secret/callback settings wired into shared account sign-in and linking |
| `BITBUCKET_*`, `PATREON_*`, `TIKTOK_*` | For those sign-ins | Developer, creator, and social OAuth credentials wired into shared account sign-in and linking |
| `TRAKT_*`, `ANILIST_*`, `MYANIMELIST_*`, `TUMBLR_*` | Catalog only | Reserved application settings; these provider-specific flows are not advertised as working sign-ins yet |
| `RIOT_API_KEY` | For Riot API access | Server-owned Riot developer/production key; production RSO remains subject to Riot approval |
| `OPENWEATHER_API_KEY` | For profile weather | Shared weather API key. The user-selected location is stored separately |
| `CHASTER_CLIENT_ID` / `CHASTER_OAUTH_CLIENT_ID` | For Chaster | Chaster OAuth client ID |
| `CHASTER_CLIENT_SECRET` / `CHASTER_OAUTH_CLIENT_SECRET` | For Chaster | Chaster OAuth client secret |
| `CHASTER_CALLBACK_URL` | Optional | Chaster OAuth callback; defaults to `<API_BASE_URL>/auth/chaster/callback` |
| `CHASTER_OAUTH_SCOPE` | No | Defaults to the minimum Chaster-Strike set: `profile locks keyholder` |
| `CHASTER_API_URL` | No | Chaster API origin; defaults to `https://api.chaster.app` |
| `MAX_CS2_DEMO_BYTES` | No | Chaster-Strike upload/download limit in bytes; defaults to 160 MiB |
| `CS2_DEMO_RESOLVER_URL` | For share codes | HTTPS service receiving `POST { "shareCode": "CSGO-..." }` and returning `{ "demoUrl": "https://...match.dem" }` |
| `CS2_DEMO_RESOLVER_TOKEN` | Optional | Bearer token sent only to the configured share-code resolver |
| `FRONTEND_URL` | No | Where to redirect after successful login. Defaults to `https://illicit.page` |
| `ALLOWED_ORIGINS` | No | Comma-separated exact CORS origins, including the precise Woolgather/mmm.page publication URL when used. Wildcard tenant access is intentionally not allowed |
| `API_BASE_URL` / `PUBLIC_API_URL` | No | Base URL for constructing OAuth callback URLs. Auto-detected from Railway if unset |

### OAuth dashboard callback URLs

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

Google should also have `https://illicit.page` and `https://illicit.up.railway.app` in Authorized JavaScript origins. Discord's "Invalid OAuth2 redirect_url" and Google's `redirect_uri_mismatch` both mean the provider dashboard is not using the exact callback URL above.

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
| POST | `/api/me/adult-session` | Validate an adult birthdate and issue a signed, login-bound 18+ browser-session proof |
| DELETE | `/api/me/adult-session` | End the current browser's 18+ session |
| GET | `/auth/steam` | Redirect to Steam OpenID login |
| GET | `/auth/steam/callback` | Steam redirects here after login |
| GET | `/auth/google` | Redirect to Google OAuth2 login |
| GET | `/auth/google/callback` | Google redirects here after login |
| GET | `/auth/discord` | Redirect to Discord OAuth2 login |
| GET | `/auth/discord/callback` | Discord redirects here after login |
| GET | `/auth/yandex` | Redirect to Yandex ID login |
| GET | `/auth/yandex/callback` | Yandex redirects here after login |
| GET | `/auth/vk` | Redirect to VK ID OAuth 2.1 login with PKCE |
| GET | `/auth/vk/callback` | VK redirects here with the authorization code and device ID |
| GET | `/auth/battlenet`, `/auth/osu`, `/auth/strava` | Start game/activity OAuth sign-in or authenticated account linking |
| GET | `/auth/bitbucket`, `/auth/patreon`, `/auth/tiktok` | Start developer/creator/social OAuth sign-in or authenticated account linking |
| GET | `/auth/{provider}/callback` | Finish the corresponding provider flow using the exact registered callback URL |
| GET | `/auth/spotify` | Link Spotify to an existing signed-in account |
| GET | `/auth/spotify/callback` | Spotify redirects here after account linking |
| GET | `/auth/soundcloud` | Link SoundCloud to an existing signed-in account |
| GET | `/auth/soundcloud/callback` | SoundCloud redirects here after account linking |
| POST | `/api/auth/register` | Create a local Illicit account with login username, recovery email, and hashed password |
| POST | `/api/auth/local` | Sign in with local username/email and password |
| GET | `/api/me` | Get current user profile. Requires `Authorization: Bearer <token>` |
| POST | `/api/me/credentials` | Set or update local login username, recovery email, display name, and password |
| GET | `/api/me/identities` | List linked Steam/Google/Discord/local identities |
| PATCH | `/api/me/identity-display` | Toggle whether a linked identity appears on the public profile |
| POST | `/api/me/refresh-b1` | Re-sync the authenticated user's `:B1:` Steam emote count and cached SAR level |
| POST | `/api/me/refresh-sar` | Re-sync the authenticated user's Super Animal Royale level from royale.pet |
| POST | `/api/logout` | Invalidate the current session token |

Steam, Google, Discord, Yandex, VK, and local credentials are linked to the same player account via the `auth_identities` table. Spotify and SoundCloud are deliberately link-only and cannot become login methods. Steam inventory emotes refresh automatically during Steam authentication; there is no separate emote-sync action.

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

Yandex ID is used only for account identity. Yandex Music playback uses the public album/track iframe format; the app does not claim an undocumented consumer playback API. YouTube uses the privacy-enhanced iframe player, while Apple Music, Deezer, and Mixcloud use their public web widgets. Provider iframe origins must remain synchronized in both the HTML meta CSP and the server CSP header.

---

### External API connections

Account Settings contains one catalog for Monkeytype, Last.fm, ListenBrainz, YouTube, Battle.net, Riot, Bluesky, Mastodon, Tumblr, GitLab, Bitbucket, Patreon, Ko-fi, Plex, Jellyfin, Navidrome, TikTok, osu!, Trakt, Strava, Letterboxd, Duolingo, Chess.com, Lichess, AniList, MyAnimeList, GitHub activity, weather, Home Assistant, Nintendo, PlayStation, Spotify, SoundCloud, Yandex Music, and Radio Browser. The catalog distinguishes working linked accounts, per-user tokens, Railway app credentials, public-profile-only connections, and partner-gated/unavailable APIs.

Monkeytype is the first fully verified personal-key adapter. It sends the saved secret only as the official `Authorization: ApeKey ...` header, imports stats/personal-best/streak data, and exposes the normalized result in Type Run and public profiles when the user enables display. Other personal tokens are encrypted and stored for their named provider but are not claimed as live-synced until a provider adapter exists.

| Method | Path | Description |
|---|---|---|
| GET | `/api/integrations/catalog` | Public provider capabilities and missing Railway variable names; never returns values |
| GET | `/api/me/api-connections` | Current user's connection state with credentials reduced to a boolean |
| PUT | `/api/me/api-connections/:provider` | Save a profile/token connection; verifies Monkeytype ApeKeys immediately |
| POST | `/api/me/api-connections/:provider/refresh` | Refresh a provider with a live verifier (currently Monkeytype) |
| DELETE | `/api/me/api-connections/:provider` | Remove the connection and its encrypted credential |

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
| GET | `/api/game/typing/stats` | Get personal bests, recent runs, accuracy, daily rewards, and optional Monkeytype comparison stats |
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

**Locked Launch**

| Method | Path | Description |
|---|---|---|
| GET | `/api/locked-launch/status` | Get saved game configs, linked services, and recent sessions |
| GET | `/api/chaster/locks` | List and normalize the linked user's Chaster locks |
| DELETE | `/api/chaster/disconnect` | Revoke stored Chaster API access and end local tracking without changing remote locks |
| POST | `/api/locked-launch/config` | Save Chaster and game-specific settings |
| POST | `/api/locked-launch/session` | Start read-only lock tracking and issue its bridge token |
| GET | `/api/locked-launch/session/:id` | Refresh Chaster state, extensions, and sync health |
| POST | `/api/locked-launch/session/:id/end` | End local tracking without changing the remote lock |
| GET | `/api/locked-launch/bridge/:id` | Authenticated Garry's Mod timer endpoint |
| POST | `/api/locked-launch/bridge/:id/events` | Record authenticated addon events |

**Chaster-Strike**

| Method | Path | Description |
|---|---|---|
| GET | `/api/chasterstrike/dashboard` | Return linked identities, masked queue state, OAuth scopes, and minimal lock-profile snapshots |
| POST | `/api/chasterstrike/steam-connection` | Encrypt and verify the user's Steam game-auth code and latest match token, then queue newer tokens |
| POST | `/api/chasterstrike/sync` | Continue Valve's next-sharing-code chain with cooldown and backoff handling |
| DELETE | `/api/chasterstrike/steam-connection` | Delete the encrypted match-history credentials and sharing-code queue while retaining analyses |
| POST | `/api/chasterstrike/analyze` | Stream and parse a `.dem` upload, resolve a pasted sharing code, or consume an encrypted queued code, then save one player's stats and planned consequence |
| GET | `/api/chasterstrike/history` | List the authenticated user's last 100 analyses and action states |
| POST | `/api/chasterstrike/:analysisId/apply` | Explicitly claim and apply a pending result to a selected active Chaster lock |

Chaster-Strike never mutates a lock during sync or analysis. Adding time is generally available to a wearer; relief and freeze changes require the connected account to control that wearer as keyholder. Failed, partial, or uncertain remote actions are terminal and are not automatically retried, preventing duplicate lock changes.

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
| GET | `/health` | Readiness check. Returns HTTP 200 when Postgres is connected and HTTP 503 with `status: "degraded"` otherwise |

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
9. Run `npm run check` before deployment. It validates server and inline-script syntax, the mmm.page embed contract, Chaster-Strike rules and secret-storage schema, route duplication, authentication declarations, age gates, dependency use, the read-only WEBFISHING public endpoint, and server/browser shop-catalog consistency.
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

For a new fork or empty Supabase project, run [`support/start-up.sql`](support/start-up.sql) once. It creates the foundational economy tables and applies every current Chaster, Chaster-Strike, inventory, promo, Season 0, and milli-coin upgrade in one transaction. Existing deployments also create the Chaster-Strike tables during the normal server schema bootstrap after redeploy.

For an existing CrabCoin database that already has the core schema, apply the local continued-development migration from your deployment notes or local `support/continued-development.local.sql` copy. The local migration is idempotent and safe to rerun after an interrupted deployment.

Key tables:

- `players` — core account record; holds balance, username, avatar, admin flag, local login username, recovery email, password hash, and the cached SAR level snapshot
- `auth_identities` — one row per provider per player; supports Steam, Google, Discord, and local credentials
- `web_sessions` — 30-day session tokens issued after login
- `chasterstrike_steam_connections` — one encrypted Steam match-history connection per account; no plaintext credential columns
- `chasterstrike_share_codes` — encrypted, deduplicated match-token queue with masked hints and analysis state
- `chasterstrike_lock_profiles` — minimal wearer/keyholder snapshots from locks visible to the connected Chaster account
- `chasterstrike_demo_logs` — parsed per-player demo results, transparent consequence plans, and one-time action state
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
