# Project Zomboid integration

This Lua helper keeps the Illicit API key server-side and calls the single Railway API for survival milestone, rare loot, faction, and challenge rewards.

## Setup

1. Copy `media/lua/server/IllicitZomboid.lua` into a server mod folder.
2. Edit `IllicitZomboid.Config.ApiUrl` and `IllicitZomboid.Config.ApiKey`.
3. Wire the reward and mirror helpers into trusted server events.

```lua
IllicitZomboid.RewardPlayer(player, 5.0, "zomboid_survived_day")
IllicitZomboid.GrantItem(player, "dailyScratcher", 1, "zomboid_rare_loot")
IllicitZomboid.GetBalance(player, function(ok, body) print(body) end)
```

Project Zomboid server builds differ in available HTTP helpers. If your runtime does not expose `sendHttpRequest`, assign `IllicitZomboid.PostJson` to your own server-side HTTP function and `IllicitZomboid.GetJson` to the matching GET helper. `mod.info` and `workshop.txt` are included as untested packaging starters.
