# Counter-Strike: Source and Counter-Strike 1.6 Locked Launch

CS2 Chaster-Strike can verify a match because Valve share codes, Game Coordinator replays, and `@laihoe/demoparser2` exist. Counter-Strike: Source and Counter-Strike 1.6 have none of those. This bridge accepts events from a plugin on a participating server. It does not parse `.dem` files and it does not auto-apply anything from a player-recorded demo.

`@laihoe/demoparser2` 0.41.3, already used for CS2, does not parse Source CS:S demos or GoldSrc CS 1.6 demos. No maintained parser in this repo turns either format into CS2-equivalent verified stats. Community header readers and GoldSrc frame walkers exist and are not wired in.

## Trust model

A community server must not receive every opted-in SteamID, and it must not be able to penalize a player who did not opt into that server.

1. An adult account registers a server and receives a server id plus a one-time bridge token. The token stays on the game server (`X-Locked-Launch-Token` and `Authorization: Bearer`). Query tokens are rejected.
2. A player starts a Locked Launch session for `css` or `cs16` and opts into one server id. The roster for that server token lists aliases only for players opted into that server, capped at 32 players.
3. Events are stored only when the SteamID is in that roster. A personal session bridge token reports only that one account and is never treated as a verified server, so time removal does not auto-apply from it. The wearer cannot approve that time removal when the lock has a keyholder.
4. An account can register at most five servers. One post accepts at most 12 events.

Aliases cover SteamID64, `STEAM_0:Y:Z`, `STEAM_1:Y:Z`, and `[U:1:account]`. `STEAM_0` and `STEAM_1` are the same public account. `STEAM_ID_LAN`, `STEAM_ID_PENDING`, `VALVE_ID_LAN`, bots, and `STEAM_2` are rejected.

## Rules

Presets reuse the CS2 Chaster-Strike numbers in `support/chasterstrike/rules.js`. Balanced is death 180, kill 150, headshot 15, match loss 600, MVP -120, cap 10800. Bomb and hostage seconds match `support/chasterstrike/event-tape.js`: plant -60, defuse -90, rescue -90. A round loss is `round(preset.loss / 16)` so about sixteen lost rounds equal one CS2 match loss (balanced 38, merciful 19, strict 75). A bomb explosion is recorded as 0 seconds because the following round loss is the penalty. A teamkill gives the attacker no kill credit. A round win is not a reward. A draw is not a loss.

