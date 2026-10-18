# Counter-Strike compatibility layers

These adapters group Counter-Strike support by modding framework instead of by
game title.

- `sourcemod` targets CS:S and legacy CS:GO servers that can run SourceMod with
  a server-side HTTP extension such as SteamWorks.
- `counterstrikesharp` targets Counter-Strike 2 servers.
- `http_bridge` is a small Node helper for custom game coordinator, community
  builds, or private server stacks that already receive match events.

All adapters call the same Railway Illicit API and keep `API_SECRET` server-side.
They are untested starter compatibility layers until a live server verifies them.

Locked Launch for Counter-Strike: Source and Counter-Strike 1.6 is a separate pair of plugins, `sourcemod/scripting/illicit_locked_launch.sp` and `amxmodx/scripting/illicit_locked_launch.sma`. They authenticate with a per-server bridge token instead of `API_SECRET`. Setup, the lack of demo parsing, and the approval rules are in `support/css/README.md` and `support/cs16/README.md`.
