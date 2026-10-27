# Chaster-Strike Zeus shock

18+ only. This is a small Node program the wearer runs on their own PC. When Counter-Strike 2 reports that **this player** was killed with a Zeus x27 (`weapon_taser` / `taser`), it can fire that wearer's PiShock.

It does not connect to Omerta, Chaster, or Atlantis Chat. It does not use the database. Credentials stay in a local file that is not committed.

PiShock's own API warning applies: the device is not meant for use on humans and can cause serious injury, including cardiac events. Do not use it if you have a heart condition, and do not place it near the heart.

## What it detects

Two Valve-supported feeds, and nothing that touches the game process:

1. **Game State Integration.** CS2 POSTs JSON to `http://127.0.0.1:3199` because of `gamestate_integration_chasterstrike.cfg`. That is the supported integration used by overlays. The listener binds to localhost only.
2. **The client console log.** Launch option `-condebug` mirrors the console into `game/csgo/console.log`. The program tails that file from the end. It does not read game memory, inject, hook, or watch network traffic.

GSI is what tells us the local player died. The console line is what tells us the weapon. A shock needs both when GSI is connected.

### GSI does not know the weapon

Checked against Valve's [CS:GO Game State Integration](https://developer.valvesoftware.com/wiki/Counter-Strike:_Global_Offensive_Game_State_Integration) component list (CS2 uses that integration) and against current CS2 payload models (`player.state`, `player.match_stats`, `player.weapons`):

| Present for the local player | Not present |
| --- | --- |
| Health, armor, flash, smoke, burn, money | Killer name or SteamID |
| Match kills, assists, deaths, MVPs, score | Killer weapon or a `player_death` event |
| The local player's own guns | Why health reached 0 |

`allplayers`, which would include someone else's active weapon, is filled while spectating or observing a match. It is empty in normal play. This program does not request `allplayers` and does not treat "an enemy is holding a Zeus" or "I am holding a Zeus" as a kill. Libraries that publish a `KillFeed` event are guessing by pairing a death with someone else's active gun, and that guess only works for a spectator.

A local death here is one of:

- health moving from above 0 to 0 while the payload is still the local player (`provider.steamid` matches `player.steamid`)
- that player's `match_stats.deaths` increasing on the same transition
- the observed player changing away from you while you were alive, which is how CS2 starts spectating a teammate and sometimes skips the 0 HP packet

The first packet after launch is only a baseline. Being already dead when the program starts is not a new death. A second packet that only repeats the same corpse is not a second death.

### Console line is the weapon

The parser accepts the engine kill grammar and nothing looser:

```text
"Attacker<id><steamid><team>" killed "Victim<id><steamid><team>" with "taser"
"Attacker<id><steamid><team>" attacked "Victim<id><steamid><team>" with "taser" (health "0")
```

`taser` and `weapon_taser` count. So do the aliases `zeus` and `zeus x27`, in case a line uses the display name. A kill is fatal. An attack counts only when the health field is `0`, so a Zeus chip at range does not fire. Chat, purchases, assists, knife and rifle kills, and a Zeus kill of somebody else do not fire. A line where attacker and victim are the same account is treated as a suicide and skipped.

Those lines are what `log on` and `sv_logecho 1` write on a listen or community server. `mp_logdetail 1` (or `3`) adds the attack lines. `-condebug` records them only if the client actually printed them. `con_logfile` itself is marked development-only in current CS2 convar dumps, so the launch option is the one to use.

### How reliable this is

- **Listen server or community server that echoes logs** (`log on`, `sv_logecho 1`): this is the reliable case. The Zeus line names the victim and the weapon, and GSI has to see your death within the correlation window (default 5 seconds). Other weapons do not fire. One death fires once. A second Zeus death inside the cooldown (default 10 seconds, never below 1) is logged and skipped.
- **Official matchmaking and Premier: this will not shock.** Valve servers do not send the client that kill log. CS2 also does not print a kill-weapon or "damage taken" line to the client console; the old CS:GO `sv_damage_print_enable` report is not part of the matchmaking client, and the round-end damage panel is a HUD, not a file. GSI still reports the death. The program logs `local death, killer weapon unknown` and does not guess.
- This was checked against Valve's GSI component list, CS2 payload models, CS2 convar dumps (`sv_damage_print_enable` is a replicated server setting; players report it no longer prints on official servers), and the public server-log grammar. It was **not** run against a live CS2 client here — the game is not installed in this environment. If a future build starts printing the kill grammar into `console.log` during matchmaking, the same parser will pick it up.

