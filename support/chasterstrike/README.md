# Chaster-Strike internals

Chaster-Strike is part of the existing Illicit Express app. It is not a second site or a Next.js service. `/chaster-strike` opens the CS2 game detail directly.

- `rules.js` contains the three expandable consequence presets and returns a transparent breakdown plus a small list of planned actions.
- `parse-demo-worker.cjs` loads `@laihoe/demoparser2` in a child process. A damaged native-parser input can terminate the worker without taking down the Railway web server.
- `rules.test.js` and `share-codes.test.js` provide dependency-free checks and run as part of `npm run check`.
- `share-codes.js` validates and masks Steam values, fingerprints secrets with a keyed HMAC for deduplication, and parses Steam retry delays.

The UI lives in the Counter-Strike 2 game detail inside `index.html` and uses the existing Omerta login and browser session. Steam and Chaster are linked through the existing Connected Accounts ticket flow instead of creating a Chaster-Strike-specific login path. Chaster linking requires a fresh 18+ proof before any Chaster-Strike API route is available.

Lock actions follow Chaster's resolved `permissions.grants` contract. Only adding time keeps the legacy wearer/keyholder fallback. Removing time and freezing require explicit grants. This planner never emits unfreeze.

## Frost instead of permafrost

The severe-loss rule (lost match-point 1v3+ clutch, or below 0.60 K/D past the mode's death cliff) used to emit an open-ended Chaster freeze that only a keyholder could lift. By default it is now a timed frost: the contract's `frostSeconds` (merciful 2h, balanced 4h, strict 8h) is added as time, on top of the performance cap, which on a timer lock is the same as freezing for that long. `freezeMode: "indefinite"` brings back the real freeze as an explicit opt-in. Moving from indefinite back to timed counts as loosening.

## Contract durations

Every rule value is adjustable and accepts seconds or units: `90`, `"90s"`, `"5m"`, `"1.5h"`, `"1h30m"`, `"2d"`. Values are stored as seconds. Taxes (`deathTax`, `firstDeathTax`, `lossTax`, `lowKdTax`, `penaltyCap`, `frostSeconds`) only tighten by growing; credits and rewards (`killCredit`, `headshotCredit`, `multiKillCredit`, `clutchCredit`, `winReward`, `greatKdReward`, `mvpReward`, `assistFraction`, `dailyReliefCapSeconds`) only tighten by shrinking. Bounds live in `DURATION_FIELDS`; defaults come from the preset, so saved contracts without the newer keys keep their old behavior.

The authenticated API routes live in `server.js`:

- `GET /api/chasterstrike/dashboard`
- `PUT /api/chasterstrike/contract`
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

## Round Tape and Contracts

Apply the additive Strike block in `support/start-up.sql` before deploying this change. The new contract table is backend-only with RLS enabled and no browser policies. No live migration or lock action is part of the test suite.

Kills, fractional assists, and modest headshot credits offset deaths. Round lines add first-death taxes, multi-kill credits, and clutch-win credits. Freeze requires preset/contract opt-in plus either the severe-loss cliff or a lost 1v3+ decisive round. A recorded match-end event identifies a decisive round; missing roster snapshots never infer a clutch. The native parser remains in its worker. Tick output must use row arrays (`orderBySteamid: false`), not grouped objects.

The demo header carries no game mode. The worker reads the replicated `game_type`/`game_mode` (and `sv_skirmish_id`) convars from `server_cvar` events, the per-team roster size, and the gamerules `is_valve_dedicated_server` flag, then `classifyGameMode` in `rules.js` names the mode. Competitive (Premier reports the same pair), Wingman and verified RUSH are high-confidence. Unknown, casual, deathmatch, unrecognized pairs, and anything from a non-Valve server are low-confidence. By default they cannot earn relief. None of these signals proves demo authenticity.

## RUSH

Valve only records downloadable demos for Premier, Competitive and Wingman (and possibly RUSH). Casual, deathmatch and Arms Race have only self-recorded POV demos, so they are not profiled. Wingman (first to 9) uses three-quarter match lines and a 10-death cliff.

RUSH is CS2's 3v3 tug-of-war mode: at most 15 short rounds, four straight wins ends the match, so the existing round-count result still names the winner. `MODE_PROFILES.rush` halves the flat per-match lines (loss, low K/D, win, great K/D) and the cap, and lowers the severe-loss cliff from 16 deaths to 8. Per-kill, per-death and per-round lines are unchanged.

Valve has not published RUSH's convar values. Until a real RUSH demo fills in `RUSH_SIGNATURES`, an official 3v3 demo is labeled `rush` but unverified, so it stays low-confidence: no relief under `officialOnly`, and Apply needs the low-confidence acknowledgement. Each analysis stores `modeSignals` so the signature can be read straight off the first saved RUSH judgement. Low-confidence Apply requires explicit acknowledgement; do not use uploaded demos as trusted competitive attestation.

The dashboard inbox shows saved pending judgements and their original MATCH/ROUND tape. Opening a judgement only previews it. Sync only discovers tokens; Analyze remains explicit. Legacy rows retain their original stored actions instead of being re-scored behind the user's back.

Saved JSON contracts default to balanced. Keyholder snapshots prevent loosening any reward/tax/limit; selecting a preset cannot bypass that check. A pending judgement that predates a tighter protected contract cannot apply. Daily relief is reserved atomically per account at Apply (midnight UTC reset), before contacting Chaster. Failed, partial, or uncertain attempts keep their reservation. Concurrent requests cannot spend the same daily allowance. Processing results are also non-retryable; remote calls never run inside a database transaction.
