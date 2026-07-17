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

IllicitCoins are a persistent virtual currency earned and spent across every platform connected to the Illicit API. Players accumulate coins through web arcade games at [illicit.page](https://illicit.page), daily rewards, and in-game activity — then spend them in the shop, at the lottery, in tournaments, or carry them across into supported game integrations. One account, one wallet, everywhere.

Deployment scope is intentionally simple:
- **Front-end:** static page/site host such as [mmm.page](https://mmm.page/)
- **API middle-man:** this Railway Node app, centered on the existing `server.js`
- **Back-end database:** Supabase Postgres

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
- **Clicker** — idle/clicker-style coin accumulation with server-side claim validation
- **Lottery** — jackpot draws with ticket purchases and configurable winning number sets
- **Tournaments** — real-time bracketed competitions with prize pool payouts over WebSocket

**Crab Quest (GMod — Custom Gamemode)**
The original integration. The Lua game server calls `/api/private/add` and `/api/private/deduct` to reward or deduct IllicitCoins on kill events, quest completions, and special interactions. Inventory items and equipped cosmetics are readable server-side via `/api/private/inventory/:steamId`.

**GMod DarkRP**

Drop-in integration for DarkRP servers. The private API maps naturally onto DarkRP's job/salary system, prop purchases, and custom entities — servers use the balance endpoints as a cross-server wallet layer, letting players carry coins between DarkRP servers sharing the same API key.

**Garry's Lock / Locked Launch**
The files in `support/garrys_lock` connect a Garry's Mod server to a temporary Locked Launch tracking session. Chaster OAuth tokens remain encrypted in the API database; the addon receives a per-session bridge token, displays read-only synchronized lock state, and forwards server/player events for auditing. Ending tracking never changes or unlocks the Chaster lock. PiShock is currently a profile/audit-event bridge and Lovense is profile-only; neither integration sends device commands.

**Counter-Strike (CS:S / CS:GO / CS2)**
Counter-Strike servers can connect through framework-specific compatibility layers: SourceMod for CS:S and legacy CS:GO, CounterStrikeSharp for CS2, and a plain HTTP bridge for custom game coordinator or private server stacks. These layers can mirror IllicitCoin balances into server-side economy state, award match or kill rewards, charge entry fees, and grant account-linked inventory items. The `user_inventory` and `items` tables support `color_data` and `properties` JSONB columns for skin metadata such as paint data, sticker data, rarity, float-like values, unlock source, and custom server state. See [`support/integrations/counter_strike`](support/integrations/counter_strike/README.md).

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
| `SESSION_SECRET` | Recommended | Express session secret. If unset, the server derives a stable fallback from existing secrets |
| `STEAM_API_KEY` / `STEAM_WEB_API_KEY` / `STEAM_KEY` | Optional | Steam Web API key for profile enrichment. Steam OpenID sign-in does not require it |
| `STEAM_CALLBACK_URL` | Optional | e.g. `https://your-app.up.railway.app/auth/steam/callback`; defaults from `API_BASE_URL` / Railway domain |
| `STEAM_REALM` | Optional | OpenID realm, e.g. `https://your-app.up.railway.app`; defaults from `API_BASE_URL` / Railway domain |
| `GOOGLE_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_ID` / `OAUTH_GOOGLE_CLIENT_ID` | For Google | Google OAuth2 client ID |
| `GOOGLE_CLIENT_SECRET` / `GOOGLE_OAUTH_CLIENT_SECRET` / `OAUTH_GOOGLE_CLIENT_SECRET` | For Google | Google OAuth2 client secret |
| `GOOGLE_CALLBACK_URL` / `GOOGLE_CALLBACK` / `GOOGLE_REDIRECT_URI` | Optional | e.g. `https://your-app.up.railway.app/auth/google/callback`; defaults from `API_BASE_URL` / Railway domain |
| `DISCORD_CLIENT_ID` / `DISCORD_OAUTH_CLIENT_ID` / `OAUTH_DISCORD_CLIENT_ID` | For Discord | Discord OAuth2 application client ID |
| `DISCORD_CLIENT_SECRET` / `DISCORD_OAUTH_CLIENT_SECRET` / `OAUTH_DISCORD_CLIENT_SECRET` | For Discord | Discord OAuth2 client secret |
| `DISCORD_CALLBACK_URL` / `DISCORD_CALLBACK` / `DISCORD_REDIRECT_URI` | Optional | e.g. `https://your-app.up.railway.app/auth/discord/callback`; defaults from `API_BASE_URL` / Railway domain |
| `CHASTER_CLIENT_ID` / `CHASTER_OAUTH_CLIENT_ID` | For Chaster | Chaster OAuth client ID with `profile` and `locks` scopes |
| `CHASTER_CLIENT_SECRET` / `CHASTER_OAUTH_CLIENT_SECRET` | For Chaster | Chaster OAuth client secret |
| `CHASTER_CALLBACK_URL` | Optional | Chaster OAuth callback; defaults to `<API_BASE_URL>/auth/chaster/callback` |
| `CHASTER_API_URL` | No | Chaster API origin; defaults to `https://api.chaster.app` |
| `FRONTEND_URL` | No | Where to redirect after successful login. Defaults to `https://illicit.page` |
| `ALLOWED_ORIGINS` | No | Comma-separated additional CORS origins to allow |
| `API_BASE_URL` / `PUBLIC_API_URL` | No | Base URL for constructing OAuth callback URLs. Auto-detected from Railway if unset |

### OAuth dashboard callback URLs

For the current Railway deployment, register these exact redirect/callback URLs with the providers. They must match byte-for-byte, with no trailing slash:

| Provider | Dashboard field | Exact value |
|---|---|---|
| Steam | OpenID return URL / callback | `https://illicit.up.railway.app/auth/steam/callback` |
| Google | Authorized redirect URI | `https://illicit.up.railway.app/auth/google/callback` |
| Discord | OAuth2 Redirects | `https://illicit.up.railway.app/auth/discord/callback` |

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
| GET | `/auth/steam` | Redirect to Steam OpenID login |
| GET | `/auth/steam/callback` | Steam redirects here after login |
| GET | `/auth/google` | Redirect to Google OAuth2 login |
| GET | `/auth/google/callback` | Google redirects here after login |
| GET | `/auth/discord` | Redirect to Discord OAuth2 login |
| GET | `/auth/discord/callback` | Discord redirects here after login |
| POST | `/api/auth/register` | Create a local Illicit account with login username, recovery email, and hashed password |
| POST | `/api/auth/local` | Sign in with local username/email and password |
| GET | `/api/me` | Get current user profile. Requires `Authorization: Bearer <token>` |
| POST | `/api/me/credentials` | Set or update local login username, recovery email, display name, and password |
| GET | `/api/me/identities` | List linked Steam/Google/Discord/local identities |
| PATCH | `/api/me/identity-display` | Toggle whether a linked identity appears on the public profile |
| POST | `/api/me/refresh-b1` | Re-sync the authenticated user's `:B1:` Steam emote count |
| POST | `/api/logout` | Invalidate the current session token |

Steam, Google, Discord, and local credentials are linked to the same player account via the `auth_identities` table. A player can sign in with any linked provider, and OAuth sign-ins can attach to an existing account by exact provider identity, explicit link session, or normalized recovery email match.

---

### Public — website origin required (`Origin` header checked against allowlist)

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
| POST | `/api/game/clicker-claim` | Claim accumulated clicker coins |

**Lottery**

| Method | Path | Description |
|---|---|---|
| GET | `/api/lottery/current` | Get the current active lottery draw |
| POST | `/api/lottery/buy` | Purchase a lottery ticket for the current draw |

**Inventory & Shop**

| Method | Path | Description |
|---|---|---|
| GET | `/api/inventory` | Get the authenticated player's full inventory |
| POST | `/api/inventory/equip` | Equip or unequip an inventory item |
| POST | `/api/inventory/repair` | Repair a worn Arcade item with coins or a Repair Kit |
| POST | `/api/inventory/use` | Use a consumable item (applies effects, deducts uses) |
| GET | `/api/inventory/effects` | Get active item effects for the authenticated player |
| GET | `/api/shop/items` | List all active shop items with prices |
| POST | `/api/shop/buy` | Purchase a shop item; deducts balance and adds to inventory |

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
| POST | `/api/private/create-item` | Create or update an item definition; send `id`/`item_id`, `name`, `type`, and optional `properties` |
| POST | `/api/private/add-shop-item` | Create or update a shop listing with `id`, `item_id`, `name`, `type`, and `price` |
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

**Tournaments**

| Message type (send) | Description |
|---|---|
| `join_tournament` | Join a tournament room (deducts entry fee) |
| `leave_tournament` | Leave before it starts |
| `get_tournaments` | Request current tournament list |

| Message type (receive) | Description |
|---|---|
| `tournament_list` | Available tournament rooms |
| `tournament_joined` | Join confirmation with prize pool |
| `tournament_update` | Score and standings update during match |
| `tournament_end` | Final results and prize payouts |
| `tournament_error` | Error response |

---

### Utility

| Method | Path | Description |
|---|---|---|
| GET | `/health` | Health check — returns `{ status: "ok", db: true/false, uptime: ... }` |

---

## Deploying to Railway

1. Fork or push this repo to GitHub.
2. In Railway, click **New Project → Deploy from GitHub repo** and select the repo.
3. Railway will detect `package.json` and run `npm start` automatically.
4. Go to **Variables** and add at minimum `DATABASE_URL` and `API_SECRET`.
5. Add `SESSION_SECRET` and the relevant OAuth variables for each provider you want enabled.
6. Set `FRONTEND_URL` to `https://illicit.page` (or your frontend URL).
7. Railway will redeploy on every push to the default branch.
8. Run `supabase-schema.sql` against your database once to initialize all tables.

Railway does not create secret variables from code. Add provider secrets in the Railway dashboard:
`STEAM_API_KEY` (or `STEAM_WEB_API_KEY`), `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`,
and `DISCORD_CLIENT_ID` + `DISCORD_CLIENT_SECRET`. The server also accepts the OAuth alias names listed above.

---

## Local Development

```bash
npm install
npm start
```

The server listens on `PORT` (default `3000`). Copy `.env.example` to `.env` and fill in your credentials. Only `DATABASE_URL` and `API_SECRET` are strictly required to boot.

---

## Database Schema Summary

For a new fork or empty Supabase project, run [`support/start-up.sql`](support/start-up.sql) once. It creates the foundational economy tables and applies every current Chaster, inventory, promo schema, Season 0, and milli-coin upgrade in one transaction.

For an existing CrabCoin database that already has the core schema, apply the local continued-development migration from your deployment notes or local `support/continued-development.local.sql` copy. The local migration is idempotent and safe to rerun after an interrupted deployment.

Key tables:

- `players` — core account record; holds balance, username, avatar, admin flag, local login username, recovery email, and password hash
- `auth_identities` — one row per provider per player; supports Steam, Google, Discord, and local credentials
- `web_sessions` — 30-day session tokens issued after login
- `transactions` — full audit log of every balance change
- `items` — master item definitions with JSONB `properties` and `color_data`
- `user_inventory` — per-copy Arcade ownership with instance UUID, acquisition/current float, repair count, quality, paint index, and paint seed
- `promo_codes` / `promo_code_redemptions` — transactional coin or Genuine-item rewards with per-account and global redemption limits; add active promo strings privately in Supabase, not in source. For hidden coupons, store a non-secret label in `code` and the SHA-256 hash of the uppercased redeem string in `code_hash`.
- `shop_items` — items listed for sale with pricing
- `active_effects` — time- or use-limited item effects currently applied to a player
- `daily_spins` — spin history and cooldown tracking
- `pachinko_scores` — per-ball landing scores
- `lottery_draws` / `lottery_tickets` — jackpot draw management
- `webfishing_profiles` / `webfishing_item_definitions` / `webfishing_season_stats` — WEBFISHING profile overlay, synced item definitions, in-game presence, and Season 0 compendium stats
- `tournaments` / `tournament_participants` — tournament rooms and results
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
