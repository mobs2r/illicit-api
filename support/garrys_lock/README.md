# Garry's Lock

18+ server addon. It reports Garry's Mod events for players who opted into a Locked Launch session, and the keyholder's rules can add Chaster lock time from those events. On a keyholder-held lock, removing time always waits for that keyholder or an admin. A self-lock can remove time immediately only when the event is signed by a verified server that somebody else owns. Ending tracking does not unlock the lock. The addon never receives Chaster credentials.

## Install

Copy this folder to `garrysmod/addons/garrys_lock`, or pack it for the Workshop:

```text
gmad create -folder garrys_lock -out garrys_lock.gma
```

`addon.json` ignores `*.md`, `*.js`, `*.sql`, and `.luacheckrc`, so the Workshop item is the Lua addon. Do not put API tokens in Lua. The bridge token is a per-session server secret.

1. Start a Garry's Mod Locked Launch session in the web app.
2. Add the SteamIDs that should be reported. The session owner's SteamID is added automatically.
3. Save rules, then launch the server with:

```text
+garrys_lock_api "https://your-api.example" +garrys_lock_session "SESSION_ID" +garrys_lock_token "BRIDGE_TOKEN" +garrys_lock_server_secret "SERVER_SECRET"
```

Register the game server with `POST /api/locked-launch/servers`. The response includes `serverId` and `secret` once. Only the SHA-256 hash is stored. Put that secret in `garrys_lock_server_secret`. Event posts without it are rejected. An admin verifies `serverId`. The verifier cannot own that server or wear an active Garry's Mod session. A verified server auto-applies time removal only on a self-lock, and never when the wearer registered the server or is the account that verified it. The game server cannot mark itself verified.

The bridge token and the server secret are shown once. Treat both like passwords.

## Events

Owners wire a custom gamemode with one line. The hook must not return a value.

```lua
GarrysLock.Emit("custom.my_event", ply, { score = 1 })
-- or, from another addon:
hook.Run("GarrysLock.Emit", "custom.my_event", ply, { score = 1 })
```

`custom.*` is player-scoped when it includes a SteamID and session-scoped when it does not. Player-scoped events are sent only for opted-in SteamIDs. The server checks that list again.

Unified names: `player.joined`, `player.left`, `player.spawned`, `player.died`, `player.killed`, `player.hurt`, `round.prepared`, `round.started`, `round.ended`, `role.assigned`, `team.changed`, `server.started`, `darkrp.*`, `ttt.*`, `custom.*`.

The HUD shows the timer, a short rule summary, and the latest consequence (`+5m applied`, `-2m awaiting approval`). It does not show other players' names, SteamIDs, or the rule conditions.

## Gamemodes

| Family | How it is detected | Hooks verified from upstream |
| --- | --- | --- |
| Base | Always | `PlayerInitialSpawn`, `PlayerSpawn`, `DoPlayerDeath`, `PlayerDeath`, `PlayerSilentDeath`, `PlayerHurt`, `PlayerDisconnected`, `OnPlayerChangedTeam`, `ScalePlayerDamage` for headshots |
| Sandbox | Folder is `sandbox` and DarkRP/TTT2 are absent | Prop, entity, NPC, weapon, and vehicle spawn hooks as `custom.sandbox_*` |
| DarkRP, including StarWarsRP and MilitaryRP | `DarkRP` global is present. `gamemode` is `darkrp`; `variant` is the folder name | `playerArrested`, `playerUnArrested`, `playerWanted`, `playerUnWanted`, `OnPlayerChangedTeam`, `playerWalletChanged`, `onPlayerDemoted`, `onHitCompleted`, `onHitFailed`, `lockdownStarted`, `lockdownEnded`, `playerStarved` |
| TTT and TTT2 | `TTT2` global, or folder `terrortown` / `ttt` / `ttt2` | `TTTPrepareRound`, `TTTBeginRound`, `TTTEndRound`, `TTTKarmaGivePenalty`, `TTTBodyFound`, `TTTOrderedEquipment`. Roles use `ply:GetRole()`, and TTT2 subrole names when present |
| Deathrun | `DR` global or folder `deathrun` | `DeathrunBeginPrep`, `DeathrunBeginActive`, `DeathrunRoundWin`, `DeathrunPlayerDeath`, `DeathrunPlayerFinishMap` |
| Zombie Survival | Folder `zombiesurvival`, or `GAMEMODE.ZombieClasses` | `SetWaveActive`, `OnWaveStateChanged`, `EndRound` |