After the first CS2 GSI payload, a Zeus line by itself is not enough: it has to match a local death in the window. Before any GSI payload, a Zeus line for the configured player fires on its own, which is the path when you point the tail at a listen-server log and you have not installed the cfg. Installing the cfg is the better setup, because a menu heartbeat is enough to require the death check.

The tail starts at the end of the file. Old lines are not replayed when the program starts or when the file is rotated.

## Safety

| Setting | Default | Hard limit |
| --- | --- | --- |
| `dryRun` | `true` | Zeus triggers are logged and not sent until you set `false` |
| `mode` | `shock` | `shock` (Op 0), `vibrate` (Op 1), or `beep` (Op 2). Anything else refuses to start |
| `intensity` | 10 | 1–100, and also `maxIntensity` (default 25) |
| `duration` | 1 second | 1–15, and also `maxDuration` (default 2) |
| `cooldownSeconds` | 10 | at least 1, at most 3600 |
| one trigger per death | always | a failed HTTP call is not retried, so a timeout cannot shock twice |

`node cli.js --test-beep` sends a real beep (Op 2, no intensity) even while dry-run is on, so you can check the device before any shock. It still needs credentials. Dry-run Zeus triggers do not call PiShock.

Missing credentials fail closed: nothing is sent. The listener never binds a public interface. Set a long `gsiToken` and the same token in the cfg; empty token means "localhost only" with a warning.

PiShock is `POST https://do.pishock.com/api/apioperate` with `Username`, `Apikey`, `Code`, `Name` = `Chaster-Strike`, `Op`, `Duration`, and `Intensity` for shock and vibrate. Values are sent as strings, matching PiShock's published example. The share code's own max intensity on the PiShock site is a second cap — set that too.

Logs go to the terminal and to `logs/triggers.log`. The username, API key, share code, and GSI token are redacted. Do not commit `config.json` or `.env`.

## Setup

Requires Node.js 18 or newer. No `npm install`.

1. Copy `config.example.json` to `config.json` in this folder, or copy `.env.example` to `.env`. Fill in the PiShock username, API key, and device share code. Leave `dryRun` true.
2. Copy `gamestate_integration_chasterstrike.cfg` to the CS2 cfg folder:

   `Counter-Strike Global Offensive/game/csgo/cfg/`

   Replace `replace-with-a-long-random-token` and put that same value in `gsiToken`. If you change the port, change it in the cfg `uri` and in `gsiPort` together.
3. In Steam, set CS2 launch options to include `-condebug`. Set `consoleLogPath` to the console log. Typical locations:

   - Linux: `~/.steam/steam/steamapps/common/Counter-Strike Global Offensive/game/csgo/console.log`
   - Windows: `C:/Program Files (x86)/Steam/steamapps/common/Counter-Strike Global Offensive/game/csgo/console.log`

   On a listen server, also run `log on` and `sv_logecho 1` in the server console so kill lines exist. You can point `consoleLogPath` at that server log instead of `console.log`. Set `localSteamId` (SteamID64) or `localPlayerName` if GSI is not installed; with the cfg installed, GSI supplies the SteamID.
4. From this folder:

   ```bash
   node cli.js --check
   node cli.js --test-beep
   node cli.js
   ```

   `--check` prints the effective limits and whether credentials are set. It does not print the secrets. `--test-beep` should beep the device once. Then leave `node cli.js` running while you play.
5. On a private match with logging on, die to a Zeus while dry-run is still true. The log should show a dry-run Zeus trigger for `taser`, and an AK death should not. On official matchmaking, expect `killer weapon unknown` and no trigger. That difference is the limit above, not a failed install.
6. Only after the beep works and a private-match dry-run looks right, set `dryRun` to false. `mode` `shock` is what fires a shock. Raise `intensity` / `duration` only inside the caps.

Stop the program with Ctrl+C.

## Tests

```bash
node --test support/chasterstrike/zeus-shock/*.test.js
```

That is also part of `npm run test:chaster`. Parser fixtures cover a Zeus death, other weapons, chat, a purchase, a non-lethal Zeus hit, a fatal Zeus hit, a suicide line, and a Zeus kill of someone else. GSI fixtures cover a real health drop to 0, a non-fatal drop, a spectator, and an `allplayers` Zeus that must not count. Safety tests cap intensity and duration, enforce one trigger per death and the cooldown, mock the PiShock HTTP call, and check that logs do not contain the API key.
