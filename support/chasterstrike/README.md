# Chaster-Strike internals

Chaster-Strike is part of the existing Illicit Express app. It is not a second site or a Next.js service. `/chaster-strike` opens the CS2 game detail directly.

- `rules.js` contains the three expandable consequence presets and returns a transparent breakdown plus a small list of planned actions.
- `parse-demo-worker.cjs` loads `@laihoe/demoparser2` in a child process. A damaged native-parser input can terminate the worker without taking down the Railway web server.
- `rules.test.js` provides dependency-free checks and runs as part of `npm run check`.
- `share-codes.js` validates and masks Steam values, fingerprints secrets with a keyed HMAC for deduplication, and parses Steam retry delays.

The optional Omerta console lives in the Counter-Strike 2 game detail inside `index.html` and requires the existing Omerta login and adult-access check. The Chaster partner extension is independent: its authenticated wearer can connect Steam match history directly without creating an Omerta account.

## Chaster partner extension

The production Chaster developer form uses these public HTTPS pages:

- Main page: `https://illicit.up.railway.app/chaster-strike/extension`
- Configuration page: `https://illicit.up.railway.app/chaster-strike/extension/config`
- Webhook: `https://illicit.up.railway.app/webhooks/chasterstrike`

Chaster passes `mainToken` and `partnerConfigurationToken` in an encoded JSON
URL hash. The iframe removes the hash after reading it and sends the token to
the same-origin backend. Only the backend calls Chaster's Extensions API. Set
`CHASTER_EXTENSION_API_TOKEN` to a developer token generated for the same
application and set `CHASTER_EXTENSION_CLIENT_ID` if that application's client
ID differs from `CHASTER_CLIENT_ID`.

`POST /api/chasterstrike/extension/steam-connection` accepts a wearer main token,
SteamID64, Game Authentication Code, and recent match share code. The server
checks the exact wearer and extension, verifies the supplied codes with Valve,
then saves the encrypted credentials and initial queue in one transaction.
The client cannot select an account owner, and holders cannot submit or read
these credentials. This authorizes match access only, not an Omerta Steam login.
Existing linked Omerta users retain their account owner. Otherwise a backend-only
`chasterstrike_principals` identity owns the connection, queue, and results without
a `players` row. Later Omerta linking does not silently move standalone history.
Automatic processing uses the same timestamp, player, deduplication, and one-shot
action checks for both owner types. Manual review in the Omerta console still
requires a linked Omerta account. The resolver health indicator checks its Steam
GC connection rather than equating configured environment variables with readiness.

The configuration page supports Chaster's parent-window save handshake and
stores the selected consequence preset, official-match policy, clutch-freeze
policy, and manual-verification preference in the Chaster session
configuration. Active extension sessions take precedence over the account's
local preset. Parsed extension-session judgements apply automatically by
default. Enabling manual verification keeps them pending for review. Applying
a judgement uses the partner session action endpoint when an active session is
known, with the existing Public API OAuth flow retained as a fallback.

The webhook requires dedicated Basic Auth. Both `CHASTER_STRIKE_WEBHOOK_USERNAME`
and `CHASTER_STRIKE_WEBHOOK_PASSWORD` must be non-empty. `/health` reports
`integrations.chaster_extension_webhook_configured`, which is true only when
both values are non-empty. Missing credentials answer 503. Wrong credentials
answer 401. Created, updated, and deleted session events, and
`action_log.created`, are persisted idempotently by Chaster `requestId`. Any
other authenticated event, including `lock_event.created` and Chaster test
events, is acknowledged with 204 and ignored. Full webhook payloads and iframe
tokens are never stored.

Chaster OAuth always requests `offline_access` alongside `locks` and `keyholder`. Chaster's normal access token is short lived; offline access is required so a match can be analyzed and explicitly applied after the original browser authorization window. Older grants without it are shown as needing one reauthorization instead of failing later at Apply.

Lock actions follow Chaster's resolved `permissions.grants` contract. Only adding time keeps the legacy wearer/keyholder fallback. Removing time and freezing require explicit grants. This planner never emits unfreeze.

The authenticated API routes live in `server.js`:

- `GET /api/chasterstrike/dashboard`
- `PUT /api/chasterstrike/contract`
- `POST /api/chasterstrike/steam-connection`
- `POST /api/chasterstrike/share-code`
- `POST /api/chasterstrike/sync`
- `DELETE /api/chasterstrike/steam-connection`
- `POST /api/chasterstrike/analyze`
- `GET /api/chasterstrike/history`
- `POST /api/chasterstrike/:analysisId/apply`