Murder, Prop Hunt, and Jailbreak are not verified. Those servers get the base player and team events when the gamemode calls the standard hooks. Team changes are also included on `player.spawned`. Do not hook Deathrun or TTT functions whose return value changes gameplay; this addon never returns from a hook.

## Rules

Rules are a JSON array, at most 40. The panel also accepts one rule per line: `event add|remove minutes [gamemode|*] [cooldown] [cap] [approval]`.

```json
[{
  "id": "death",
  "event": "player.died",
  "gamemode": "darkrp",
  "conditions": { "headshot": true, "weapon": "weapon_crowbar" },
  "action": "add_time",
  "minutes": 5,
  "cooldown_s": 30,
  "cap_per_hour": 30,
  "requires_approval": false
}]
```

- `add_time` applies immediately unless `requires_approval` is true.
- On a keyholder-held lock, `remove_time` stays `pending_approval` until the keyholder or an admin approves it. It never auto-applies, including when the server is verified.
- A self-lock is only a live Chaster lock whose `keyholder` field is `null`. The wearer may approve that relief. A verified server auto-applies time removal only on that self-lock, and only when a different account owns the server, a different account verified it, and the rule does not require approval.
- If `resolveReliefAuthority` returns `ok: false`, relief is stored as `skipped` and is never sent. A keyholder-held lock (`selfLock` false) stays `pending_approval` on server events and never auto-applies.
- Omitted `cap_per_hour` means 30. An explicit `0` is unlimited. The cap counts the rule across the whole session for the rolling hour.
- `cooldown_s` is per rule and per player (session-level events share one cooldown).
- Conditions compare payload fields. The game server receives rule summaries only: event, action, and minutes. It does not receive conditions. The bridge poll includes those summaries only after the Garry's Lock server secret checks out. A missing or unknown secret returns an empty opt-in list.
- The rules that score a session are the `garrys_lock_rules.snapshot`. A later edit cannot loosen an active session by changing the rules column. Session start stores the keyholder id from the live Chaster lock. A later session on the same lock copies that lock's newest snapshot. A new lock with no snapshot copies the newest snapshot stored for that same keyholder, on any lock for the account. Account rules are used only for the first snapshot of that keyholder, or for a verified self-lock. If the live lock cannot be verified and a keyholder snapshot already exists, that snapshot is copied instead. Opt-in fills a snapshot only when it is still null, from that same source.
- Account rules are checked against the configured Chaster lock in `locked_launch_configs`, including when no session is active. Clearing that lock, or leaving it blank, refuses the save while any stored keyholder id exists for the account, and that refusal does not call Chaster. If the keyholder lookup fails, the save returns 503 and does not write. A configured keyholder lock refuses the wearer, an unverifiable lock is refused, and a failed fetch returns 503 without writing. A verified self-lock wearer can still replace account rules, and those rules do not replace a later lock held by a keyholder who already has a snapshot.
- A session rules change is stricter only when every existing penalty keeps the same event and filters, does not gain an approval requirement, keeps at least the same minutes, does not wait longer, and keeps an equal, higher, or unlimited cap. A new relief, a renamed relief, or a relief with more minutes, a wider filter, a higher or unlimited cap, a shorter cooldown, or approval turned off, is a loosening. Renaming counts because the cooldown and hourly cap are stored against the rule id. The update inserts a rules row when the session does not have one yet, and otherwise writes only when the stored snapshot is still the old value. A mismatch returns 409. On a keyholder lock the wearer cannot change those rules, including when the wearer is an admin. That denial happens before the admin check and before Chaster. Someone who is not the wearer, an admin, or the stored keyholder gets 404 before any Chaster call. The keyholder, exactly one linked Chaster id equal to `keyholder._id`, may edit the session and may loosen it only by sending `approveLoosening: true`. An admin who is not the wearer may only tighten it. A self-lock with no stored keyholder id can still be replaced by the wearer. A later session on a lock that now reads as a self-lock keeps the previous keyholder id, including one stored only on a consequence. While that id is stored, every edit stays a keyholder-lock edit even when Chaster reports a self-lock, so the wearer cannot loosen those rules and an admin can only tighten them. The stored keyholder can still loosen them by sending `approveLoosening: true`.
- `GET /api/locked-launch/garrys-lock/status` returns the wearer's active session and, when the caller's single linked Chaster id matches the stored keyholder, that session id and its snapshot. It also lists Garry's Lock sessions where this account was added and has not confirmed yet. `!status` still reports only the rule count.
- `POST /api/locked-launch/bridge/:id/events` sends a `gmod` session to the rules engine, which requires `X-Garrys-Lock-Secret`. Every other game keeps the bridge token and writes the older `locked_launch_events` audit row.
- Adding another SteamID stores that player as pending. Events do not score them until they confirm with `POST /api/locked-launch/session/:id/participants/confirm` while signed in as that SteamID. The session owner is opted in when the session starts.
- An account can register at most 8 Garry's Lock servers, and at most 5 registrations an hour.
- Approval does not trust the lock snapshot saved at session start. It calls `resolveReliefAuthority` in `support/chasterstrike/keyholder.js`. `chasterClient.getLock` loads `GET /locks/:id` with the wearer's token. A classification with no approver is cached for about 30 seconds. Any request that names an approver skips that cache. An admin who wears the lock cannot edit rules on their own keyholder lock; that denial happens before the admin check. The wearer must have exactly one linked Chaster id, and that id must equal the lock user. Only a raw `keyholder: null` is a self-lock. A wearer cannot approve their own keyholder lock, even when they are an admin. A keyholder approver must be the account whose single linked Chaster id equals `lock.keyholder._id`. An admin is `isReliefAdmin` from `support/chasterstrike/is-relief-admin.js`: the owner role, or `players.is_admin` on a row with `deleted_at IS NULL`. Core staff and partner staff are not admins here. `ok: false` or `authorized: false` records the relief and does not apply it. A failed lock fetch returns 503 and leaves a pending row unchanged. An authorized apply uses `tokenAccountId`, and the claim also requires that session's `chaster_lock_id`. The saved `role` and `canRemoveTime` flags are not used.

