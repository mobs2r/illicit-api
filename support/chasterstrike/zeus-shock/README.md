# Chaster-Strike Zeus shock

18+ only. This is a small Node program the wearer runs on their own PC. When Counter-Strike 2 reports that **this player** was killed with a Zeus x27 (`weapon_taser` / `taser`), it can fire that wearer's PiShock.

PiShock credentials stay in a local file that is not committed. Sign in with Chaster, when you want live lock actions, goes through this Omerta site. The app does not contain a Chaster client secret or API key. It does not talk to Atlantis Chat, and it does not use the database.

PiShock's own API warning applies: the device is not meant for use on humans and can cause serious injury, including cardiac events. Do not use it if you have a heart condition, and do not place it near the heart.

## What it detects

Two Valve-supported feeds, and nothing that touches the game process:

1. **Game State Integration.** CS2 POSTs JSON to `http://127.0.0.1:3199` because of `gamestate_integration_chasterstrike.cfg`. That is the supported integration used by overlays. The listener binds to localhost only.
2. **The client console log.** Launch option `-condebug` mirrors the console into `game/csgo/console.log`. The program tails that file from the end. It does not read game memory, inject, hook, or watch network traffic.

GSI is what tells us the local player died. On a listen or community server, the console line names the weapon. On official matchmaking and Premier, the console has no kill-weapon line, so the weapon comes from the PC's playback mix: a fingerprint of the victim-side Zeus hit, centered and at full level, in the same moment as that GSI death. A shock is the console weapon line, or every audio check and the GSI death together. One of those is enough. A nearby Zeus by itself is not.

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

### Audio path (official matchmaking and Premier)

The listener records the default playback device. On Windows that is WASAPI loopback of the render endpoint (`AUDCLNT_STREAMFLAGS_LOOPBACK` via the `loopback-capture` addon, `startSystemAudio` only). On Linux it records the default sink monitor with PipeWire `pw-record` or, if that is missing, PulseAudio `parec`. Set `audioBackend` to `auto`, `wasapi`, `pipewire`, or `pulse`. It is the mix the speakers or headphones are already playing. It does not open `cs2.exe`, read game memory, inject, hook, or watch network traffic. If neither `pw-record` nor `parec` is on PATH, Linux capture stops with that error instead of guessing a device.

Every check below has to pass. A miss drops the shock.

| Check | Passes when | Default |
| --- | --- | --- |
| Identity | The window matches the victim hit clip and beats the fire/charge clips by a margin | score ≥ 0.82, margin 0.08 |
| Center | Near-zero interaural level and time difference, and the two channels agree | ILD ≤ 0.05, ITD ≤ 0.03 ms, coherence ≥ 0.9 |
| Level | RMS is close to the calibrated full-level playback of that same clip | 0.75–1.25 × calibrated RMS |
| Mix | Other recent audio is quiet, or it is spatially different. A buffer where everything is perfectly centered is inconclusive | surrounding audio centered and coherent fails the check |
| GSI | This packet is you, health goes from above 0 to 0, and `deaths` increases by exactly 1 | both on the same update |
| Time | The hit and that GSI update land inside the window | 300 ms, hard cap 500 ms |

`node cli.js --calibrate` prints PASS/FAIL for each of those and never calls PiShock. A centered hit that passes identity, center, and mix saves `references/calibration.json` (the full-level RMS). Dry-run logs near-misses: a strong hit that fails a later check, with the score and the failing gate.

#### Clips

Arming clip, the victim impact / electrocution:

- `sounds/weapons/taser/taser_hit.vsnd_c` — CS:GO's `weapons/taser/taser_hit.wav`. CS2 mods play `sounds/weapons/taser/taser_hit.vsnd` with `Player.PlayLocalSound`. This is the zap on the body that was hit.

Extracted so they can lose to the hit, and never allowed to arm:

- `sounds/weapons/taser/taser_shoot.vsnd_c` — fire. The CS:GO wave is `weapons/taser/taser_shoot.wav`, and the weapon event that follows the usual Source pattern is `Weapon_Taser.Single`.
- `sounds/weapons/taser/taser_charging.vsnd_c` — charge loop. A CS2 autoexec plays `sounds\weapons\taser\taser_charging.vsnd`.
- `sounds/weapons/taser/taser_empty.vsnd_c` and `taser_charge_ready.vsnd_c` — dry click and charge-ready, both listed in CS2 `play` guides.

