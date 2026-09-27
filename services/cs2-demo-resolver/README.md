# CS2 demo resolver

This is a separately deployed, server-only Railway service. It signs a dedicated Steam service account into app 730, asks the CS2 Game Coordinator for a match identified by a sharing code, downloads the short-lived Valve replay, decompresses it, validates the CS2 demo header, and publishes a private random URL for Omerta to fetch.

It never receives a player's Steam password, browser cookies, Game Authentication Code, or Chaster token. The only input is a CS2 sharing code already discovered by Omerta. Requests require `Authorization: Bearer $RESOLVER_SHARED_TOKEN`.

Deploy this directory as its own Railway service, set the variables in `.env.example`, and give it a small persistent volume only if `STEAM_REFRESH_TOKEN_FILE` is used. Set Omerta's `CS2_DEMO_RESOLVER_URL` to `https://YOUR-RESOLVER/resolve` and set both services to the same random resolver token.

Run `pnpm generate-token -- C:\\secure\\steam-refresh-token.txt` on a trusted machine to display a Steam QR code and write a SteamClient refresh token without printing the token. Use a dedicated account that owns CS2. Store the file as a private Railway variable or mount it on the resolver's volume, then delete the workstation copy.

The resolver serializes Game Coordinator requests, matches replies by decoded 64-bit match ID, allowlists `replay*.valve.net`, blocks private DNS answers and redirect escapes, limits compressed and decompressed bytes, validates `PBDEMS2`, and expires published demos after ten minutes by default.