`!status` in the shared Chaster-Strike command core says `Garry's Lock: active session, N rules.` It does not include minutes or links. Private mode says `Garry's Lock: active session.`

## Server behavior

Events are posted in batches with a client id. The server stores that id in `chasterstrike.garrys_lock_events` and will not apply the same id twice. Transport failures retry. `409` means the session is inactive and the addon clears its queue.

Penalties use the same Chaster path as Chaster-Strike: the active extension session when one exists, otherwise the session owner's OAuth `update-time` call. Relief uses `tokenAccountId` from `resolveReliefAuthority`: the wearer for a self-lock or an admin, and the keyholder's own account when they approve. Chaster is called only after a conditional update claims the row from `pending_approval` to `applying`. A second approve, a retry, or a row that is already applied, rejected, failed, or `apply_unknown` gets 409 and is not sent. A call that times out, is aborted, or loses the connection is marked `apply_unknown` and is not retried. If the row is no longer `applying` when Chaster returns, the result is also `apply_unknown`. Rows left in `applying` for more than 5 minutes are marked `apply_unknown` and are not sent again. That sweep runs at most once a minute. Only the wearer, the keyholder, or an admin can open a consequence; everyone else gets 404 before any Chaster request. The stored `keyholder_chaster_id` is that check. Reject and approval ask Chaster only after the actor matches. Verifying a game server uses `isReliefAdmin`, and that admin cannot verify a server they own or wear a session on. Partner staff cannot verify one.

The public `locked_launch_events` table still receives a best-effort audit row. If that insert starts failing under row level security, the rules write still commits.

## Database

Apply `supabase/migrations/20261018052000_garrys_lock_rules.sql` with Supabase. The API does not run it at boot and it is not copied into `support/start-up.sql`.

Tables are in the `chasterstrike` schema: `garrys_lock_participants`, `garrys_lock_rules` (session `snapshot` and stored keyholder id), `garrys_lock_account_rules`, `garrys_lock_events`, `garrys_lock_consequences`, and `garrys_lock_servers`. The migration creates `omerta_app` as `NOLOGIN NOBYPASSRLS` when that role is missing, forces row level security, and grants `omerta_app` the `garrys_lock_events_id_seq` sequence only. Server rows store `account_id` and `secret_hash`, never the secret.

Until the migration is applied, the bridge still returns the timer and an empty opt-in list, so the addon reports nobody. Event ingest returns 503.

## Environment

| Variable | Default | Effect |
| --- | --- | --- |
| `GARRYS_LOCK_MAX_MINUTES` | 60 | Maximum minutes on one rule |
| `GARRYS_LOCK_HOUR_CAP_MINUTES` | 180 | Added minutes per session per rolling hour |
| `GARRYS_LOCK_HOUR_RELIEF_CAP_MINUTES` | 60 | Removed minutes per session per rolling hour |
| `GARRYS_LOCK_EVENT_BATCH` | 25 | Events accepted per request, clamped to 1–40 |

The game server cannot raise these limits.
