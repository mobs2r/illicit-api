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

## Career, practice and modifiers

- **Career:** built-in tiers unlock with stars earned on earlier songs (tier 3
  at 4★, then 8, 12, 16 and 21). The song list shows progress and locked songs
  show how many stars they still need. Library and imported songs are never
  locked, and Settings can turn locks off.
- **Previews:** hovering or selecting a song plays a 14-second clip from the
  chart's `preview_start_time` (or about a third of the way in). Settings can
  turn previews off.
- **Practice:** pick a From/To section, a speed from 50% to 100% and whether to
  loop. Each loop restarts the slice and reports the last pass's accuracy.
  Practice runs never count for bests or rewards.
- **Modifiers:** Hyperspeed, Mirror, Precision (tighter ±45 ms window) and All
  strums stay ranked. All taps is practice only. All taps and All strums are
  mutually exclusive.
- **Results breakdown:** a timing histogram, early/on-time/late counts and the
  average offset, with a one-click fix that adds that offset to the audio delay
  (shown once there are at least 20 hits and the average is 12 ms or more off).
  Per-section accuracy marks the weakest section and offers to practise it.

## Songs

Audio never leaves the player's device. Songs are kept in IndexedDB by
SHA-256, and charts point at that hash plus the file name and length. Players
who open a community chart pick their own copy of the song once.

- **Built-in demo:** synthesized in the browser from the same score as its
  chart, with a separate guitar stem that drops out on misses.
- **Built-in setlist:** seven original rock and metal arrangements of famous
  public-domain classics (see below), synthesized the same way.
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

## Built-in setlist

`support/arcade-lab/rhythm-songs.js` (browser global `RhythmSongs`, also a
CommonJS module) holds seven songs as compact scores: a lead line in a small
text notation (`"e5:16 d#5 e5 b4"`, chords as `d4+a4`), chord symbols, named
bass/rhythm-guitar/drum patterns per section, a tempo map, sections and
Overdrive phrases. The Expert chart is arranged from the lead line and
`renderSong(RhythmSongs.score(id))` in `rhythm-audio.js` plays the very same
notes, so the chart and the audio always agree. No recordings or third-party
charts are bundled: the melodies are public domain and every riff, solo,
harmony and band part is an original Illicit Arcade arrangement.

| Song | Composition (public domain) | Tier | BPM | Length | Notes E / H / M / E | Peak NPS E / H / M / E |
| --- | --- | --- | --- | --- | --- | --- |
| Ode to Overdrive | Beethoven – Symphony No. 9, "Ode to Joy" (1824) | 1 Warm-up | 108 | 2:26 | 253 / 253 / 253 / 213 | 4 / 4 / 4 / 2 |
| Canon Riot | Pachelbel – Canon in D (c. 1680) | 2 Easy | 96 | 2:30 | 246 / 241 / 216 / 169 | 6.5 / 6 / 3.5 / 2 |
| Für Elise Fury | Beethoven – Bagatelle No. 25, "Für Elise" (1810) | 3 Medium | 104 | 1:34 | 435 / 429 / 236 / 111 | 7 / 6 / 3.5 / 2 |
| Mountain King Mayhem | Grieg – Peer Gynt, "In the Hall of the Mountain King" (1875) | 4 Medium+ | 100 → 190 | 1:58 | 400 / 399 / 356 / 216 | 6.5 / 6 / 4 / 2.5 |
| Toccata in Distortion | Bach (attr.) – Toccata and Fugue in D minor, BWV 565 (c. 1704) | 5 Hard | 80 → 140 | 1:46 | 401 / 310 / 218 / 144 | 9.5 / 6 / 4 / 2.5 |
| Moonlight Shred | Beethoven – "Moonlight" Sonata, III. Presto agitato (1801) | 6 Hard+ | 132 | 1:57 | 651 / 518 / 363 / 189 | 9 / 6 / 4 / 2.5 |
| Bumblebee Blitz | Rimsky-Korsakov – "Flight of the Bumblebee" (1900) | 7 Expert | 160 | 1:40 | 880 / 508 / 344 / 208 | 11 / 6 / 4 / 2.5 |

Peak NPS is the most notes (chords count once) in any two-second window,
halved. Each song credits its composer as "Grieg (public domain), arranged by
Illicit Arcade". The quoted material: Ode to Joy's full 16-bar theme; Canon in
D's ground bass, first violin entries and quarter-note variation; Für Elise's
A section and episode; the Mountain King theme, repeated as the tempo climbs
in eight steps; the Toccata's opening gestures and diminished-chord build;
the Presto agitato's rising C-sharp minor arpeggios with chord stabs; and the
Bumblebee's falling chromatic opening and buzzing theme.

API: `RhythmSongs.list()` (metadata: id, title, artist line, composer, credit,
work, genre, year, tier and tier label, accent hue, BPM range, duration and
per-difficulty `notes`, `nps`, `peakNps`), `meta(id)`, `score(id)` (expanded,
render-ready parts in ticks), `chart(id)` (normalized chart with
`audio: { builtin: id, name, duration }`), `has(id)` and `ids()`. Ids match
`^bi-[a-z0-9-]{3,40}$`. Results are copies, so callers may mutate them.

### Arranging