Every consequence remains a separately claimed one-shot operation. Extension sessions apply a new parsed judgement automatically unless their configuration requires manual verification; non-extension and manual-verification flows retain the Apply button. The database row must still be `pending` before the server atomically claims it. An applied, partial, failed, or uncertain action is not retried automatically.

`chasterstrike_steam_connections` and `chasterstrike_share_codes` keep the Steam game-auth code and sharing codes encrypted with the same AES-GCM envelope used for OAuth tokens. `chasterstrike_lock_profiles` stores only lock ID/title/status plus Chaster user ID, username, and HTTPS avatar for wearer/keyholder snapshots. The account's own Steam and Chaster profiles remain in `auth_identities`.

`STEAM_API_KEY` lets the server call Valve's `GetNextMatchSharingCode` endpoint with the linked Steam ID, the user-supplied Game Authentication Code, and the latest known match token. HTTP 403/412 responses put the connection into `needs_attention`; HTTP 429/503 responses set a retry time and stop the chain. A sync discovers at most 20 codes per request.

Users may also paste any completed CS2 match sharing code into the private queue. The browser receives only its masked hint after submission. The full code is encrypted server-side and is never returned by the dashboard.

Direct `.dem` upload needs no resolver. Valve's match-history endpoint returns sharing codes, not demo bytes, so a raw or queued sharing code needs the isolated Steam Game Coordinator service in `services/cs2-demo-resolver`. Configure its `/resolve` URL and shared bearer token through `CS2_DEMO_RESOLVER_URL` and `CS2_DEMO_RESOLVER_TOKEN`.

With resolver and Chaster extension credentials present, the background worker runs every 90 seconds by default. It serializes Steam history sync per account with a Postgres advisory lock, claims each queued code atomically, resolves and parses the demo for the wearer's exact linked SteamID64, and refuses automatic application if Valve's match timestamp predates the extension session. Demo hashes and player IDs make analysis idempotent; action rows still use the existing one-shot claim. Resolver outages are retried after a cooldown, while expired, malformed, wrong-player, and pre-session demos become terminal inbox entries instead of being applied.

## Round Tape and Contracts

Apply the additive Strike block in `support/start-up.sql` before deploying this change. The new contract table is backend-only with RLS enabled and no browser policies. No live migration or lock action is part of the test suite.

Kills, fractional assists, and modest headshot credits offset deaths. Round lines add first-death taxes, multi-kill credits, and clutch-win credits. Freeze requires preset/contract opt-in plus either the severe-loss cliff or a lost 1v3+ decisive round. A recorded match-end event identifies a decisive round; missing roster snapshots never infer a clutch. The native parser remains in its worker. Tick output must use row arrays (`orderBySteamid: false`), not grouped objects.

RUSH demos need the patched parser built into `vendor/demoparser2` (see its README). The Railway build compiles it from a pinned demoparser commit; `demoparser.cjs` loads it on glibc Linux x64 and falls back to the npm package elsewhere. RUSH servers send `game_mode 6` without `game_type`, which `demoMode` reads as RUSH.

rank_v2 amounts live in the contract's `amounts` object, keyed as in `MODERN_AMOUNTS` (rewards stored as positive seconds). Inputs accept `90`, `"90s"`, `"5m"`, `"1.5h"`, `"1h30m"` or `"2d"`; missing keys fall back to the old fixed values, so saved configs score the same. With Freeze on, `freezeMode: "timed"` (the default) adds the `frost` amount on top of the match limit instead of emitting a Chaster freeze; `"indefinite"` emits the freeze. The severe-loss cliff is 16 deaths, 10 in Wingman and 8 in RUSH. Legacy and rank_v1 contracts are unchanged.

Unknown, casual, deathmatch, and unrecognized numeric modes are low-confidence. By default they cannot earn relief. Header mode labels are not proof of demo authenticity. Manual low-confidence Apply requires explicit acknowledgement; the extension's automatic policy supplies that acknowledgement but still honors the official-only relief restriction. Do not use uploaded demos as trusted competitive attestation.

The dashboard inbox shows saved pending judgements and their original MATCH/ROUND tape. Opening a judgement only previews it. Manual uploads and non-extension share codes still require Analyze. For active extension sessions, Steam sync, resolver download, analysis, and application are automatic unless manual verification is enabled. Legacy rows retain their original stored actions instead of being re-scored behind the user's back.

