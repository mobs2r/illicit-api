# WEBFISHING compatibility layers

Wire Lure, GDWeave, BepInEx-style, catch, sell, rare fish, rod, bait, or cosmetic hooks into the single Railway API. Keep reward calculation in trusted mod code and send only the final server-approved mutation.

Example reward payload:

```json
{ "steam_id": "webfishing:<player-id>", "amount": 7.5, "reason": "webfishing_catch:rare" }
```

Example item grant:

```json
{ "steam_id": "webfishing:<player-id>", "item_id": "dailyScratcher", "quantity": 1, "source": "webfishing_catch" }
```

For Steam-linked players, pass their SteamID64. For non-Steam local accounts, use a namespaced id such as `webfishing:<player-id>`.

## Files

- `lure/illicit_lure_bridge.gd` - Godot/Lure-style helper with balance, add, and deduct calls.
- `gdweave/manifest.json` - package metadata for a GDWeave-style mod package.
- `bepinex/IllicitWebfishingBridge.cs` - C# bridge for BepInEx-style runtimes.
