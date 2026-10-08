# Riff Rush

Riff Rush is the Illicit Arcade's five-fret rhythm game. It runs in the
`/arcade-lab/rhythm` frame on both Omerta and Atlantis and has no wagers.

## Playing

- **Guitars:** Rock Band guitars for PS3, PS4 and Wii (Harmonix, through their
  USB dongles), Guitar Hero guitars for PS3 (RedOctane) and Xbox 360 guitars
  work through the browser Gamepad API. Layouts are detected from the
  controller name; the Controller tab has a bind wizard for anything else and
  a lefty flip. Guitar Hero guitars for Wii work through a paired Wii Remote
  (`window.IllicitControllers`, see `WIIMOTE.md`). While a song plays, Riff Rush
  claims the site's controller layer so strums do not also move focus.
- **Keyboard:** `A S D F G` (or `1`-`5`) are the frets, `Enter`/arrows strum,
  `Space` triggers Overdrive, `Esc` pauses. Keyboard and touch default to tap
  style (no strum needed).
- **Touch:** the bottom of the highway becomes five lanes on phones.
- **Timing:** inputs are judged at the moment the browser stamped them, and the
  song clock follows what the speakers are playing. The Controller tab's
  calibration sets a per-device audio delay.

Gameplay follows the classics: HOPOs (with Clone Hero's forced and tap flags),
chords, open notes, sustains with whammy, Overdrive phrases, a 4x multiplier
(8x in Overdrive), a rock meter (No Fail by default) and 5-star scoring.

## Songs

Audio never leaves the player's device. Songs are kept in IndexedDB by
SHA-256, and charts point at that hash plus the file name and length. Players
who open a community chart pick their own copy of the song once.

- **Built-in demo:** synthesized in the browser from the same score as its
  chart, with a separate guitar stem that drops out on misses.
- **Clone Hero songs** (`rhythm-clonehero.js`, pure and unit tested, and
  `rhythm-library.js`, the browser side):
  - **Linked libraries:** in Chromium browsers a whole Clone Hero `Songs`
    folder is linked with the File System Access API. The folder handle and a
    small metadata index (from `song.ini` or `.sng` metadata, no chart
    parsing) live in the `illicit-riff-rush-library` IndexedDB, so the list
    shows instantly next visit; the browser asks for read permission again
    after a restart. Scans skip hidden folders, stop at song folders, go 8
    levels deep and yield to the UI. Nothing is copied: a song's files are
    read from disk when it is played.
  - **Other browsers** (Firefox, Safari) pick the folder with
    `<input webkitdirectory>`. The index is cached, but the files have to be
    picked again after a reload.
  - **Formats:** `notes.chart` and `notes.mid` (Rock Band/Clone Hero MIDI:
    tempo map, sections, all four difficulties, forced HOPO/strum, taps, star
    power, Phase Shift and `ENHANCED_OPENS` open notes, sustain cutoff), for
    lead, co-op, rhythm, bass and keys. `song.ini` sets the name, artist,
    charter, delay, `hopo_frequency`/`eighthnote_hopo` and
    `sustain_cutoff_threshold`. `.sng` packages (SNGPKG) are read in place.
  - **Stems:** `song`, `guitar`, `rhythm`, `bass`, `keys`, `vocals(_1/_2)`,
    `drums(_1-_4)` and `crowd` in ogg/opus/mp3/wav/flac/m4a. The played part's
    own stem stays separate and drops out on misses; every other stem is
    mixed into one backing track. `album.png/jpg` is shown as art.
  - **Import:** picking one song's files (a folder, a `.sng`, or a chart with
    its audio) still saves it to the local library like before, now with
    every part and stem.
  - **Export:** a saved song can be written back as a Clone Hero folder
    (`notes.chart` with every part, `song.ini`, stems, art) into a picked
    folder or as a zip, ready for an SD card or another Clone Hero install.
    Custom HOPO thresholds are baked into the chart's force flags.
  - Songs played straight from a library use looser local limits
    (`RhythmCore.LOCAL_LIMITS`); publishing still uses the server limits.

## Beat Map Maker

A waveform timeline with snap from 1/4 to 1/128, tap tempo, tempo changes,
sections, Overdrive phrases, HOPO/tap flags, undo, record-by-playing (keyboard
or guitar), an onset-detection auto-draft, generated Hard/Medium/Easy charts,
playtesting, `.chart`/JSON export and publishing.

## Server

`support/rhythm-service.js` validates every chart with the same
`support/arcade-lab/rhythm-core.js` the game uses.

| Route | Purpose |
| --- | --- |
| `GET /api/rhythm/charts` | Published charts |
| `GET /api/rhythm/charts/:id` | One chart (`demo` is built in) |
| `GET /api/rhythm/charts/:id/scores` | Top 10 per difficulty |
| `POST /api/rhythm/charts` | Publish or update your chart |
| `POST /api/rhythm/charts/:id/unpublish` | Owner unpublish; staff takedown hides it |
| `POST /api/rhythm/runs/start` and `/submit` | Signed ranked runs |

Ranked runs use an HMAC ticket that records the chart's note count, score
ceiling and length. Submissions faster than the song, or with impossible
counts, are refused. Rewards are about 0.05 coins per note plus an accuracy
and full-combo bonus, weighted by difficulty, at most 60 per run and 400 per
day before account bonuses.

Chart names refuse links and, on Atlantis, pass the same word filter as chat.
Staff can take a chart down with the unpublish route.

## Database

Apply `supabase/migrations/20261007160000_riff_rush.sql` (Atlantis, with the
database administrator) or the matching block in `support/start-up.sql`
(Omerta). Until then, online charts answer 503 and local play still works.

## Embeds

Browsers only expose controllers to frames that allow it. The arcade frame
sets `allow="gamepad; fullscreen; autoplay"`; an outer embed (Tumblr,
Neocities) also needs `allow="gamepad"` on its own iframe for guitars to work.

## Checks

`node --test support/rhythm.test.js support/rhythm-clonehero.test.js` covers
the engine, `.chart` round trips, MIDI and multi-part charts, `song.ini`, `.sng`
packages, library discovery, zip export, drafting, rewards, signed runs and
wiring. `node support/rhythm-browser-check.cjs`
plays the demo to a full combo in Chromium with the keyboard and with a
simulated Rock Band guitar.
