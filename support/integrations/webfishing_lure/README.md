# WEBFISHING compatibility layer

This package is designed for public Thunderstore-style distribution. It must not include `API_SECRET`, `ILLICIT_API_KEY`, or any other server-wide secret.

## Player install

Download the current `WEBFISHING GDWeave` ZIP from `https://illicit.page/?downloads`, then extract its `ResupplyLocker` folder into `<WEBFISHING>/GDWeave/mods/`. Install GDWeave and the Lure dependency first. The packaged DLL and manifest are the reviewed distributable files; the `gdweave/bridge` project is source for maintainers and is not copied into a player's game.

WEBFISHING links through the player's Steam profile automatically. Inside WEBFISHING, the mod asks Steam for a user auth ticket, sends that ticket to Illicit API, and receives a scoped WEBFISHING token if Steam validates the ticket. If that Steam profile is already connected to an Omerta account, the token uses that account. If it has never been seen before, Illicit API creates a Steam-backed Omerta profile on first launch.

The scoped token can only call WEBFISHING routes for that one linked account. It cannot call admin/private API routes, mint arbitrary non-WEBFISHING inventory, read other users, or use the server master secret.

The API server must have a Steam key that can validate WEBFISHING auth tickets, preferably `WEBFISHING_STEAM_PUBLISHER_API_KEY`, because ticket verification happens through Steam's `ISteamUserAuth/AuthenticateUserTicket` Web API. The Thunderstore package does not need and must not include that key.

## Runtime flow

1. Read the local player's SteamID64 from WEBFISHING/Steamworks.
2. Request a Steam user auth ticket from the running Steam client.
3. Call `POST /api/integrations/webfishing/steam-auth` with:

```json
{
  "steam_id": "7656119...",
  "auth_ticket": "hex steam auth ticket",
  "device_id": "stable local install id",
  "display_name": "WEBFISHING"
}
```

4. Store the returned `access_token` locally.
5. Preserve local WEBFISHING save data in the background. Existing local characters must not be imported into the Illicit economy, but the files should remain available if the mod is disabled later.
6. Call `POST /api/integrations/webfishing/profile/init`. The response returns `delete_local_save: false`, `preserve_native_save: true`, `override_native_save: true`, `skip_tutorial: true`, `import_allowed: false`, and `restrict_servers: true`.
7. Mirror wallet state with `GET /api/integrations/webfishing/balance`, then keep a short balance mirror running so WEBFISHING money stays attached to the Illicit wallet after sales, purchases, repairs, and web-side balance changes. A public read-only fallback exists at `GET /api/integrations/webfishing/public-balance/:steamId` so packaged clients can discover a linked account without shipping `API_SECRET`.
8. Sync item definitions with `POST /api/integrations/webfishing/definitions`, then read synced avatar loadout and inventory with `GET /api/integrations/webfishing/inventory`. Synced accounts automatically receive `webfishing:tool:simple_fishing_rod` as starter WEBFISHING inventory proof. Item definitions should include `webfishing.wiki.gg` source metadata for item pages/icons whenever available.
9. Send active presence with `POST /api/integrations/webfishing/presence` and season/compendium counters with `POST /api/integrations/webfishing/stats`.
10. Before joining or accepting a lobby, call `POST /api/integrations/webfishing/server/check` with the SteamIDs in that session. The mod should only continue if every player is allowed.
11. When fish are sold, call `POST /api/integrations/webfishing/sell-fish`.
12. When shop items are bought, call `POST /api/integrations/webfishing/shop-purchase`. Include a `grant_item` object for cosmetics/tools that should mint into Illicit inventory.

IllicitCoins remain the wallet of record. Do not award coins just because a fish was caught. Fish only affect balance when sold. Shop purchases, bait, rods, cosmetics, repairs, or other WEBFISHING purchases should deduct from Illicit first, then mirror the returned balance back into WEBFISHING. WEBFISHING's local money display should use the `webfishing_money` field, which is CrabCoin rounded up to the nearest whole number for the in-game money UI.

