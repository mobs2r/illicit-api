# Generic HTTP adapters

Use the Lua helper when the target game has a server-side HTTP capability but no dedicated adapter yet. Use the Node helper for JavaScript runtimes, proxies, and custom server stacks. These helpers only format requests to the existing Railway API; they are not new services.

## Lua

Pass a runtime-specific `post_json` function. For GMod, FiveM, RedM, Love2D servers, or private Lua runtimes, the wrapper stays the same and only the HTTP callback changes.

Pass `get_json` as well when the runtime should mirror balances from `GET /api/private/balance/:accountId`.

## Node

Import `generic_http/node/illicit-api-client.js` and call `balance`, `add`, `deduct`, or `grantItem` from trusted server-side events.
