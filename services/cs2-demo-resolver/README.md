# CS2 demo resolver

This is a separately deployed, server-only Railway service. It signs a dedicated Steam service account into app 730, asks the CS2 Game Coordinator for a match identified by a sharing code, downloads the short-lived Valve replay, decompresses it, validates the CS2 demo header, and publishes a private random URL for Omerta to fetch.

It never receives a player's Steam password, browser cookies, Game Authentication Code, or Chaster token. The only input is a CS2 sharing code already discovered by Omerta. Requests require `Authorization: Bearer $RESOLVER_SHARED_TOKEN`.

Deploy this directory as its own Railway service and set the variables in `.env.example`. Set Omerta's `CS2_DEMO_RESOLVER_URL` to `https://YOUR-RESOLVER/resolve` and set both services to the same random resolver token.

## Steam refresh token

`STEAM_REFRESH_TOKEN` is the dedicated service account's current refresh token. `STEAM_REFRESH_TOKEN_FILE` is the path of a file that survives restarts. The process never logs either value.

- When the file is set and non-empty, that file is the token used to log in.
- When the file is set but missing or empty, the process falls back to `STEAM_REFRESH_TOKEN`. After a successful login it writes that token to the file with an atomic replace and mode `0600`.
- Renewal is enabled only when the file is set. steam-user emits a new token only if `renewRefreshTokens` is on, and the previous token stops working. Each renewed token is written to the file before the process uses it for a later login.
- When the file is unset, renewal stays off, matching the previous login behavior, and the process logs a warning that a renewal cannot be kept. Leaving renewal on would invalidate `STEAM_REFRESH_TOKEN` with nowhere to store the replacement.
- A login attempt that produces neither `loggedOn` nor an error is logged off and retried with the same backoff as other recoverable Steam disconnects, so `/health` does not sit at `steamOnline: false` with no retry scheduled.
- `logOn` is not called again while a login is already in flight. steam-user throws "Already attempting to log on" from a later tick, which crashes the process if a retry overlaps Steam's own reconnect.
- After `loggedOn`, the process clears any playing session and calls `gamesPlayed(730)` so CS2 emits `appLaunched` and the Game Coordinator client hello can start. A blocked playing session is reclaimed. If `connectedToGC` does not arrive, CS2 is relaunched and `/health` reports that stall in `lastError`.

Run `pnpm generate-token -- C:\\secure\\steam-refresh-token.txt` on a trusted machine to display a Steam QR code and write a SteamClient refresh token without printing the token. Use a dedicated account that owns CS2. Put that token in `STEAM_REFRESH_TOKEN` for the first boot, or copy the file to the volume path below, then delete the workstation copy.

## Railway volume

The token file has to live on a volume. The container filesystem is wiped on every deploy.

1. In the resolver service, add a volume of **1 GB** mounted at `/data`.
2. Set `STEAM_REFRESH_TOKEN_FILE=/data/steam-refresh-token`.
3. Set `STEAM_REFRESH_TOKEN` to the current token so the first boot can create the file. Later boots read `/data/steam-refresh-token`, including after Steam renews it.
4. Set the rest of the variables from `.env.example` (`RESOLVER_SHARED_TOKEN`, `PUBLIC_BASE_URL`, and the demo limits). Do not commit a real token.

The resolver serializes Game Coordinator requests, matches replies by decoded 64-bit match ID, allowlists `replay*.valve.net`, blocks private DNS answers and redirect escapes, limits compressed and decompressed bytes, validates `PBDEMS2`, and expires published demos after ten minutes by default. The compressed download cap follows the decompressed cap. A lower `MAX_COMPRESSED_DEMO_BYTES`, including the old 80 MiB example, is raised at startup. Left at 80 MiB, a long match is rejected with HTTP 413 before decompression, the share code is marked failed, and the extension shows Processing failed with no automatic retry.
