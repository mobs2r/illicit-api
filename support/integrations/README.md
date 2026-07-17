# Illicit API integration snippets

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
- `POST /api/private/refresh-emotes` for Steam emote syncs

WEBFISHING is different because it is distributed as a public client mod. It
must not ship `API_SECRET`. It deletes local save data, uses the Illicit
WEBFISHING profile as the source of truth, and calls Steam-authenticated scoped
routes instead:

- `POST /api/integrations/webfishing/steam-auth`
- `GET /api/integrations/webfishing/profile`
- `POST /api/integrations/webfishing/profile/init`
- `GET /api/integrations/webfishing/balance`
- `GET /api/integrations/webfishing/inventory`
- `GET /api/integrations/webfishing/avatar`
- `PATCH /api/integrations/webfishing/avatar`
- `POST /api/integrations/webfishing/server/check`
- `POST /api/integrations/webfishing/definitions`
- `POST /api/integrations/webfishing/items/wear`
- `POST /api/integrations/webfishing/items/repair`
- `POST /api/integrations/webfishing/trades/create`
- `POST /api/integrations/webfishing/sell-fish`
- `POST /api/integrations/webfishing/shop-purchase`

The `steam_id` field is the canonical account key used by the current API. For
non-Steam games, use a stable namespaced id such as `minecraft:<uuid>` or
`zomboid:<username>` unless your server can map the player to a linked SteamID64.

Item metadata should stay portable. Put game-specific values such as skin ids,
drop tables, model names, or icon URLs in the `properties` object, and use
`color_data` for paint/tint data.

## Folders

- `generic_http` - reusable Lua and Node helpers for HTTP-capable server runtimes
- `minecraft` - Paper/Vault economy provider, Fabric/Forge helper, and Bedrock proxy helper
- `fivem_redm_altv` - FXServer Lua resource for FiveM/RedM and alt:V JS resource
- `counter_strike` - SourceMod, CounterStrikeSharp, and custom HTTP bridge layers
- `project_zomboid` - Lua helper and Workshop-style packaging files
- `webfishing_lure` - Lure/GDWeave and BepInEx-style WEBFISHING bridge files
- `legacy_csgo` - older direct endpoint notes retained for reference

## Security notes

- Store API URL and API key in server config or environment variables.
- Treat the API key like a database password.
- Do not trust client-submitted reward amounts.
- Normalize event reasons so the `transactions` table remains readable.
- Prefer small rewards batched by server events over client-triggered calls.