The Lure helper can keep this mirror alive after the game finds its money controller:

```gdscript
IllicitLureBridge.configure_money_target(money_controller, "set_money", "money", 15.0)
```

If the game exposes a `FuncRef` instead, pass it directly with `configure_money_mirror(set_money_funcref, 15.0)`. The helper emits `balance_mirrored(webfishing_money, payload)` whenever a fresh wallet value is applied.

Synced WEBFISHING items use namespaced item ids such as `webfishing:cosmetic:shirt_hoodie`. New shop-minted cosmetics are standard Factory New by default, then wear through `POST /api/integrations/webfishing/items/wear`. `POST /api/integrations/webfishing/items/repair` consumes the shared Repair Kit item and repairs a WEBFISHING item in the same condition system used by Arcade/Pachinko items. WEBFISHING trade offers are written to the shared Omerta `trade_offers` table, so they appear in the Omerta Chat notifications/trade UI.

Omerta Chat exposes a WEBFISHING character editor from the WEBFISHING game tile. It reads the user's WEBFISHING inventory, shows wiki.gg-backed item icon metadata when available, and writes only the avatar/loadout arrangement. Native WEBFISHING save data is not edited by the front-end.

Servers created through the bridge should be titled with:

```text
[fork] | [username]
```

The default fork name is `resupply.locker`. Private installs can override it with `ILLICIT_WEBFISHING_FORK`, `gdweave/config.json`, or `user://illicit_webfishing_config.json`.

## Public endpoints

- `POST /api/integrations/webfishing/steam-auth`
- `GET /api/integrations/webfishing/profile`
- `POST /api/integrations/webfishing/profile/init`
- `GET /api/integrations/webfishing/balance`
- `GET /api/integrations/webfishing/public-balance/:steamId`
- `POST /api/integrations/webfishing/presence`
- `GET /api/integrations/webfishing/stats`
- `POST /api/integrations/webfishing/stats`
- `GET /api/integrations/webfishing/inventory`
- `GET /api/integrations/webfishing/avatar`
- `PATCH /api/integrations/webfishing/avatar`
- `POST /api/integrations/webfishing/server/check`
- `POST /api/integrations/webfishing/definitions`
- `POST /api/integrations/webfishing/items/grant`
- `POST /api/integrations/webfishing/items/wear`
- `POST /api/integrations/webfishing/items/repair`
- `GET /api/integrations/webfishing/trades`
- `POST /api/integrations/webfishing/trades/create`
- `POST /api/integrations/webfishing/sell-fish`
- `POST /api/integrations/webfishing/shop-purchase`
- `POST /api/integrations/webfishing/revoke`

All routes except `steam-auth` use `Authorization: Bearer <webfishing token>`.

The GDWeave manifest uses `AssemblyPath: IllicitWebfishingBridge.dll`. The bridge DLL resolves the local Steam owner, checks the public balance mirror, and writes lightweight local money/title caches for the GDScript layer. Native WEBFISHING save files are left untouched; if the mod is disabled, the local save remains available.

The legacy `/api/integrations/webfishing/save` routes intentionally return `410 Gone`. Save mirroring was removed so local WEBFISHING characters cannot overwrite the Illicit profile economy. Native WEBFISHING saves are preserved, but they are ignored while the Resupply Locker mod is enabled.

## Files

- `lure/illicit_lure_bridge.gd` - Godot/Lure helper for Steam-authenticated token sync, native save preservation, wallet calls, profile/avatar sync, and server membership checks.
- `gdweave/IllicitWebfishingBridge.dll` - Reviewed distributable GDWeave bridge used by the on-site ZIP.
- `gdweave/manifest.json` - GDWeave package metadata.
- `gdweave/config.example.json` - Optional fork-name config example. Copy to `config.json` in a local install to override the default `resupply.locker` name.
- `gdweave/bridge` - C# source project. Local `bin` and `obj` output is intentionally ignored and must not be published.
- `bepinex/IllicitWebfishingBridge.cs` - C# bridge for BepInEx-style runtimes.