Explicitly not used:

- `sounds/player/death3.vsnd_c`, `sounds/player/death_fem_02.vsnd_c`, and the other generic death or pain clips. They play for every weapon. Your own death is centered, so matching them would shock on a rifle death.

No separate taser-only death scream showed up in the public sound lists or the CS:GO weapon script. The extractor decompiles `soundevents/game_sounds_weapons.vsndevts_c` and `soundevents/game_sounds_player.vsndevts_c` from the local VPK and prints the event names it actually finds. A hit/impact/electrocute event can add another arming file. A fire, charge, or `Player.Death` event cannot. An unclassified taser filename is stored as review-only. This environment has no CS2 install, so those event strings were not confirmed against a live VPK; the script is the check on the wearer's machine. Valve audio stays in `references/` and is gitignored.

#### What the output mix can still get wrong

Playback audio cannot prove which entity emitted a sound. The gates make the common mistakes miss:

- A Zeus across the site, a teammate's Zeus, or your own shot that misses is the fire clip and/or a quiet, panned hit. Identity, center, or level fails. No death in the window also fails.
- A normal death is centered and loud, and it is the wrong clip. Identity fails.
- A mono device, a dual-mono HDMI path, or a mix where the surrounding audio is just as centered makes the center check meaningless. The mix check then fails and nothing shocks. A silent round has no surrounding audio to compare, so center rests on the hit alone.
- GSI that reports the health drop and the deaths counter on different packets does not arm audio. The console path can still use that death. Raising the cfg `throttle` above `0.1` can push a real hit outside the 300 ms window; that is a miss.

The case that remains: a Zeus impact on someone standing inside your model, or a spark at your feet, at full level and dead center, in the same 300 ms as your death to something else. Those samples are the victim clip, the placement looks local, and GSI only knows that you died. Shortening the window or raising the threshold makes that coincidence harder and will also miss a real Zeus when the round is loud. When a check is unsure, the program does not fire.

### How reliable this is

- **Listen server or community server that echoes logs** (`log on`, `sv_logecho 1`): the Zeus line names the victim and the weapon, and GSI has to see your death within the correlation window (default 5 seconds). Other weapons do not fire. One death fires once. A second Zeus death inside the cooldown (default 10 seconds, never below 1) is logged and skipped. Audio can also arm that same death; the death id is consumed once.
- **Official matchmaking and Premier:** there is still no kill-weapon line. The shock is the audio gates plus the one-step local death. GSI still does not name the killer. A death with no qualifying hit logs `killer weapon unknown` and does not guess.
- This was checked against Valve's GSI component list, CS2 payload models, CS2 convar dumps, the public server-log grammar, and public CS2 sound paths. It was **not** run against a live CS2 client or a live VPK here — the game is not installed in this environment. The matcher tests use synthetic tones in place of the taser clip.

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
| `audioWindowMs` | 300 | 50–500. Wider than 300 warns; above 500 is capped |
| `audioThreshold` | 0.82 | 0.60–0.99 |
| `audioMaxIld` | 0.05 | 0.005–0.12 |
| `audioMaxItdMs` | 0.03 | 0.005–0.08 |
| one trigger per death | always | a failed HTTP call is not retried, so a timeout cannot shock twice |

`node cli.js --test-beep` sends a real beep (Op 2, no intensity) even while dry-run is on, so you can check the device before any shock. It still needs credentials. Dry-run Zeus triggers do not call PiShock.

Missing credentials fail closed: nothing is sent. The listener never binds a public interface. Set a long `gsiToken` and the same token in the cfg; empty token means "localhost only" with a warning.

PiShock is `POST https://do.pishock.com/api/apioperate` with `Username`, `Apikey`, `Code`, `Name` = `Chaster-Strike`, `Op`, `Duration`, and `Intensity` for shock and vibrate. Values are sent as strings, matching PiShock's published example. The share code's own max intensity on the PiShock site is a second cap — set that too.

Logs go to the terminal and to `logs/triggers.log`. The username, API key, share code, and GSI token are redacted. Do not commit `config.json` or `.env`.

## Setup

Requires Node.js 18 or newer. Windows and Linux are supported. macOS is not. The console and GSI path has no install. Windows audio capture does:

