# Minecraft integration

Use an existing Paper/Spigot/Fabric/Forge plugin or server-side proxy to call the
single Railway API. Keep the API key in server config, never in a client mod.

## Endpoint examples

Reward a player:

```json
{ "steam_id": "minecraft:<uuid>", "amount": 5, "reason": "minecraft_advancement" }
```

Suggested event reasons:

- `minecraft_player_kill`
- `minecraft_advancement`
- `minecraft_vote`
- `minecraft_playtime`
- `minecraft_quest`

If the server can map a player to a linked SteamID64, use that SteamID64.
Otherwise use a stable namespaced id like `minecraft:<uuid>`.
