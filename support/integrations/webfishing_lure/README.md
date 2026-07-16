# WEBFISHING compatibility layers

WEBFISHING money should be mirrored from IllicitCoins. The Illicit balance is the source of truth: read `GET /api/private/balance/:accountId` when the player joins or the local wallet UI opens, set the local WEBFISHING money display from that value, then mutate Illicit only when WEBFISHING performs a money transaction.

Do not award coins just because a fish was caught. Fish only affect Illicit balance when the player sells them. Shop purchases, bait, rods, cosmetics, repairs, or other in-game purchases should deduct from Illicit first, then mirror the returned balance back into WEBFISHING.

Example fish sale payload:

```json
{ "steam_id": "webfishing:<player-id>", "amount": 7.5, "reason": "webfishing_sell_fish" }
```

Example shop purchase payload:

```json
{ "steam_id": "webfishing:<player-id>", "amount": 3.25, "reason": "webfishing_shop_purchase:rod" }
```

Example item grant:

```json
{ "steam_id": "webfishing:<player-id>", "item_id": "dailyScratcher", "quantity": 1, "source": "webfishing_shop_bonus" }
```

For Steam-linked players, pass their SteamID64. For non-Steam local accounts, use a namespaced id such as `webfishing:<player-id>`.

## Files

- `lure/illicit_lure_bridge.gd` - Godot/Lure-style helper with mirror, sell, and shop purchase calls.
- `gdweave/manifest.json` - package metadata for a GDWeave-style mod package.
- `bepinex/IllicitWebfishingBridge.cs` - C# bridge for BepInEx-style runtimes.
