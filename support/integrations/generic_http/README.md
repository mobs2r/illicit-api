# Generic HTTP adapters

Use the Lua helper when the target game has a server-side HTTP capability but no dedicated adapter yet. Use the Node helper for JavaScript runtimes, proxies, and custom server stacks. These helpers only format requests to the existing Railway API; they are not new services.

## Lua

Pass a runtime-specific `post_json` function. For GMod, FiveM, RedM, Love2D servers, or private Lua runtimes, the wrapper stays the same and only the HTTP callback changes.

Pass `get_json` as well when the runtime should mirror balances from `GET /api/private/balance/:accountId`.

FiveM/RedM-style server example:

```lua
local ResupplyLocker = require("resupplylocker_api")

local function postJson(url, body, headers, done)
  PerformHttpRequest(url, function(status, response)
    done(status >= 200 and status < 300, response)
  end, "POST", body, headers)
end

local api = ResupplyLocker.new({
  api_url = GetConvar("illicit_api_url", "https://illicit.up.railway.app"),
  api_key = GetConvar("illicit_api_key", ""),
  post_json = postJson
})

-- Call only after your server has verified the event and player identity.
api:add_coins("fivem:player-42", 250, "quest_complete", function(ok, response)
  print(ok and "Reward recorded" or ("Reward failed: " .. tostring(response)))
end)
```

## Node

Import `generic_http/node/illicit-api-client.js` and call `balance`, `add`, `deduct`, or `grantItem` from trusted server-side events.

CommonJS server example:

```javascript
const { IllicitApiClient } = require('./resupplylocker-api-client');

// ILLICIT_API_KEY stays in the trusted server environment.
const api = new IllicitApiClient({
  apiUrl: process.env.ILLICIT_API_URL,
  apiKey: process.env.ILLICIT_API_KEY,
  serverCredential: process.env.RESUPPLY_SERVER_CREDENTIAL
});

const accountId = api.accountId('game', 'player-42');

async function rewardVerifiedQuest() {
  // Call only after your server has verified the event and player identity.
  await api.add(accountId, 250, 'quest_complete');
  const wallet = await api.balance(accountId);
  console.log(wallet);
}

rewardVerifiedQuest().catch(console.error);
```

For premium server features, provision a server under an Illicit ID, copy its
one-time `resupply_v1_...` credential into the trusted server environment, and
call `await api.hasProCapability()` before enabling the premium feature. For a
capability-only connector, do not configure the broad root key at all:

```javascript
const api = new IllicitApiClient({
  apiUrl: process.env.ILLICIT_API_URL,
  apiKey: '',
  serverCredential: process.env.RESUPPLY_SERVER_CREDENTIAL
});

if (await api.hasEntitlement('resupply.server.pro')) {
  // Enable this server's licensed feature.
}
```

The scoped call sends only the server credential. It returns active `resupply.*`
feature keys and expiries, while `hasProCapability()` remains compatible with
older `pro` responses. The API determines access from active entitlements, not
browser payment state. Calling `balance`, `add`, `deduct`, or `grantItem` without
`ILLICIT_API_KEY` fails locally; a scoped credential never silently becomes a
root economy credential. Premium adapter features have not shipped yet, and
ordinary balance/item endpoints do not automatically become paid or restricted.
