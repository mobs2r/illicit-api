# FiveM / RedM / alt:V integration

Keep the Illicit API key in the server resource and call the single Railway API
from trusted server events. The included FXServer Lua resource is enough for
FiveM and RedM. For alt:V, use the same endpoint contract from an existing
server-side JS resource rather than adding another bridge.

## FXServer FiveM / RedM

1. Copy `fxserver` into your resources folder as `illicit_economy`.
2. Add the convars to `server.cfg`.
3. Add `ensure illicit_economy`.

```cfg
set illicit_api_url "https://your-api.example"
set illicit_api_key "your_api_secret_here"
set illicit_account_prefix "fivem:"
ensure illicit_economy
```

From another server script:

```lua
TriggerEvent("illicit:add", source, 10.0, "job_payout")
TriggerEvent("illicit:deduct", source, 2.5, "shop_purchase")
```

## alt:V endpoint shape

```js
await fetch(`${API_URL}/api/private/add`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Api-Key': API_KEY },
  body: JSON.stringify({ steam_id: `altv:${player.socialId}`, amount: 10, reason: 'altv_job_payout' })
});
```
