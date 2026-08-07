# Chaster-Strike internals

Chaster-Strike is part of the existing Illicit Express app. It is not a second site or a Next.js service. `/chaster-strike` opens the CS2 game detail directly.

- `rules.js` contains the three expandable consequence presets and returns a transparent breakdown plus a small list of planned actions.
- `parse-demo-worker.cjs` loads `@laihoe/demoparser2` in a child process. A damaged native-parser input can terminate the worker without taking down the Railway web server.
- `rules.test.js` provides dependency-free checks and runs as part of `npm run check`.
- `share-codes.js` validates and masks Steam values, fingerprints secrets with a keyed HMAC for deduplication, and parses Steam retry delays.

The UI lives in the Counter-Strike 2 game detail inside `index.html` and uses the existing Omerta login and browser session. Steam and Chaster are linked through the existing Connected Accounts ticket flow instead of creating a Chaster-Strike-specific login path. Chaster linking requires a fresh 18+ proof before any Chaster-Strike API route is available.

Lock actions follow Chaster's current resolved `permissions.grants` contract. The connected role is only a legacy fallback when an older lock response has no permission block; custom and full-trust locks use their explicit `lock.time.add`, `lock.time.remove`, `lock.freeze`, and `lock.unfreeze` grants.

The authenticated API routes live in `server.js`:

- `GET /api/chasterstrike/dashboard`
- `POST /api/chasterstrike/steam-connection`
- `POST /api/chasterstrike/sync`
- `DELETE /api/chasterstrike/steam-connection`
- `POST /api/chasterstrike/analyze`
- `GET /api/chasterstrike/history`
- `POST /api/chasterstrike/:analysisId/apply`

Analysis is deliberately separate from applying a consequence. The database row must still be `pending` before the server atomically claims it. An applied, partial, failed, or uncertain action is not retried automatically.

`chasterstrike_steam_connections` and `chasterstrike_share_codes` keep the Steam game-auth code and sharing codes encrypted with the same AES-GCM envelope used for OAuth tokens. `chasterstrike_lock_profiles` stores only lock ID/title/status plus Chaster user ID, username, and HTTPS avatar for wearer/keyholder snapshots. The account's own Steam and Chaster profiles remain in `auth_identities`.

`STEAM_API_KEY` lets the server call Valve's `GetNextMatchSharingCode` endpoint with the linked Steam ID, the user-supplied Game Authentication Code, and the latest known match token. HTTP 403/412 responses put the connection into `needs_attention`; HTTP 429/503 responses set a retry time and stop the chain. A sync discovers at most 20 codes per request.

Direct `.dem` upload needs no resolver. Valve's match-history endpoint returns sharing codes, not demo bytes, so a raw or queued sharing code still needs an external Steam Game Coordinator-aware resolver configured with `CS2_DEMO_RESOLVER_URL`; the resolver must return a public HTTPS URL to a decompressed `.dem` file.