```bash
cd support/chasterstrike/zeus-shock
npm install loopback-capture
```

`loopback-capture` is optional and builds a native addon (Windows SDK). Linux audio uses `pw-record` (PipeWire) or `parec` (PulseAudio) already on the system. The rest of this repo does not depend on the addon.

Launchers: `start.bat` on Windows and `start.sh` on Linux (`chmod +x start.sh` if your download dropped the executable bit). Both run `node cli.js`.

The program looks for a native CS2 install and fills `consoleLogPath` and the GSI cfg path when it finds one. Override with `cs2Dir` or `CHASTERSTRIKE_CS2_DIR`. Linux search paths are `~/.steam/steam`, `~/.steam/root`, `~/.local/share/Steam`, and the Steam Flatpak folder `~/.var/app/com.valvesoftware.Steam/.local/share/Steam`, plus libraries listed in `libraryfolders.vdf`. A Proton prefix is not searched. If CS2 is a Windows build under Proton, set `cs2Dir` yourself.

1. Copy `config.example.json` to `config.json` in this folder, or copy `.env.example` to `.env`. Fill in the PiShock username, API key, and device share code. Leave `dryRun` true.
2. Copy `gamestate_integration_chasterstrike.cfg` to the CS2 cfg folder:

   `Counter-Strike Global Offensive/game/csgo/cfg/`

   Replace `replace-with-a-long-random-token` and put that same value in `gsiToken`. If you change the port, change it in the cfg `uri` and in `gsiPort` together. When the install is found, `--check` prints `gsiCfgPath`.