TF2 is intentionally separate. Valve has no CS2-style TF2 share-code replay endpoint. `support/tf2/demos-tf.js` provides safe public SourceTV discovery for community matches, while `support/tf2/illicit-auto-record.cfg` enables TF2's built-in demo recording for official matches. See `support/tf2/README.md` for the parser and paired local-companion boundary; TF2 is not advertised as fully automatic until that upload and parser path is complete.

Saved JSON contracts default to balanced. Keyholder snapshots prevent loosening any reward/tax/limit; selecting a preset cannot bypass that check. A pending judgement that predates a tighter protected contract cannot apply. Daily relief is reserved atomically per account at Apply (midnight UTC reset), before contacting Chaster. Failed, partial, or uncertain attempts keep their reservation. Concurrent requests cannot spend the same daily allowance. Processing results are also non-retryable; remote calls never run inside a database transaction.

## Zeus shock companion

`support/chasterstrike/zeus-shock/` is a local Node program the wearer runs on their own Windows or Linux PC. It watches for a Zeus x27 kill of that player and can fire their PiShock. Official matches use a playback-mix fingerprint of the victim taser hit plus a one-step local GSI death. Windows capture is WASAPI loopback. Linux capture is `pw-record` or `parec` on the default sink monitor. Community servers can still use the console weapon line. Dry-run stays on until the wearer turns it off. The folder README describes the gates and the cases the output mix cannot prove.

The settings page section is Companion App. `/chasterstrike/companion/download?os=windows|linux` chooses a source in this order: `CHASTERSTRIKE_COMPANION_DOWNLOAD_URL_WINDOWS` or `CHASTERSTRIKE_COMPANION_DOWNLOAD_URL_LINUX`, then the shared `CHASTERSTRIKE_COMPANION_DOWNLOAD_URL`, then a private GitHub release streamed by this server, then a `dist/Chaster-Strike.exe` or `dist/Chaster-Strike.AppImage` file on disk. An explicit URL is a redirect. The GitHub path streams the asset and does not send the client the token or the signed asset URL. With nothing configured the route returns a short 503 page. Downloads are limited to 12 per 10 minutes per IP. The section is hidden when neither OS has a target. The setup guide is served at `/chasterstrike/companion/guide`.

The binaries live in the private repo `mobs2r/chaster-strike` (release `companion-v0.1.0` has `Chaster-Strike.exe` and `Chaster-Strike.AppImage`). Omerta reads them with `CHASTERSTRIKE_COMPANION_GITHUB_TOKEN`. That value is a fine-grained personal access token: resource owner `mobs2r`, only the `mobs2r/chaster-strike` repository, Contents set to Read-only. `CHASTERSTRIKE_COMPANION_RELEASE_REPO` defaults to `mobs2r/chaster-strike`. `CHASTERSTRIKE_COMPANION_RELEASE_TAG` defaults to `latest`. Release metadata is cached for about 10 minutes, and the file can be cached under `/tmp` (or `CHASTERSTRIKE_COMPANION_CACHE_DIR`) up to `CHASTERSTRIKE_COMPANION_CACHE_MAX_BYTES` (default 400 MiB). Do not log the token, put it in the companion app, or commit it.

This repo's Actions `GITHUB_TOKEN` cannot publish to `mobs2r/chaster-strike`. Publish there from a machine that can see that repo:

```bash
gh release create companion-v0.1.0 -R mobs2r/chaster-strike --verify-tag --title companion-v0.1.0 --notes "Chaster-Strike companion"
gh release upload companion-v0.1.0 -R mobs2r/chaster-strike dist/Chaster-Strike.exe dist/Chaster-Strike.AppImage --clobber
```

`.github/workflows/companion-app.yml` creates the release in this repo when the tag does not already have one, then uploads the artifact. If the `CHASTER_STRIKE_RELEASE_TOKEN` secret is set, that same workflow also uploads to `mobs2r/chaster-strike`. That secret is a write token and is separate from the read-only token above. Leave it unset and the workflow prints the `gh release create/upload -R mobs2r/chaster-strike` command instead.

Sign in with Chaster in the tray app uses the existing confidential client. The browser returns to the existing `CHASTER_CALLBACK_URL`. No new Chaster redirect URI is required. `CHASTERSTRIKE_COMPANION_OAUTH` is optional: unset means companion sign-in is on when `CHASTER_CLIENT_ID`, `CHASTER_CLIENT_SECRET`, and `CHASTER_CALLBACK_URL` are set, and `0` turns those companion routes off. The app stores tokens in the OS keychain and never receives the client secret. A live Zeus death can add the lock's existing `deathTax` through the extension action API when that lock already has a session. That read uses the current tables and does not add one.
