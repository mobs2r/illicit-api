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
- `POST /api/integrations/codcity/matches` returns 410. It does not award XP
- `POST /api/integrations/codcity/match-reports` is the only match XP path. The body is at most 64 KiB and is signed with Ed25519 (`CODCITY_MATCH_SIGNING_KEYS`, at most two key ids per server). The signature is checked before any write. Headers are `X-Codcity-Key-Id` (`<server>:<kid>`), `X-Codcity-Timestamp`, `X-Codcity-Nonce`, and `X-Codcity-Signature`. The signed lines are `codcity-match-report-v1`, `POST`, `/api/integrations/codcity/match-reports`, the timestamp, the nonce, the key id, and the lowercase hex SHA-256 of the raw body. Unknown body keys are rejected, including `xp`. `winner` is `0`, `1`, `"draw"`, a player `link_id`, or null. `result` is `win`, `loss`, `draw`, or `completed`. `completed_rounds` may be null or omitted and counts as 0. `kills`, `deaths`, `headshots`, and `score` may be omitted and count as 0. `team` may be `0`, `1`, or a string. Omerta computes XP. A repeated account and match returns `duplicate: true` and 0 XP. A replayed nonce is the only 409. Training, bot-filled, and ineligible reports return 422 and award nothing
- `GET /api/integrations/codcity/eligibility/:link` returns 200 `{ "linked", "banned", "account_id" }`, including the probe `00000000-0000-4000-8000-000000000000`. It does not return 404. `banned` is a boolean. It is true for `players.banned_at`, an active `core.global_bans` row, or an active Cod.City ban with `scope` `all`. Optional `?server=` also counts an active `scope` `server` ban for that server. A `codcity_bans` row is ignored when `core.has_role('omerta', steam id, 'owner')` is true, including a row stored before the owner role existed. The same exemption applies when a match report awards XP. If that owner lookup errors, the row still counts: eligibility stays banned and the match awards 0 XP. `account_id` is present only when the link is live. An unknown or unlinked link returns `{ "linked": false, "banned": false, "account_id": null }`
- `GET /api/integrations/codcity/progress/:link` returns `{ "progress": { "level", "xp", "prestige", "matches", "kills", ... } }`
- `GET /api/integrations/codcity/age/probe` returns 200 `{ "ok": true }`. It is a literal route, registered before `/age/:link`, so startup can tell the route is deployed. It requires `x-codcity-key`
- `GET /api/integrations/codcity/age/:link` returns 200 `{ "adult", "checked_at" }`. `adult` uses the same account age record as `requireAdultAccess`. `checked_at` is the approved verification time, or null. An unknown or unlinked link is `{ "adult": false, "checked_at": null }`, never 404. The body has no account id or other personal data. The route requires `x-codcity-key`, like eligibility and access-role
- `GET /api/integrations/codcity/access-role/:link` returns `{ "allowed", "role" }` with status 200. An unknown or unlinked link is `{ "allowed": false, "role": null }`, never 404. `role` is `owner` when `core.has_role('omerta', steam id, 'owner')` is true, otherwise `admin` when `players.is_admin` is true and `deleted_at` is null, otherwise null. `allowed` is true when `role` is not null. The app role cannot read `core.account_roles`. `has_role(..., 'admin')` is not used, because that treats `core.accounts.is_staff` as admin. A lookup error returns `{ "allowed": false, "role": null }`
- `GET /api/integrations/codcity/illicit-id/:link` returns 200 `{ "illicit_id" }`. That value is `core.accounts.illicit_id` for the Omerta account behind a live Cod.City link, and only when `core.accounts.status` is `active`. Live status is `active`, `suspended`, or `deleted`. The read is `core.active_illicit_id('omerta', account id)`, a `SECURITY DEFINER` function with an empty `search_path`. Any other product, including `gknuckle`, returns null. The app role does not read `core.accounts`. A suspended or deleted core account is `{ "illicit_id": null }`, the same as an unknown link, an unlinked link, a deleted player, a missing mapping, or a lookup error. Never 404. The path link is the only input. A caller-supplied `illicit_id`, Steam id, or other query or body id is ignored. The body has no email or Steam id. PastPort must treat `illicit_id` only as a label, never as proof of identity. The route requires `x-codcity-key`. A missing or wrong key is 401 `{ "error": "Invalid Cod.City key" }` and that body has no `illicit_id`. Omerta does not apply `supabase/migrations/20261018200500_core_active_illicit_id.sql` at boot
- `POST /api/integrations/codcity/bans` with `{ "event_id", "actor_link_id", "target_link_id", "server", "scope", "reason_id", "reason", "duration_seconds" }` inserts `codcity_bans` and calls `core.audit('codcity', ...)`. `scope` `all` means every Cod.City server and requires an owner or admin actor. It does not write `core.global_bans`. `duration_seconds` null is permanent and only an owner or admin may send it. Any other duration is at most 365 days. An owner target, from the same `core.has_role('omerta', steam id, 'owner')` lookup as access-role, is refused with 403 `{ "error": "The Omerta owner cannot be banned", "code": "owner_target" }` and nothing is stored. That refusal applies to `scope` `server` and `scope` `all`, including when the actor is an owner or null. An admin target with a non-owner actor is 403 `{ "error": "Only an owner can ban an owner or admin", "code": "protected_target" }`. A permanent ban from a non-staff actor is 403 `{ "error": "A permanent Cod.City ban requires an owner or admin", "code": "permanent_requires_staff" }`. `scope` `all` from a non-staff actor is 403 `{ "error": "A Cod.City ban for every server requires an owner or admin", "code": "all_scope_requires_staff" }`. A failed target role lookup is 503 `{ "error": "Could not record Cod.City ban", "code": "target_lookup_failed" }` and nothing is stored. A stale actor is stored as null. A stale target is 422 `{ "error": "This Cod.City link is no longer active", "code": "stale_target" }`, never 409. The actor illicit id is stored on the row. A repeated `event_id` returns `{ "ok": true, "duplicate": true }` before the target check
- `POST /api/integrations/codcity/audit` with `{ "event_id", "actor_link_id", "target_link_id", "action", "target", "server", "result" }` resolves the actor link to an illicit id and calls `core.audit('codcity', actor illicit id or null, ...)`. `action` is `players`, `kick`, `ban`, `end`, or `announce`. `result` is `ok`, `refused`, or `denied`. `server` is a configured signing-key server or `web`. A denied row may omit `target` and `server`. A stale actor or target is stored as null, never 409. Each server is limited to 60 events a minute, and the shared key is limited to 240 events a minute. `actor_link_id` may be null. Any client time is ignored; the row uses `now()`. A repeated `event_id` returns `{ "ok": true, "duplicate": true }`
- `POST /api/integrations/codcity/status` with `{ "state": "online|degraded|maintenance|offline", "players_online", "message" }` about once a minute; the hub shows "No signal" after three silent minutes