3. In Steam, set CS2 launch options to include `-condebug`. Leave `consoleLogPath` empty to use the discovered `game/csgo/console.log`, or set it yourself. Typical locations:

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
5. Extract the clips from your own CS2 install. Install [Source2Viewer-CLI](https://github.com/ValveResourceFormat/ValveResourceFormat) and either put it on `PATH` or pass `--vrf`.

   ```bash
   node extract-sounds.js
   ```

   The script finds `game/csgo/pak01_dir.vpk`, lists `sounds/weapons/taser/`, decompiles the weapon and player sound-event scripts, and writes WAVs plus `references/manifest.json`. That folder is gitignored. If the hit clip is missing, audio will not shock.
6. Calibrate the full level. Leave dry-run on. In the CS2 console run `play sounds/weapons/taser/taser_hit.vsnd` while the companion is calibrating, with Windows Sonic / Dolby Atmos off so the mix stays ordinary stereo:

   ```bash
   node cli.js --calibrate
   node cli.js --calibrate=30
   ```

   Each window prints PASS/FAIL for identity, center, level, and mix. A centered hit saves the RMS. Then, in a bot match, die to a Zeus. The log should add the GSI health step, the deaths + 1 step, and the time gap. An AK death, a Zeus that misses, and a Zeus on someone else should fail a check and must not show a would-trigger.
7. On a private match with logging on, die to a Zeus while dry-run is still true. The log should show a dry-run Zeus trigger for `taser` from the console line, or from `gsi+audio` when the console is silent. An AK death should not trigger.
8. Only after the beep works and a dry-run looks right, set `dryRun` to false. `mode` `shock` is what fires a shock. Raise `intensity` / `duration` only inside the caps. Leave the audio threshold, ILD, and ITD at the defaults unless calibration shows your own Zeus failing a gate; the caps refuse a loose setting.

Stop the program with Ctrl+C.

## Companion app

`npm start` is the detection program. The tray app is Electron and uses that same program for the beep and calibration actions.

```bash
cd support/chasterstrike/zeus-shock
npm install
npm run app
npm run build:app
```

`npm run build:app` builds one file for the OS you are on: `dist/Chaster-Strike.exe` (Windows portable, no installer) or `dist/Chaster-Strike.AppImage` (Linux). A portable Windows exe is built on Windows; this Linux environment does not produce it. The settings page links to `/chasterstrike/companion/download?os=windows` and `?os=linux`. An explicit `CHASTERSTRIKE_COMPANION_DOWNLOAD_URL_WINDOWS` or `CHASTERSTRIKE_COMPANION_DOWNLOAD_URL_LINUX` redirects that route. Otherwise Omerta streams the matching asset from the private `mobs2r/chaster-strike` release when `CHASTERSTRIKE_COMPANION_GITHUB_TOKEN` is set. A local `dist/` file is the last fallback. The bundle does not include `config.json` or `.env`. Settings and PiShock credentials stay in the OS keychain and the app-data folder. Publishing those release assets is `gh release create/upload -R mobs2r/chaster-strike`, described in `support/chasterstrike/README.md`.

The window is LockLink. The top bar is the pink ghost and the word LockLink. Games are tiles with a neutral mark and an honest status: working, beta, or coming soon. The built file names stay `Chaster-Strike.exe` and `Chaster-Strike.AppImage`.

Until you are signed in, PiShock settings stay hidden. The tray is Open, Sign in with Steam, Sign in with Chaster, Sign in with Omerta, and Quit. After any of those sign-ins the window shows PiShock settings, and the tray adds Test beep, Calibrate, and Test mode. Test mode is the dry-run switch and starts on. Signing out hides the settings again and drops the companion sessions. PiShock username, API key, and share code stay in the OS keychain until you clear them. A Zeus death does not call PiShock while you are signed out. The app does not contain a Chaster, Steam, or Bungie secret.

### Sign in

Sign in with Chaster opens this Omerta site at `/chasterstrike/companion/oauth/start`. The server builds the Chaster authorize URL with the existing confidential client and PKCE, and Chaster returns to the existing `CHASTER_CALLBACK_URL` (`/auth/chaster/callback`). No new redirect URI is registered in Chaster's developer portal. After the server exchanges the code, the browser is sent back to a loopback address on this PC with a short-lived sealed code. The app redeems that code at `/chasterstrike/companion/oauth/redeem` and stores the access and refresh tokens in the OS keychain (Windows Credential Manager, or Linux `secret-tool` / libsecret). That session is companion-only: the callback does not create an Omerta account. Refresh uses `/chasterstrike/companion/oauth/refresh` so the client secret stays on the server.

Sign in with Steam opens `/chasterstrike/companion/oauth/steam/start`. The server sends the browser to Steam OpenID and checks the assertion itself. The app redeems a sealed companion session at `/chasterstrike/companion/oauth/steam/redeem`. That path does not create an Omerta account. It is not `/auth/steam/callback`.

Sign in with Omerta opens `/api/locklink/oauth/start` for an account that already exists. The website sign-in continues that grant, and the app claims a device token at `/api/locklink/oauth/claim`. People without an Omerta account use Chaster or Steam instead.

Set `apiBaseUrl` (or `CHASTERSTRIKE_API_BASE_URL`) to the Omerta origin, and `lockId` to the lock that should receive the live death. A Zeus death is posted to `/api/chasterstrike/companion/event` with the wearer's access token. If that lock already has an extension session and a death time (`deathTax`, 1–1200 seconds), the existing extension action adds that many seconds. Otherwise the event is accepted and not applied.

`CHASTERSTRIKE_COMPANION_OAUTH` is optional. Leave it unset and companion sign-in is on whenever `CHASTER_CLIENT_ID`, `CHASTER_CLIENT_SECRET`, and `CHASTER_CALLBACK_URL` are already set. Set it to `0` to turn the companion routes off. Nothing else changes when it is unset and those three values are missing: the routes answer 404 and ordinary `/auth/chaster` login is unchanged.

The handoff code lasts 60 seconds and is single-use on the server process that created it. A second app instance hitting another process inside that minute could redeem the same code once. There is no new database table for that.

## Tests

```bash
node --test support/chasterstrike/zeus-shock/*.test.js
```

That is also part of `npm run test:chaster`. Parser fixtures cover a Zeus death, other weapons, chat, a purchase, a non-lethal Zeus hit, a fatal Zeus hit, a suicide line, and a Zeus kill of someone else. GSI fixtures cover a real health drop to 0, a non-fatal drop, a spectator, and an `allplayers` Zeus that must not count. Audio fixtures are generated tones and noise mixes standing in for the taser clip: a centered full-level zap qualifies, a quiet or panned or delayed zap does not, a fire-like burst does not, and the GSI pairing requires the health step, deaths + 1, and the 300 ms window. Safety tests cap intensity and duration, enforce one trigger per death and the cooldown, mock the PiShock HTTP call, and check that logs do not contain the API key.