- **Lanes follow the melody.** Each pitch gets a target lane from its place in
  a sliding window of its phrase (about six notes either side). A Viterbi
  pass then picks lanes close to those targets, with these rules: every step
  keeps its direction; a leap of a fourth or more moves at least two lanes;
  repeated pitches stay on one fret; trills return to the same frets; and two
  different pitches in a row never share a lane. A run longer than the
  highway zig-zags back at the edge, the way charters chart scales. Rests and
  section starts let the next phrase re-anchor.
- **Chords** keep their shape: power chords and dyads are two adjacent lanes,
  octaves skip one, and triads take three lanes.
- **Open notes** are the low pedal tones each song lists (the Toccata's low D,
  the A under Für Elise's riff, the Mountain King's low B).
- **Sustains** are notes of at least 0.65 s, or 1.5 beats and 0.3 s. They stop
  an eighth of a beat before the next note.
- **HOPOs and taps.** Fast legato lines are natural HOPOs. In tap sections
  (Moonlight, the Toccata solo, the Bumblebee solos), single notes 1/16 or
  less after the previous note are taps.

### Balance

Hard, Medium and Easy come from Expert through `RhythmCore.balanceTrack`,
which `fillDifficulties` (and so the Beat Map Maker and the demo) now uses:

| | Lanes | Chords | Minimum gap | Peak NPS | Taps |
| --- | --- | --- | --- | --- | --- |
| Hard | 5 | up to 3 notes | 1/16 | 6 | kept only in runs still 1/16 apart |
| Medium | 4 | up to 2 notes | 1/8 | 4 | none |
| Easy | 3 (green, red, yellow) | single notes | 1/4 | 2.5 | none |

- **Which notes stay.** Notes are ranked by beat strength, length, chords,
  contour peaks and phrase starts. They are kept greedily while the gap and
  the two-second NPS window allow.
- **Lanes** are remapped with the same contour solver, so the melody keeps
  its shape on fewer frets. Chords shrink inward.
- **Sustains** are trimmed so they end before the next note.
- **Opens** stay open on Hard and Medium and become green on Easy.
- **Overdrive** phrases are copied to every difficulty, and each phrase keeps
  its strongest note.
- **Original reducer.** `reduceTrack` (the old lane folding) is still
  exported for compatibility.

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
counts, are refused. Built-in ids (`demo` and `bi-*`) are served from code, rank
like community charts and have no play counter.

Rewards (`rewardFor` in `rhythm-service.js`), before account bonuses:

    notes      = sqrt(hits / 2)                       completed run
               = min(0.05 * hits, sqrt(hits / 2))     quit early
    completion = 12 * accuracy^3, plus 5 for a full combo,
                 both times min(1, seconds / 45)
    reward     = min(60, (notes + completion) * weight)
    weight     = expert 1, hard 0.85, medium 0.7, easy 0.55

- **Notes earn with diminishing returns.** A completed run's notes earn 10
  coins at 200 notes, about 17 at 600 and 22 at 1000. Long, dense charts pay
  more, but no song runs away with the cap.
- **Quitting early** pays the old linear 0.05 per note, so it never beats
  finishing.
- **Very short charts** (under 45 seconds) get a proportionally smaller
  completion bonus.
- **Perfect Expert runs** on the built-in setlist pay 28 to 38 coins. Runs are
  capped at 60 coins and players at 400 coins a day.

Chart names refuse links and, on Atlantis, pass the same word filter as chat.
Staff can take a chart down with the unpublish route.

## Database

Apply `supabase/migrations/20261007160000_riff_rush.sql` (Atlantis, with the
database administrator) or the matching block in `support/start-up.sql`
(Omerta). Until then, online charts answer 503 and local play still works.

`rhythm_scores.chart_id` accepts `demo`, `bi-*` built-in ids and 16-hex
community ids. The constraint is named `rhythm_scores_chart_id_check` (the
name Postgres gave the original inline check), and `start-up.sql` drops and
re-adds it, so re-running the script upgrades existing databases.

## Embeds

Browsers only expose controllers to frames that allow it. The arcade frame
sets `allow="gamepad; fullscreen; autoplay"`; an outer embed (Tumblr,
Neocities) also needs `allow="gamepad"` on its own iframe for guitars to work.

## Checks

`node --test support/rhythm.test.js support/rhythm-clonehero.test.js` covers
the engine, `.chart` round trips, MIDI and multi-part charts, `song.ini`, `.sng`
packages, library discovery, zip export, drafting, rewards, signed runs and
wiring. `node --test support/rhythm-songs.test.js` checks the setlist:

- normalization and credits;
- lane, chord, spacing and NPS caps on every difficulty;
- sustains that never overlap the next note, and Overdrive on every
  difficulty;
- contour mapping and the Mountain King tempo ramp;
- a perfect bot that full-combos every chart on every difficulty with five
  stars;
- reward fairness and ranked runs on a built-in id;
- the schema constraint;
- the synthesizer's level, pitch and determinism. `node support/rhythm-browser-check.cjs`
plays the demo to a full combo in Chromium with the keyboard and with a
simulated Rock Band guitar. `node support/rhythm-depth-browser-check.cjs`
covers career locks, previews, modifiers, a practice loop and the timing fix.
