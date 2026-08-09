# Minecraft compatibility layers

Minecraft support is split by server/runtime layer:

- `paper` is a Paper/Bukkit plugin that can register as a Vault economy provider. Towny, Factions, shop plugins, and Essentials-style economy commands can read the mirrored IllicitCoin wallet through Vault or command sync.
- `fabric_forge` is framework-neutral shared source for maintainers. Downloads publish it as distinct Fabric and Forge/NeoForge starter archives so loader installations are never mixed.
- `bedrock_proxy` is a Node helper for Bedrock servers, proxy layers, or add-on companions that can keep the API key outside the client.

Keep the API key in server config, never in a client mod.

These are source integrations, not interchangeable precompiled mods. Build against one target loader and its Minecraft version, and publish the resulting JAR only for that loader.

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

If the server can map a player to a linked SteamID64, use that SteamID64. Otherwise use a stable namespaced id like `minecraft:<uuid>`.

## Economy mirroring

Use `GET /api/private/balance/:accountId` to mirror the current Illicit balance into the local framework. The Paper layer can either expose IllicitCoins as the Vault economy or run configured console commands such as `eco set {player} {balance}` when another economy plugin must hold the copied balance.
