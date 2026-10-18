# Garry's Lock

18+ server addon. It reports Garry's Mod events for players who opted into a Locked Launch session, and the keyholder's rules can add Chaster lock time from those events. Removing time waits for keyholder approval unless an admin has verified that game server. Ending tracking does not unlock the lock. The addon never receives Chaster credentials.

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
+garrys_lock_api "https://your-api.example" +garrys_lock_session "SESSION_ID" +garrys_lock_token "BRIDGE_TOKEN" +garrys_lock_server_id "stable-server-key"
```

`garrys_lock_server_id` is optional. It must be 8–64 letters, numbers, underscores, or dashes. An admin can mark that key verified. The game server cannot mark itself verified.

The bridge token is shown once. Treat it like a temporary server password.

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
- `remove_time` stays `pending_approval` unless the server key is admin-verified and the rule does not require approval. If the lock has a Chaster keyholder and no Omerta account is linked to that keyholder's Chaster id, relief from an unverified server is stored as `skipped` and is never sent to Chaster.
- Omitted `cap_per_hour` means 30. An explicit `0` is unlimited. The cap counts the rule across the whole session for the rolling hour.
- `cooldown_s` is per rule and per player (session-level events share one cooldown).
- Conditions compare payload fields. The game server receives rule summaries only: event, action, and minutes. It does not receive conditions.
- On a keyholder-held lock, the wearer cannot approve time removal or edit rules, even when `canRemoveTime` is true. Approval and rule edits require an Omerta account whose linked Chaster identity (`auth_identities.provider = 'chaster'` and `provider_user_id` equal to `keyholderProfile.id`) is that keyholder, or a staff admin (`players.is_admin`). A self-lock has no separate keyholder id (or the keyholder id is the wearer id); the session owner may approve and edit rules. Admins also verify servers.

`!status` in the shared Chaster-Strike command core says `Garry's Lock: active session, N rules.` It does not include minutes or links. Private mode says `Garry's Lock: active session.`

## Server behavior

Events are posted in batches with a client id. The server stores that id in `chasterstrike.garrys_lock_events` and will not apply the same id twice. Transport failures retry. `409` means the session is inactive and the addon clears its queue.

Penalties use the same Chaster path as Chaster-Strike: the active extension session when one exists, otherwise the session owner's OAuth `update-time` call. A keyholder approval uses the extension session when present, and otherwise the approving account's Chaster token. Chaster is called only after a conditional update claims the row from `pending_approval` to `processing`. A second approve, a retry, or a row that is already applied, rejected, or failed gets 409 and is not sent. A call that times out is marked `failed` and is not retried. Rows left in `processing` for more than 10 minutes are marked failed and are not sent again.

The public `locked_launch_events` table still receives a best-effort audit row. If that insert starts failing under row level security, the rules write still commits.

## Database

Apply `supabase/migrations/20261018052000_garrys_lock_rules.sql` with Supabase. The API does not run it at boot and it is not copied into `support/start-up.sql`.

Tables are in the `chasterstrike` schema: `garrys_lock_participants`, `garrys_lock_rules`, `garrys_lock_events`, `garrys_lock_consequences`, and `garrys_lock_servers`. Row level security is enabled. Policies for `omerta_app` are created only when that role already exists, because `CREATE ROLE` cannot run inside a Supabase migration transaction. If the role is added later, run the policy block at the bottom of the migration again. Do not force row level security; the current database owner must keep bypassing it until the app role switch.

Until the migration is applied, the bridge still returns the timer and an empty opt-in list, so the addon reports nobody. Event ingest returns 503.

## Environment

| Variable | Default | Effect |
| --- | --- | --- |
| `GARRYS_LOCK_MAX_MINUTES` | 60 | Maximum minutes on one rule |
| `GARRYS_LOCK_HOUR_CAP_MINUTES` | 180 | Added minutes per session per rolling hour |
| `GARRYS_LOCK_HOUR_RELIEF_CAP_MINUTES` | 60 | Removed minutes per session per rolling hour |
| `GARRYS_LOCK_EVENT_BATCH` | 25 | Events accepted per request, clamped to 1–40 |

The game server cannot raise these limits.
