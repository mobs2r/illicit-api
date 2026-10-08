# ResupplyLocker integration sources

ResupplyLocker is the downloadable suite of third-party adapters for the Illicit API. The repository keeps related source implementations together for maintainers, while the public Downloads manifest packages every game/runtime independently.

The intended shape is intentionally small:

- Front-end: static site/page such as `https://mmm.page/`
- API middle-man: the existing Railway Node app, `server.js`
- Back-end database: Supabase Postgres
- Game integrations: thin server-side scripts that call the Railway API

Do not add a new bridge server unless a platform truly cannot make server-side
HTTP calls. Keep `API_SECRET` on the game server only. Never ship it to a
browser, client mod, or public resource.

Most trusted server-side integrations use the same private API shape:

- `POST /api/private/add` with `{ "steam_id": "...", "amount": 1.25, "reason": "..." }`
- `POST /api/private/deduct` with `{ "steam_id": "...", "amount": 1.25, "reason": "..." }`
- `GET /api/private/balance/:accountId` to mirror IllicitCoins into a local economy framework
- `GET /api/private/inventory/:steamId` to read active inventory and loadout
- `POST /api/private/create-item` for item definitions, with `id` or `item_id`
- `POST /api/private/add-inventory-item` for player item grants
- `POST /api/private/refresh-emotes` for Steam backpack emote syncs; standard Steam chat emotes still require a linked Steam identity

WEBFISHING is different because it is distributed as a public GDWeave client
mod. It must not ship `API_SECRET`. The selected ResupplyLocker profile uses
isolated slot 5 while the four native save slots remain untouched. Economy
mutations use a Steam-authenticated, build-bound session with ordered event
receipts:

- `POST /api/integrations/webfishing/steam-auth`
- `POST /api/integrations/webfishing/session/start`
- `POST /api/integrations/webfishing/session/heartbeat`
- `POST /api/integrations/webfishing/session/end`
- `POST /api/integrations/webfishing/events/commit`
- `GET /api/integrations/webfishing/profile`
- `GET /api/integrations/webfishing/balance`
- `GET /api/integrations/webfishing/inventory`
- `GET /api/integrations/webfishing/avatar`
- `GET /api/integrations/webfishing/join/:sessionId`

The `steam_id` field is the canonical account key used by the current API. For
non-Steam games, use a stable namespaced id such as `minecraft:<uuid>` or
`zomboid:<username>` unless your server can map the player to a linked SteamID64.

Item metadata should stay portable. Put game-specific values such as skin ids,
drop tables, model names, or icon URLs in the `properties` object, and use
`color_data` for paint/tint data.

## Cod.City

Cod.City signs players in through omerta.chat rather than shipping a mod. The
launch button opens `CODCITY_LAUNCH_URL#omerta_ticket=<ticket>`; the ticket is
single-use and expires after two minutes. Cod.City's game server authenticates
with its own `x-codcity-key: $CODCITY_API_SECRET` header, never `API_SECRET`:

- `POST /api/integrations/codcity/ticket/redeem` with `{ "ticket": "...", "codcity_player_id": "optional" }` returns `link_id`, a display identity, and the Arcade loadout only when the player allows it
- `PUT /api/integrations/codcity/profile` with `{ "link_id", "stats": {}, "cosmetics": [], "achievements": [] }` (each field optional; new unlocks notify the player)
- `POST /api/integrations/codcity/matches` with `{ "link_id", "match_id", "result": "win|loss|draw|abandoned", "mode", "map", "kills", "deaths", "assists", "xp", "placement", "duration_seconds", "played_at" }` (idempotent per `match_id`)
- `POST /api/integrations/codcity/status` with `{ "state": "online|degraded|maintenance|offline", "players_online", "message" }` about once a minute; the hub shows "No signal" after three silent minutes

`link_id` is an opaque per-link id; Cod.City never receives the omerta account
id. After a player unlinks, every call with the old `link_id` returns 409 until
they launch again, which issues a new `link_id`.

## Folders

- `generic_http` - reusable Lua and Node helpers, published as separate ResupplyLocker packages
- `minecraft` - Paper/Vault, Fabric, Forge/NeoForge, and Bedrock source layers, each published separately
- `fivem_redm_altv` - shared FXServer logic with target-specific FiveM and RedM manifests, plus a separate alt:V resource
- `counter_strike` - SourceMod, CounterStrikeSharp, and custom HTTP bridge layers
- `project_zomboid` - Lua helper and Workshop-style packaging files
- `webfishing_lure` - release GDWeave bridge plus legacy Lure/BepInEx reference files

## Security notes

- Store API URL and API key in server config or environment variables.
- Treat the API key like a database password.
- Do not trust client-submitted reward amounts.
- Normalize event reasons so the `transactions` table remains readable.
- Prefer small rewards batched by server events over client-triggered calls.
- Never combine multiple loaders or runtime APIs in a public ResupplyLocker archive.
