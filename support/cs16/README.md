# Counter-Strike 1.6 Locked Launch

GoldSrc has no Valve share code and no official match API. Evidence comes from the AMX Mod X plugin on a server the player opted into. This repo does not parse GoldSrc `.dem` files.

Plugin: `support/integrations/counter_strike/amxmodx/scripting/illicit_locked_launch.sma`.

## HTTP module

AMXX cannot do HTTPS with stock sockets. Install [easy_http](https://github.com/Next21Team/AmxxEasyHttp) (Next21Team/AmxxEasyHttp, libcurl). The shipped `easy_http.inc` only declares the natives `ezhttp_create_options`, `ezhttp_option_set_header`, `ezhttp_option_set_body`, `ezhttp_get`, `ezhttp_post`, `ezhttp_get_http_code`, and `ezhttp_get_data` so the plugin can compile. The server must load the real curl module. ReAPI provides game hooks, not HTTP, and this plugin does not use it. The curl module is another HTTPS option and is not what the shipped plugin calls.

## Server

```
illicit_ll_url "https://your-api-origin"
illicit_ll_token "the-one-time-server-token"
log on
```

`log on` is required for bomb plant, defuse, explosion, and hostage rescue. Deaths, team changes, round start (`HLTV`), and round end (`SendAudio`) do not need logs. Pawn integers are 32-bit, so the plugin sends the `STEAM_` authid and the API converts it. AMXX team numbers are T = 1 and CT = 2.

Scoring, opt-in, approval, and `CLASSIC_CS_AUTO_PENALTIES` are documented in `support/css/README.md`.
