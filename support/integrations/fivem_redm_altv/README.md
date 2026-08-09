# ResupplyLocker FiveM, RedM, and alt:V sources

Keep the Illicit API key in the server resource and call the single Railway API from trusted server events. FiveM and RedM share reviewed server-side Lua logic, but each public download has its own target-specific `fxmanifest.lua`. The alt:V JavaScript resource is published separately.

## FXServer FiveM / RedM

1. Download the FiveM or RedM ResupplyLocker package and copy its `ResupplyLocker` folder into your resources directory.
2. Add the convars to `server.cfg`.
3. Add `ensure ResupplyLocker`.

```cfg
set illicit_api_url "https://illicit.up.railway.app"
set illicit_api_key "your_api_secret_here"
set illicit_account_prefix "fivem:"
set illicit_mirror_framework "none" # none, esx, qbcore, or vorp
set illicit_mirror_account "money"
ensure ResupplyLocker
```

From another server script:

```lua
TriggerEvent("illicit:add", source, 10.0, "job_payout")
TriggerEvent("illicit:deduct", source, 2.5, "shop_purchase")
TriggerEvent("illicit:sync", source)
```

The FXServer layer can mirror Illicit balances into ESX, QBCore, or VORP-style money accounts when `illicit_mirror_framework` is configured.

## alt:V

The `altv` folder exposes `getBalance`, `addCoins`, `deductCoins`, and `syncCoins` from trusted server-side JS. Store `illicitApiUrl` and `illicitApiKey` in server config or environment variables.
