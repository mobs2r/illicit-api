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
- `GET|PUT /api/integrations/webfishing/cloud-save`
- `GET /api/integrations/webfishing/join/:sessionId`

The `steam_id` field is the canonical account key used by the current API. For
non-Steam games, use a stable namespaced id such as `minecraft:<uuid>` or
`zomboid:<username>` unless your server can map the player to a linked SteamID64.

Item metadata should stay portable. Put game-specific values such as skin ids,
drop tables, model names, or icon URLs in the `properties` object, and use
`color_data` for paint/tint data.

## Cod.City

The Cod.City game (browser client, runtime and asset tooling) lives in its own
repository. This repo only holds the omerta.chat side: the hub, launch tickets,
the inventory items below and these endpoints.

Cod.City signs players in through omerta.chat rather than shipping a mod. The
launch button opens `CODCITY_LAUNCH_URL#omerta_ticket=<ticket>`; the ticket is
single-use and expires after two minutes. Cod.City's game server authenticates
with its own `x-codcity-key: $CODCITY_API_SECRET` header, never `API_SECRET`:

- `POST /api/integrations/codcity/ticket/redeem` with `{ "ticket": "...", "codcity_player_id": "optional" }` returns `link_id`, a display identity, the player's Cod.City `locker` (see below), and the Arcade loadout only when the player allows it
- `GET /api/integrations/codcity/loadout/:link_id` returns the current `locker`; call it when a player joins a match so a re-equip on omerta.chat shows up
- `PUT /api/integrations/codcity/profile` with `{ "link_id", "stats": {}, "achievements": [] }` (each field optional; new achievements notify the player). Cosmetics are not synced: they are omerta inventory items
- `POST /api/integrations/codcity/matches` with `{ "link_id", "match_id", "result": "win|loss|draw|abandoned", "mode", "map", "kills", "deaths", "assists", "xp", "placement", "duration_seconds", "played_at" }` (idempotent per `match_id`). The response carries `xp_gained`, `progress`, `drops` and `weapons_unlocked` for an end-of-match screen
- `POST /api/integrations/codcity/status` with `{ "state": "online|degraded|maintenance|offline", "players_online", "message" }` about once a minute; the hub shows "No signal" after three silent minutes

`link_id` is an opaque per-link id; Cod.City never receives the omerta account
id. After a player unlinks, every call with the old `link_id` returns 409 until
they launch again, which issues a new `link_id`.

### Cod.City inventory

Cosmetics and weapon skins are ordinary omerta inventory items with
`codcity:<slot>:<key>` and `codcity:skin:<weapon>:<key>` ids, defined in
`support/codcity-items.js` and listed publicly at `GET /api/codcity/catalog`
(items, art, weapons, drop odds and today's shop). They trade, auction,
salvage and trade up (only with other Cod.City items) like any other item.

- **Default look.** Everyone starts as the Hooded Operative with stock weapons.
  Nothing else is unlocked by default.
- **Weapons** unlock by level and are never inventory items. Only their skins are.
- **Levels** come from match `xp`, capped at 2,500 XP and three levels per
  match; abandoned matches earn nothing. Each level costs 250 XP more than the
  last, up to 5,000.
- **Drops.** Every new level grants one CS:GO-style drop rolled on omerta's
  server: Common 50%, Uncommon 25%, Rare 15%, Epic 6.5%, Legendary 2.5%,
  Mythical 0.8%, Shiny 0.2%. Skins get a random float inside their range.
  Cod.City cannot grant items itself.
- **Shop.** Six pieces a day for coins: one Legendary or Mythical feature, two
  Legacy and three from Fever Dream or Black Budget. Shiny pieces only drop.

`locker` looks like:

```json
{
  "progress": { "level": 7, "xp": 11300, "xp_into_level": 1550, "xp_for_next": 2500, "next_unlock": { "weapon": "whisper_smg", "name": "Whisper SMG", "level": 9 } },
  "cosmetics": {
    "character": { "item_id": "codcity:character:hooded_operative", "instance_id": null, "name": "Hooded Operative", "rarity": "Default", "art": {}, "default": true },
    "head": { "item_id": "codcity:head:halo_of_bullets", "instance_id": "uuid", "name": "Halo of Bullets", "rarity": "Legendary", "art": {} },
    "face": null, "body": null, "back": null, "feet": null
  },
  "weapons": [
    { "id": "tommy_gun", "name": "Tommy Gun", "kind": "SMG", "unlock_level": 6, "unlocked": true,
      "skin": { "item_id": "codcity:skin:tommy_gun:gilded", "instance_id": "uuid", "name": "Tommy Gun | Gilded", "rarity": "Epic", "float": 0.0412, "exterior": "Factory New", "seed": 412, "art": {} } }
  ]
}
```

## Folders

- `generic_http` - reusable Lua and Node helpers, published as separate ResupplyLocker packages
- `minecraft` - Paper/Vault, Fabric, Forge/NeoForge, and Bedrock source layers, each published separately
- `fivem_redm_altv` - shared FXServer logic with target-specific FiveM and RedM manifests, plus a separate alt:V resource
- `counter_strike` - SourceMod, CounterStrikeSharp, and custom HTTP bridge layers
- `project_zomboid` - Lua helper and Workshop-style packaging files
- `webfishing_lure` - release GDWeave bridge (requires Lure, ships a Thunderstore package) plus legacy Lure/BepInEx reference files

## Security notes

- Store API URL and API key in server config or environment variables.
- Treat the API key like a database password.
- Do not trust client-submitted reward amounts.
- Normalize event reasons so the `transactions` table remains readable.
- Prefer small rewards batched by server events over client-triggered calls.
- Never combine multiple loaders or runtime APIs in a public ResupplyLocker archive.