The rules that score a session are snapshotted onto that session when it starts and, if no snapshot exists yet, when the wearer opts in. A later session on the same account, game, and Chaster lock carries that snapshot forward. The new row's `classic_keyholder_id` comes from the fetched Chaster lock, so the keyholder can see the session immediately. If that lock and game have no snapshot yet, the session is seeded from the newest snapshot with the same keyholder, on any lock or game for that account. Account rules are used only when no snapshot with that keyholder exists. Ingest uses the snapshot. Saving account rules checks the lock in `locked_launch_configs`, including between sessions and after the lock id is cleared, so ending the session or pointing the config at no lock does not let the wearer replace that snapshot. A lookup that cannot prove the lock is clear returns 503. An unverifiable lock is refused and a Chaster outage returns 503. A later edit of the account rules does not loosen the active session. Stricter means each scored event (death, headshot death, kill, headshot kill, plant, defuse, rescue, round loss, MVP) is at least as harsh: a penalty stays the same or grows, and relief never becomes larger. A session edit matches the snapshot it loaded and returns 409 when that snapshot has changed. `GET /api/locked-launch/classic/status` returns the frozen snapshot and, for the linked keyholder, active sessions on locks they hold (`sessionId`, lock id, status, and rules). Penalties (seconds above 0) auto-apply only when the snapshotted auto-penalty toggle is on, `CLASSIC_CS_AUTO_PENALTIES` allows it, and the session has a Chaster lock. The wearer can still approve a penalty that was left pending. On a keyholder lock the wearer cannot change rules, including when that wearer is an admin. If that lock cannot be verified the change is refused, and a transient Chaster failure returns 503. The keyholder, identified by exactly one linked Chaster id equal to `keyholder._id`, may edit that session by `sessionId` and may only make the snapshot stricter, unless they send `approveLoosening: true`. An `isReliefAdmin` who is not the wearer may only tighten that snapshot. A self-lock wearer can still change rules. Relief (seconds below 0) on a keyholder lock always waits for that keyholder or an admin, including events from a staff-verified server. A staff-verified server auto-applies relief only for a self-lock (raw `keyholder` is `null`), and never for a session whose account registered the server or verified it. Authority is `support/chasterstrike/keyholder.js`. The wearer's Chaster token loads `GET /locks/:id`, cached for about 30 seconds per session and approver. A staff result is not cached. The wearer can approve a self-lock. On a keyholder lock the wearer cannot approve, including when that wearer is an admin. The approver must have exactly one Chaster identity whose id equals `keyholder._id`, or the injected `isAdmin(accountId)` must be true. Wire `isAdmin` to `isReliefAdmin(accountId, db)` from `support/chasterstrike/is-relief-admin.js`. That is the owner role, or `players.is_admin` with `deleted_at IS NULL`. `core.has_role` staff is not enough, because that flag treats `core.accounts.is_staff` as admin. When `isAdmin` is omitted, the fallback reads `players.is_admin` with `deleted_at IS NULL`. Staff approval uses the wearer's token and is recorded without a Chaster call when that token is unavailable. A keyholder approval uses that keyholder's own token. A Chaster timeout, and an `applying` row older than about five minutes, is stored as `apply_unknown` and is not retried. If the lock cannot be verified, the wearer, the stored keyholder, or an admin records the relief and it is never applied. A lock fetch failure leaves it `pending_approval`. Anyone else who only knows the judgement id gets a not-found response.

MVP is not a stock CS:S or CS 1.6 event. The SourceMod plugin hooks `round_mvp` and does nothing when the event is absent. The AMXX plugin exposes `illicit_locked_launch_mvp` for another plugin to call.

## Server setup

Apply `supabase/migrations/20261018051000_chasterstrike_classic_counterstrike.sql` before the first request. The API does not create these tables at boot. They live in the `chasterstrike` schema with row level security forced and an `omerta_app` policy.

CS:S, with SourceMod and SteamWorks:

```
illicit_locked_launch_url "https://your-api-origin"
illicit_locked_launch_token "the-one-time-server-token"
```

Compile `support/integrations/counter_strike/sourcemod/scripting/illicit_locked_launch.sp`. It sits beside the economy plugin and does not change coin rewards.

CS 1.6: see `support/cs16/README.md`.

## Environment

`CLASSIC_CS_AUTO_PENALTIES` — unset or `1` allows the keyholder auto-penalty toggle to add time, and only when the event comes from a staff-verified server. An unverified server logs the event or leaves the penalty for approval. `0`, `false`, `no`, or `off` forces every penalty to wait for approval. `CLASSIC_CS_HOUR_CAP_MINUTES` defaults to 60 minutes of automatic add per account per rolling hour. `CLASSIC_CS_SESSION_CAP_MINUTES` defaults to 180 minutes per session. A penalty that would pass either cap waits for approval. There is no shared API secret for this bridge.

## HTTP

`GET /api/locked-launch/bridge/classic/roster` returns `{ gameId, verified, ids }`. `POST /api/locked-launch/bridge/classic/events` accepts `{ events: [{ eventId, type, steamId, payload }] }`. Both require the bridge token header. User routes under `/api/locked-launch/classic/` require a signed-in 18+ session. `POST /api/locked-launch/classic/servers/:id/verify` requires `isReliefAdmin`: the owner role, or `players.is_admin` with `deleted_at IS NULL`. A trusted partner or a core staff account who is not that admin cannot verify a server.

`!status` in the shared Chaster-Strike bot can add `Counter-Strike: Source: active Locked Launch session.` or the 1.6 line. It does not include lock time, tokens, or lock ids.
