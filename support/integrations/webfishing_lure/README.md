# WEBFISHING compatibility layer

This package is designed for public Thunderstore-style distribution. It must not include `API_SECRET`, `ILLICIT_API_KEY`, or any other server-wide secret.

WEBFISHING links through the player's Steam profile automatically. Inside WEBFISHING, the mod asks Steam for a user auth ticket, sends that ticket to Illicit API, and receives a scoped WEBFISHING token if Steam validates the ticket. If that Steam profile is already connected to an Omerta account, the token uses that account. If it has never been seen before, Illicit API creates a Steam-backed Omerta profile on first launch.

The scoped token can only call WEBFISHING wallet routes for that one linked account. It cannot call admin/private API routes, mint arbitrary inventory, read other users, or use the server master secret.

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

4. Store the returned `access_token` locally. The returned `account.created` value is `true` when the API created a new Steam-backed profile during this launch.
5. Mirror wallet state with `GET /api/integrations/webfishing/balance`.
6. When fish are sold, call `POST /api/integrations/webfishing/sell-fish`.
7. When shop items are bought, call `POST /api/integrations/webfishing/shop-purchase`.

IllicitCoins remain the wallet of record. Do not award coins just because a fish was caught. Fish only affect balance when sold. Shop purchases, bait, rods, cosmetics, repairs, or other WEBFISHING purchases should deduct from Illicit first, then mirror the returned balance back into WEBFISHING.

## Public endpoints

- `POST /api/integrations/webfishing/steam-auth`
- `GET /api/integrations/webfishing/balance`
- `POST /api/integrations/webfishing/sell-fish`
- `POST /api/integrations/webfishing/shop-purchase`
- `POST /api/integrations/webfishing/revoke`

All routes except `steam-auth` use `Authorization: Bearer <webfishing token>`.

## Files

- `lure/illicit_lure_bridge.gd` - Godot/Lure helper for Steam-authenticated token sync and wallet calls.
- `gdweave/manifest.json` - GDWeave package metadata.
- `bepinex/IllicitWebfishingBridge.cs` - C# bridge for BepInEx-style runtimes.
