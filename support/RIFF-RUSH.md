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
- **Clone Hero import:** choose a song folder's `notes.chart`, `song.ogg`
  (and optional `guitar.ogg`) and `song.ini` together. MIDI charts are not
  supported yet.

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

`node --test support/rhythm.test.js` covers the engine, `.chart` round trips,
drafting, rewards, signed runs and wiring. `node support/rhythm-browser-check.cjs`
plays the demo to a full combo in Chromium with the keyboard and with a
simulated Rock Band guitar.
