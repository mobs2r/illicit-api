# Peen Fortress

Team Fortress 2 consequences for an active Locked Launch session. The wearer must be 18+, and the session is keyed on the linked SteamID64. Atlantis Chat does not load this feature.

Valve has no TF2 match-history API, so there is no share-code path like CS2. Evidence comes from four places:

1. [logs.tf](https://logs.tf) for competitive, mix, serveme, and TF2Center logs. `info.date` is the match clock and must fall inside the session (two minutes of slack).
2. [demos.tf](https://demos.tf) SourceTV demos. The listing timestamp is an upload time, not a match start. A demo is considered only when the upload time minus the listed duration can overlap the session. Parsed demos are held for keyholder approval until `demoAutoApply` is turned on.
3. A self-uploaded `.dem`. Removing time from a self-upload always waits for the keyholder. Penalties on a self-upload stay held until `uploadPenaltiesAutoApply` is turned on.
4. An optional SourceMod plugin on an Illicit-run server, posting only opted-in session SteamIDs to the existing Locked Launch bridge.

Casual auto-record uses `illicit-auto-record.cfg` (`ds_enable 2` and `ds_autodelete 0`). A signed local companion that watches `tf/demos/illicit` is not built yet.

## Demo parser

`services/tf2-demo-parser` is a standalone worker, the same shape as `services/cs2-demo-resolver`. It wraps the Rust crate [tf-demo-parser](https://codeberg.org/demostf/parser) at commit `b01bd5262cfdb0bad6a8bd24715aa86b9c57f3c3`.

The binary `peen-fortress-parse` reads a demo three times: match state, the library scoreboard analyser, and a spawn timeline. One JSON document contains per-player scoreboard totals, per-class spawn counts and seconds, per-weapon kills and deaths, and a death timeline. When a SteamID is passed, the timeline is only that player’s rows (`victim`, `killer`, or `assist`) and other players’ SteamIDs are left out. Class seconds are spawn-tick deltas times `interval_per_tick`, capped by the demo header. Shots, hits, airshots, and uber drops are not in the demo file this way; logs.tf still supplies those.

The Node server in front of the binary allows only `https://freezer.demos.tf` and `https://static.demos.tf` URLs that end in `.dem`, checks the DNS answer is public, and caps the download. `POST /parse/upload` streams the demo to a temp file instead of holding it in memory. That read and the parser subprocess both stop when `TF2_DEMO_PARSER_TIMEOUT_MS` elapses. `POST /parse` and `POST /parse/upload` require `Authorization: Bearer <TF2_PARSER_SHARED_TOKEN>`. `GET /health` does not. One parse runs at a time.

### Railway

Create a second Railway service in the same project as Omerta. Do not add a volume. The parser stores nothing.

- Builder: Dockerfile
- Root directory / Docker context: the repository root
- Dockerfile path: `services/tf2-demo-parser/Dockerfile`
- The image builds `peen-fortress-parse` with `rust:1.91-bookworm` (`CARGO_NET_GIT_FETCH_WITH_CLI=true`, so the build needs outbound git/https to Codeberg), then copies that binary into `node:22-bookworm-slim` next to `server.js`. The process listens on Railway’s `PORT`.
- Set `TF2_PARSER_SHARED_TOKEN` on the parser service. Set the same value on Omerta as `TF2_DEMO_PARSER_TOKEN`.
- Set Omerta `TF2_DEMO_PARSER_URL` to the parser origin only, for example `https://tf2-demo-parser.up.railway.app`, with no path. Omerta calls `${origin}/parse` and `${origin}/parse/upload`.
- Do not put Steam passwords, Steam cookies, or Chaster tokens on this service. It only needs the shared bearer token. Demo bytes and the allowlisted URL are the request body.

Discovery, rules, and Chaster updates stay in the Omerta process. The parser is stateless.

## Rules

Defaults live in `rules.js`. Positive seconds add time. Negative seconds remove time. A match is capped at 7200 seconds added and 3600 seconds removed.

| Rule | Default |
| --- | --- |
| Death | +90s |
| Kill | −30s |
| Assist | −10s |
| Domination | −60s |
| Revenge | −90s |
| Scout cap | −75s |
| Soldier and Demoman airshot | −45s, and damage/min below 300 adds 180s |
| Pyro damage/min below 250 | +180s |
| Heavy damage/min below 350 | +180s |
| Engineer building lost | +90s |
| Engineer building destroyed | −30s |
| Medic uber drop | +240s |
| Medic uber used | −45s |
| Medic heals/min below 400 | +180s |
| Sniper headshot | −40s |
| Spy backstab | −50s |
| Died to a backstab | +150s (the generic backstab weapon row is not added again) |
| Death to a headshot weapon | +60s |
| Locked class | +600s |
| Class time over `maxSeconds` | +120s per started minute |
| Chat phrase, substring, wearer text only | +300s, at most 5 hits |

`penaltiesAutoApply` defaults on for logs.tf and the live bridge. `communityRewardsAutoApply` defaults on. Relief auto-applies only for a self-lock, and only when a real admin has verified that source. A keyholder lock always waits for the keyholder or an admin, including a verified source. Marking logs.tf, demos.tf, or the bridge verified, and editing rules, both use `isReliefAdmin`: the owner role or `players.is_admin` on a row with `deleted_at` null. `accessRoleIsAdmin` is not used, because it counts `is_staff` and `has_role` admin. The effective rules are copied onto the session at start, and the live Chaster lock's keyholder id is stored with that copy. A later session on the same lock keeps that snapshot. A new lock with no snapshot of its own copies the newest snapshot for the same keyholder, on any lock for that account. Account rules seed a lock only when that keyholder has no snapshot yet. Clearing the configured lock does not let the wearer loosen account rules while any keyholder snapshot exists, and a failed lookup rejects the save. A self-lock config can only tighten account rules while any keyholder snapshot exists. A self-lock snapshot is not reused once the live lock has a keyholder, and an unverifiable lock does not start a session from account rules. Scoring uses the copy. Saving account rules checks `locked_launch_configs` for that lock, including when no session is active, and an unverifiable lock rejects that save. A session-rules write matches the previous snapshot and returns 409 when it has changed. On a keyholder lock the wearer cannot change it, including an admin wearer. The keyholder, with exactly one linked Chaster id, may loosen or tighten it. Another `isReliefAdmin` may only tighten it, and that comparison is the seconds each event adds or removes. A self-lock still lets the wearer change the rules. An unverifiable lock rejects the edit. `!status` shows the session id and the snapshot. A keyholder can find that session id from the locks they hold. A trusted partner cannot verify a source. A self-upload never auto-applies relief. `demoAutoApply` defaults off. `uploadPenaltiesAutoApply` defaults off. `uploadReliefRequiresApproval` is always on and cannot be turned off. A session with no Chaster lock stores the judgement as skipped and does not call Chaster.

Damage and heals per minute apply only after 60 seconds on that class. Airshots use the soldier or demoman rate for whichever of those classes has more time. Authority is `support/chasterstrike/keyholder.js`. It loads `GET /locks/:id` with the wearer's token, once per session on a discovery pass and cached for about 30 seconds. A result is not cached when an approver is set, so approval always loads the lock again. A staff result is not cached either. A wearer on a stored keyholder lock is rejected before that fetch, and so is anyone who is not the wearer, the stored keyholder, or a relief admin. A self-lock is only a raw `keyholder` of `null`. The wearer and the keyholder each need exactly one linked Chaster id, and the keyholder's id has to equal `keyholder._id`. A wearer cannot approve a keyholder lock, including an admin wearer. An apply uses the token for `tokenAccountId`. Only the wearer, the stored keyholder, or an admin may act on pending relief. Anyone else gets a not-found response. A lock fetch failure returns 503 and leaves the row pending. Staff approval stays recorded unless the Chaster client has a staff path. Approval claims the row as `applying` only for the verified `chaster_lock_id`, then checks the helper again. `applying` rows older than about five minutes become `apply_unknown`. That sweep runs at most once a minute. `apply_unknown` and `apply_failed` are not claimed again.

## Bot commands

`!tf2`, `!tf2 last`, and `!tf2 stats` go through the shared Steam, X, Discord, and Omerta grammar. Discord slash is `/tf2` with an optional `view` of `last` or `stats`. `!status` adds a TF2 line when a TF2 session is active, including when no CS2 extension session exists. Replies do not include chat text, other players’ names, or other SteamIDs. The existing `CHASTERSTRIKE_CMD_*` limits cover these commands. There is no separate TF2 command env block.

## Environment

Omerta:

```
TF2_DISCOVERY_ENABLED=true
TF2_DISCOVERY_INTERVAL_SECONDS=120
TF2_DISCOVERY_CACHE_MS=120000
TF2_DISCOVERY_MIN_INTERVAL_MS=1500
TF2_DISCOVERY_BATCH=4
TF2_DEMO_PARSER_URL=
TF2_DEMO_PARSER_TOKEN=
TF2_MAX_DEMO_BYTES=83886080
```

Parser service (`services/tf2-demo-parser/.env.example`):

```
PORT=3000
TF2_PARSER_SHARED_TOKEN=
TF2_DEMO_PARSER_BIN=/usr/local/bin/peen-fortress-parse
MAX_TF2_DEMO_BYTES=83886080
TF2_DEMO_PARSER_TIMEOUT_MS=180000
```

## Database

The SQL lives only in `supabase/migrations/20261018050000_peen_fortress.sql` and is applied by the migrate step, not at server boot. Automatic actions claim a `pending` row, and keyholder approval claims an `awaiting_approval` row, by setting `action_status` to `applying` before Chaster is called. A second claim updates no row and does not change the lock. A Chaster rejection writes `failed` or `partial` only while the row is still `applying`. Tables are `chasterstrike.peen_fortress_rules`, `chasterstrike.peen_fortress_matches`, `chasterstrike.peen_fortress_cursors`, and `chasterstrike.peen_fortress_bridge_events`. Each has row level security enabled. `PUBLIC`, `anon`, and `authenticated` are revoked and have no policy. `omerta_app` gets schema usage, table DML, and an `omerta_app_all` policy because that role has no `BYPASSRLS`. If the role does not exist yet, the migration creates it `NOLOGIN`. The login switch should alter that role instead of creating it again. Bridge rows that are ignored store no payload.

## SourceMod

Copy `sourcemod/scripting/illicit_peen_fortress.sp` into the server’s scripting folder and compile it. Copy `sourcemod/configs/illicit_peen_fortress.example.cfg` to `addons/sourcemod/configs/illicit_peen_fortress.cfg` and fill the session id plus bridge token for each opted-in SteamID64. The plugin fails closed when SteamWorks is missing, and it does not hook events when the session map is empty. Each HTTP body contains only the opted-in subject’s SteamID. Events: death (customkill 1 headshot, 2 backstab), uber deployed, point captured, building destroyed or lost, domination, revenge, and that player’s own chat.

## Not built

- Signed local companion and Windows or Steam Deck package
- A Valve casual match API (it does not exist)
- In-game HUD changes (`supportsHud` was already set on the TF2 game entry)
- Uber-drop detection in the live plugin (logs.tf only)
- Shots, hits, and airshots from the demo parser
- Keyholder approval without Chaster keyholder OAuth on the Omerta account