`link_id` is an opaque per-link id. The eligibility route is the one that
returns `account_id`. After a player unlinks, ingesting calls with the old
`link_id` return 409 until they launch again, which issues a new `link_id`.
Eligibility, access-role, and illicit-id still answer 200 for that old id.

### Cod.City inventory

Every item is something the Cod.City game already renders from the Wii discs:
player models and glove sets from its customization catalog, and weapon camos
from its shared finish catalog, on the weapons in its armory. Items are
ordinary omerta inventory items with `codcity:character:<key>`,
`codcity:gloves:<key>` and `codcity:skin:<weapon>:<camo>` ids, defined in
`support/codcity-items.js` and listed publicly at `GET /api/codcity/catalog`
(items, camos, weapons, drop odds and today's shop). They trade, auction,
salvage and trade up (only with other Cod.City items) like any other item.

- **Default look.** Everyone starts as the CIA operative
  (`c_usa_cia_mp_body_standard`) with stock weapons. Nothing else is unlocked
  by default.
- **Capes**: cloth capes the game simulates and prints the player's emblem
  on (Family Crimson, Midnight Velvet, Neon Wings, Money, Gilded, Lava Lamp,
  Ectoplasm, Black Budget). `game_id` is the game's cape style.
- **Player models**: Spetsnaz (`c_rus_spet_mp_body_standard`), Recon
  (`c_usa_cia_mp_body_camo`) and Infected (`zombie`). **Gloves**: Spetsnaz
  tactical and Recon black, by the body they come from.
- **Weapons** unlock by level and are never inventory items. Ids are the game's
  canonical armory keys (`m1911`, `ak47`, `raygun`, ...); only camos are items.
- **Camos** exist for every weapon: Black Ops (Dusty, Olive, Nevada, Sahara,
  Woodland, Ice, Whiteout, Yukon, ERDL, Red, Tiger, Berlin, Warsaw, Siberia,
  Flora, Gold), Reflex (Desert, Digital, Blue Tiger, Red Tiger) and Zombies
  (Pack-a-Punch, and the drop-only World at War Pack-a-Punch), plus 22
  cod.city Originals (Gilded, Ectoplasm, Disco Inferno, Crab Rave, the
  drop-only Fade and Doppler Static, ...) that the game paints in engine as
  `city-*` finishes on the same paint mask as the disc camos. Each has a
  `finish` id for the game's finish catalog. `camo_gold`,
  `solid_camo_woodland`, `red-tiger-pattern`, `blue-tiger-pattern`,
  `pack-a-punch` and `waw-pack-a-punch` appear in the game code as written;
  the rest use the camo's name stem (`od` for Olive) and fall back to the
  stock finish if the loaded disc names them differently.
- **Levels** come from Omerta's match formula: 50 XP per kill in `tdm` and
  `ffa`, 10 otherwise, plus 10 per headshot, 100 per completed round, 500 for
  a win and 100 for a loss. A `completed` result (zombies, co-op, or no winner)
  takes no win/loss bonus. A match pays at most `min(2500, 8 * duration_seconds)`
  and at most three levels. The UTC day pays at most 50,000 XP. Rank stops at
  40. Each level costs 250 XP more than the last, starting at 1,000 and
  stopping at 5,000.
- **Drops.** Every new level grants one CS:GO-style drop rolled on omerta's
  server: Common 50%, Uncommon 25%, Rare 15%, Epic 6.5%, Legendary 2.5%,
  Mythical 0.8%, Shiny 0.2%. Camos get a random float inside their range.
  Cod.City cannot grant items itself.
- **Shop.** Six pieces a day for coins: one Legendary or Mythical feature, one
  player model, glove set or cape, and four camos (at least two Black Ops and one
  Reflex). Shiny pieces only drop.

`locker` looks like this. `customization` is the same look in the shape the
Cod.City client's `normalizeCustomization()` takes, so it can be merged in
directly:

```json
{
  "progress": { "level": 14, "xp": 31000, "xp_into_level": 1200, "xp_for_next": 4250, "next_unlock": { "weapon": "galil", "name": "Galil", "level": 16 } },
  "cosmetics": {
    "character": { "item_id": "codcity:character:recon", "instance_id": "uuid", "name": "Recon", "rarity": "Epic", "game_id": "c_usa_cia_mp_body_camo", "art": {} },
    "gloves": null
  },
  "weapons": [
    { "id": "ak47", "name": "AK-47", "kind": "Rifle", "unlock_level": 14, "unlocked": true,
      "skin": { "item_id": "codcity:skin:ak47:red_tiger", "instance_id": "uuid", "name": "AK-47 | Red Tiger", "rarity": "Epic", "finish": "red-tiger-pattern", "float": 0.0412, "exterior": "Factory New", "seed": 412, "art": {} } }
  ],
  "customization": {
    "model": "c_usa_cia_mp_body_camo",
    "gloves": "outfit",
    "cape": { "style": "money", "emblem": true },
    "weaponSkins": { "m1911": "standard", "ak47": "red-tiger-pattern" }
  }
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
