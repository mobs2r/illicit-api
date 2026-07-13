# Generic HTTP adapters

Use the Lua helper when the target game has a server-side HTTP capability but no
dedicated adapter yet. The helper only formats requests to the existing Railway
API; it is not a new service.

## Lua

Pass a runtime-specific `post_json` function. For GMod, FiveM, RedM, LÖVE2D
servers, or private Lua runtimes, the wrapper stays the same and only the HTTP
callback changes.
