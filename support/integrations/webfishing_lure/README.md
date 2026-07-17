# WEBFISHING compatibility layer

This package is designed for public Thunderstore-style distribution. It must not include `API_SECRET`, `ILLICIT_API_KEY`, or any other server-wide secret.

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
5. Delete local WEBFISHING save data before gameplay. Existing local characters should not be imported into the Illicit economy.
6. Call `POST /api/integrations/webfishing/profile/init`. The response returns `delete_local_save: true`, `skip_tutorial: true`, `import_allowed: false`, and `restrict_servers: true`.
7. Mirror wallet state with `GET /api/integrations/webfishing/balance`.
8. Sync item definitions with `POST /api/integrations/webfishing/definitions`, then read synced profile, avatar loadout, and inventory with `GET /api/integrations/webfishing/inventory`.
9. Before joining or accepting a lobby, call `POST /api/integrations/webfishing/server/check` with the SteamIDs in that session. The mod should only continue if every player is allowed.
10. When fish are sold, call `POST /api/integrations/webfishing/sell-fish`.
11. When shop items are bought, call `POST /api/integrations/webfishing/shop-purchase`. Include a `grant_item` object for cosmetics/tools that should mint into Illicit inventory.

IllicitCoins remain the wallet of record. Do not award coins just because a fish was caught. Fish only affect balance when sold. Shop purchases, bait, rods, cosmetics, repairs, or other WEBFISHING purchases should deduct from Illicit first, then mirror the returned balance back into WEBFISHING. WEBFISHING's local money display should use the `webfishing_money` field, which is CrabCoin rounded up to the nearest whole number for the in-game money UI.

Synced WEBFISHING items use namespaced item ids such as `webfishing:cosmetic:shirt_hoodie`. New shop-minted cosmetics are standard Factory New by default, then wear through `POST /api/integrations/webfishing/items/wear`. `POST /api/integrations/webfishing/items/repair` consumes the shared Repair Kit item and repairs a WEBFISHING item in the same condition system used by Arcade/Pachinko items. WEBFISHING trade offers are written to the shared Omerta `trade_offers` table, so they appear in the Omerta Chat notifications/trade UI.

Omerta Chat also exposes a WEBFISHING profile editor from the WEBFISHING game tile. It reads the user's WEBFISHING inventory and writes the avatar loadout to the same Illicit profile the mod receives in-game.

## Public endpoints

- `POST /api/integrations/webfishing/steam-auth`
- `GET /api/integrations/webfishing/profile`
- `POST /api/integrations/webfishing/profile/init`
- `GET /api/integrations/webfishing/balance`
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

The legacy `/api/integrations/webfishing/save` routes intentionally return `410 Gone`. Save mirroring was removed so local WEBFISHING characters cannot overwrite the Illicit profile economy.

## Files

- `lure/illicit_lure_bridge.gd` - Godot/Lure helper for Steam-authenticated token sync, local save deletion, wallet calls, profile/avatar sync, and server membership checks.
- `gdweave/manifest.json` - GDWeave package metadata.
- `bepinex/IllicitWebfishingBridge.cs` - C# bridge for BepInEx-style runtimes.
