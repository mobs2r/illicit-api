// Riff Rush built-in setlist: original rock arrangements of public-domain
// classics. Each song is a compact score (lead line, chords, band patterns,
// tempo map, sections and Overdrive phrases). The chart is arranged from the
// lead line and rhythm-audio.js synthesizes the audio from the same score, so
// the two always agree. Loads as a browser global and as a CommonJS module.
(function (root) {
  "use strict";
  const C = root.RhythmCore || (typeof require === "function" ? require("./rhythm-core.js") : null);
  const RES = 192;
  const ARRANGER = "Illicit Arcade";
  const TIERS = ["", "Warm-up", "Easy", "Medium", "Medium+", "Hard", "Hard+", "Expert"];

  // Notation: "e5:16 d#5 e5" (sticky durations; 1 whole … 32, "." dotted,
  // ".." double dotted, "t" triplet, fractions like 0.5 for two bars), "r"
  // rests, "d4+a4" chords, "(…)*2" repeats and "|" bar lines for reading.
  const STEPS = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
  const SHARP = ["c", "c#", "d", "d#", "e", "f", "f#", "g", "g#", "a", "a#", "b"];
  function midi(name) {
    const m = /^([a-g])(#|b)?(-?\d)$/.exec(name);
    if (!m) throw new Error(`Bad pitch ${name}`);
    return 12 * (Number(m[3]) + 1) + STEPS[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
  }
  const pitchName = (n) => SHARP[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
  function ticksOf(dur) {
    const m = /^(\d+(?:\.\d+)?)(\.{0,2})(t?)$/.exec(dur);
    if (!m) throw new Error(`Bad duration ${dur}`);
    const dots = m[2].length === 2 ? 1.75 : m[2].length === 1 ? 1.5 : 1;
    return Math.round(((RES * 4) / Number(m[1])) * dots * (m[3] ? 2 / 3 : 1));
  }
  function expand(src) {
    let s = String(src);
    for (let guard = 0; /\(([^()]*)\)\*(\d+)/.test(s) && guard < 50; guard++) s = s.replace(/\(([^()]*)\)\*(\d+)/g, (_, body, n) => Array(Number(n)).fill(body).join(" "));
    return s.replace(/\|/g, " ").trim().split(/\s+/).filter(Boolean);
  }
  function parseLine(src) {
    const out = [];
    let t = 0;
    let len = RES;
    for (const token of expand(src)) {
      const [body, dur] = token.split(":");
      if (dur) len = ticksOf(dur);
      out.push({ t, d: len, p: body === "r" ? [] : body.split("+").map(midi) });
      t += len;
    }
    return { events: out, length: t };
  }
  const tr = (src, semis) => String(src).replace(/\b([a-g](?:#|b)?-?\d)\b/g, (name) => pitchName(midi(name) + semis));

  // Chords: "Am:2 E F#m7/A x" (x = no chord), same durations, whole by default.
  const QUALITY = { "": [0, 4, 7], m: [0, 3, 7], dim: [0, 3, 6], dim7: [0, 3, 6, 9], 7: [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], 5: [0, 7], sus4: [0, 5, 7] };
  function pc(name) {
    const m = /^([A-G])(#|b)?/.exec(name);
    return (STEPS[m[1].toLowerCase()] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + 12) % 12;
  }
  function parseChords(src) {
    const out = [];
    let t = 0;
    let len = RES * 4;
    for (const token of expand(src)) {
      const [body, dur] = token.split(":");
      if (dur) len = ticksOf(dur);
      if (body !== "x") {
        const [name, bass] = body.split("/");
        const m = /^([A-G](?:#|b)?)(.*)$/.exec(name);
        if (!m || !QUALITY[m[2]]) throw new Error(`Bad chord ${body}`);
        out.push({ t, d: len, root: pc(m[1]), iv: QUALITY[m[2]], bass: bass ? pc(bass) : pc(m[1]) });
      }
      t += len;
    }
    return { events: out, length: t };
  }
  const inRange = (pcValue, low) => low + ((pcValue - low) % 12 + 12) % 12;

  // Band parts are generated per chord (bass, rhythm guitar, organ) or per
  // bar (drums) from named patterns.
  function bassPart(kind, chords, add) {
    for (const ch of chords) {
      const r = inRange(ch.bass, 28);
      if (kind === "hold") add({ tick: ch.t, len: ch.d - 12, pitch: r });
      else if (kind === "gallop") {
        for (let b = 0; b < ch.d; b += RES) for (const [o, l] of [[0, 96], [96, 48], [144, 48]]) if (b + o < ch.d) add({ tick: ch.t + b + o, len: l - 6, pitch: r });
      } else {
        const step = { quarters: RES, eighths: RES / 2, sixteenths: RES / 4, octaves: RES / 2, arp: RES / 2 }[kind] || RES / 2;
        const shape = kind === "octaves" ? [0, 12] : kind === "arp" ? [0, 7, 12, 7] : [0];
        for (let o = 0, i = 0; o < ch.d; o += step, i++) add({ tick: ch.t + o, len: Math.min(step, ch.d - o) - 8, pitch: r + shape[i % shape.length] });
      }
    }
  }
  function gtrPart(kind, chords, add) {
    for (const ch of chords) {
      const r = inRange(ch.root, 40);
      const power = [r, r + 7, r + 12];
      const hit = (o, len, mute) => o < ch.d && add({ tick: ch.t + o, len: Math.min(len, ch.d - o) - 6, pitches: power, mute });
      if (kind === "hold") hit(0, ch.d, false);
      else if (kind === "stabs") for (let o = 0; o < ch.d; o += RES) hit(o, RES / 2, false);
      else if (kind === "chug") for (let o = 0; o < ch.d; o += RES / 2) hit(o, RES / 2, o !== 0);
      else if (kind === "eighths") for (let o = 0; o < ch.d; o += RES / 2) hit(o, RES / 2, false);
      else if (kind === "gallop") for (let b = 0; b < ch.d; b += RES) [[0, 96], [96, 48], [144, 48]].forEach(([o, l], i) => hit(b + o, l, b + o !== 0 || i > 0));
      else if (kind === "push") [[0, 1.5], [1.5, 1], [2.5, 1.5]].forEach(([o, l]) => hit(o * RES, l * RES, false));
      else if (kind === "sixeight") for (let o = 0; o < ch.d; o += RES * 1.5) hit(o, RES * 1.5, false);
    }
  }
  function padPart(chords, add) {
    for (const ch of chords) {
      const r = inRange(ch.root, 50);
      add({ tick: ch.t, len: ch.d - 8, pitches: [inRange(ch.bass, 38), ...ch.iv.slice(0, 4).map((i) => r + i), r + 12] });
    }
  }
  // Drum hits per bar as [beat, kind, velocity].
  function groove(kind, beats) {
    const hits = [];
    const each = (step, fn) => {
      for (let b = 0; b < beats - 1e-9; b += step) fn(Math.round(b * 1000) / 1000);
    };
    const hats = (v = 1) => each(0.5, (b) => hits.push([b, "hat", b % 1 ? 0.6 * v : v]));
    if (kind === "sticks") each(1, (b) => hits.push([b, "stick", 1]));
    else if (kind === "hats") each(1, (b) => hits.push([b, "hat", 0.8]));
    else if (kind === "half") hats(), hits.push([0, "kick", 1], [Math.min(2, beats - 1), "snare", 1]);
    else if (kind === "rock") hats(), each(1, (b) => hits.push([b, b % 2 ? "snare" : "kick", 1])), hits.push([2.5, "kick", 0.8]);
    else if (kind === "drive") hats(), each(1, (b) => hits.push(b % 2 ? [b, "snare", 1] : [b, "kick", 1], ...(b % 2 ? [] : [[b + 0.5, "kick", 0.8]])));
    else if (kind === "double") each(0.25, (b) => hits.push([b, "kick", b % 1 ? 0.75 : 1], ...(b % 1 === 0 ? [[b, b % 2 ? "snare" : "ride", 1]] : [])));
    else if (kind === "gallop") each(1, (b) => hits.push([b, "kick", 1], [b + 0.5, "kick", 0.8], [b + 0.75, "kick", 0.8], [b, b % 2 ? "snare" : "ride", 1]));
    else if (kind === "six8") hats(), hits.push([0, "kick", 1], [1.5, "snare", 1]);
    else if (kind === "six8drive") hats(), hits.push([0, "kick", 1], [1, "kick", 0.8], [1.5, "snare", 1], [2.5, "kick", 0.8]);
    else if (kind === "tribal") each(0.5, (b) => hits.push([b, b % 1 ? "tom" : "ftom", b % 1 ? 0.6 : 1], ...(b % 1 ? [] : [[b, "kick", 0.7]])));
    return hits.filter((h) => h[0] < beats);
  }

  // Arranger: the lead line becomes Expert gems like a charter would place
  // them — lanes follow the melodic contour inside a sliding window, chords
  // keep their shape, pedal tones become open notes, long notes sustain (and
  // stop before the next note) and fast legato runs in tap parts are taps.
  function arrange(lead, tm, song) {
    const notes = [];
    const opens = new Set(song.opens || []);
    const played = lead.filter((e) => e.p.length);
    const isOpen = (e) => e.p.length === 1 && opens.has(e.p[0]);
    const fretted = played.filter((e) => !isOpen(e));
    const breaks = fretted.map((e, i) => i > 0 && (e.sectionStart || e.t - (fretted[i - 1].t + fretted[i - 1].d) >= RES));
    const lanes = C.contourLanes(fretted.map((e) => Math.max(...e.p)), 5, { radius: 6, minSpan: 7, breaks });
    fretted.forEach((e, i) => (e.lane = lanes[i]));
    played.forEach((e, i) => {
      const next = played[i + 1];
      const prev = played[i - 1];
      let len = 0;
      const seconds = C.tickToSec(tm, e.t + e.d) - C.tickToSec(tm, e.t);
      if (seconds >= 0.65 || (e.d >= RES * 1.5 && seconds >= 0.3)) {
        len = Math.min(e.d - RES / 16, next ? next.t - e.t - RES / 8 : e.d);
        if (len <= RES / 4) len = 0;
      }
      const chord = [...new Set(e.p)].length > 1;
      const tap = e.tap && !chord && !isOpen(e) && prev && e.t - prev.t <= RES / 4 ? C.FLAG_TAP : 0;
      if (isOpen(e)) return notes.push([e.t, C.OPEN, len, 0]);
      const n = Math.min(3, [...new Set(e.p)].length);
      if (n === 1) return notes.push([e.t, e.lane, len, tap]);
      const sorted = [...new Set(e.p)].sort((a, b) => a - b);
      const width = n === 3 ? 2 : sorted[sorted.length - 1] - sorted[0] >= 12 ? 2 : 1;
      const hi = Math.max(width, e.lane);
      const set = n === 3 ? [hi - 2, hi - 1, hi] : [hi - width, hi];
      for (const lane of set) notes.push([e.t, lane, len, 0]);
    });
    return notes;
  }

  // Expands a song definition into absolute ticks for every part.
  function build(def) {
    const tempos = [];
    const ts = [];
    const sections = [];
    const lead = [];
    const bass = [];
    const gtr = [];
    const pad = [];
    const drums = [];
    const sp = [];
    let tick = 0;
    let bpm = 0;
    let beatsPerBar = 0;
    const form = [["Count-in", { bars: 1, drums: "sticks" }], ...def.form];
    form.forEach(([name, partKey, opts = {}], index) => {
      const part = { ...(typeof partKey === "string" ? def.parts[partKey] : partKey), ...opts };
      if (typeof partKey === "string" && !def.parts[partKey]) throw new Error(`${def.id}: unknown part ${partKey}`);
      const beats = part.ts || def.ts || 4;
      const barTicks = RES * beats;
      const length = part.bars * barTicks;
      const nextBpm = part.bpm || bpm || def.bpm;
      if (nextBpm !== bpm) tempos.push({ tick, bpm: (bpm = nextBpm) });
      if (beats !== beatsPerBar) ts.push({ tick, num: (beatsPerBar = beats) });
      sections.push({ tick, name });
      const line = part.lead ? parseLine(part.lead) : { events: [], length };
      const chords = part.chords ? parseChords(part.chords) : { events: [], length };
      if (line.length !== length) throw new Error(`${def.id} ${name}: lead is ${line.length / RES} beats, expected ${length / RES}`);
      if (chords.length !== length) throw new Error(`${def.id} ${name}: chords are ${chords.length / RES} beats, expected ${length / RES}`);
      const first = line.events.find((e) => e.p.length);
      line.events.forEach((e) => lead.push({ t: tick + e.t, d: e.d, p: e.p, tap: !!part.tap, sectionStart: e === first }));
      const spans = chords.events.map((c) => ({ ...c, t: tick + c.t }));
      if (part.bass === "lead") {
        // The bass doubles the lead line, shifted by whole octaves into range.
        const low = Math.min(...line.events.filter((e) => e.p.length).map((e) => Math.min(...e.p)));
        const shift = 12 * Math.ceil((low - 35) / 12);
        for (const e of line.events) if (e.p.length) bass.push({ tick: tick + e.t, len: e.d - 8, pitch: Math.min(...e.p) - shift });
      } else if (part.bass) bassPart(part.bass, spans, (n) => bass.push(n));
      if (part.gtr) gtrPart(part.gtr, spans, (n) => gtr.push(n));
      if (part.pad) padPart(spans, (n) => pad.push(n));
      const next = form[index + 1];
      const nextDrums = next && ({ ...(typeof next[1] === "string" ? def.parts[next[1]] : next[1]), ...(next[2] || {}) }).drums;
      for (let bar = 0; bar < part.bars; bar++) {
        let hits = groove(part.drums || "none", beats);
        const last = bar === part.bars - 1;
        if (last && part.fill !== false && nextDrums && !["none", "sticks", "hats"].includes(nextDrums) && !["none", "sticks"].includes(part.drums || "none")) {
          hits = hits.filter((h) => h[0] < beats - 1 || (h[0] === beats - 1 && h[1] === "kick"));
          hits.push([beats - 1, "snare", 0.7], [beats - 0.75, "snare", 0.8], [beats - 0.5, "tom", 0.9], [beats - 0.25, "ftom", 1]);
        }
        if (bar === 0 && !["none", "sticks", "hats"].includes(part.drums || "none")) hits.push([0, "crash", 1]);
        for (const [b, kind, vel] of hits) drums.push({ tick: tick + bar * barTicks + Math.round(b * RES), kind, vel });
      }
      for (const [bar, bars] of part.sp || []) sp.push([tick + bar * barTicks, bars * barTicks]);
      tick += length;
    });
    drums.push({ tick, kind: "crash", vel: 1 }, { tick, kind: "kick", vel: 1 });
    drums.sort((a, b) => a.tick - b.tick);
    const tm = C.tempoMap({ resolution: RES, offset: 0, tempos });
    const score = {
      id: def.id,
      title: def.title,
      res: RES,
      tempos,
      ts,
      sections,
      end: tick,
      duration: C.tickToSec(tm, tick) + 2,
      lead: lead.filter((e) => e.p.length).map((e) => ({ tick: e.t, len: e.d, pitches: e.p })),
      bass,
      gtr,
      pad,
      drums,
      sp,
      tone: def.tone || "lead",
    };
    return { score, notes: arrange(lead, tm, def), tm };
  }

  // ---------------------------------------------------------------------------
  // The setlist. Melodies are the composers' (public domain); riffs, solos,
  // harmonies and band parts are original arrangements.
  const SONGS = [];
  const add = (def) => SONGS.push(def);

  // Beethoven, Symphony No. 9, "Ode to Joy" (D major).
  {
    const p1 = "f#4:4 f#4 g4 a4 | a4 g4 f#4 e4 | d4 d4 e4 f#4 | f#4:4. e4:8 e4:2";
    const p2 = "f#4:4 f#4 g4 a4 | a4 g4 f#4 e4 | d4 d4 e4 f#4 | e4:4. d4:8 d4:2";
    const p3 = "e4:4 e4 f#4 d4 | e4 f#4:8 g4 f#4:4 d4 | e4 f#4:8 g4 f#4:4 e4 | d4 e4 a3:2";
    const theme = [p1, p2, p3, p2].join(" | ");
    const themeChords = "D:1 A D A | D A D A:2 D:2 | A D A D A D D A | D:1 A D A:2 D:2";
    const high = [
      "f#5:4 f#5 g5 a5 | a5 g5 f#5 e5 | d5 d5 e5 f#5 | f#5:4. e5:8 a4+e5:2",
      "f#5:4 f#5 g5 a5 | a5 g5 f#5 e5 | d5 d5 e5 f#5 | e5:4. d5:8 d5+a5:2",
      "e5:4 e5 f#5 d5 | e5 f#5:8 g5 f#5:4 d5 | e5 f#5:8 g5 f#5:4 e5 | d5 e5 a4+e5:2",
      "f#5:4 f#5 g5 a5 | a5 g5 f#5 e5 | d5 d5 e5 f#5 | e5:4. d5:8 d5+a5:2",
    ].join(" | ");
    add({
      id: "bi-ode-to-overdrive",
      title: "Ode to Overdrive",
      composer: "Ludwig van Beethoven",
      credit: "Beethoven (public domain), arranged by Illicit Arcade",
      work: "Symphony No. 9 in D minor, Op. 125 – “Ode to Joy”",
      genre: "Arena rock",
      year: 1824,
      tier: 1,
      hue: 32,
      bpm: 108,
      parts: {
        intro: { bars: 4, lead: "d4+a4:2 d4+a4:4 d4+a4 | a3+e4:2 a3+e4:4 a3+e4 | g3+d4:2 g3+d4:4 g3+d4 | a3+e4:1", chords: "D:1 A G A", drums: "half", bass: "hold", gtr: "hold" },
        verse: { bars: 16, lead: theme, chords: themeChords, drums: "rock", bass: "quarters", gtr: "stabs" },
        verse2: { bars: 16, lead: theme, chords: themeChords, drums: "rock", bass: "eighths", gtr: "chug" },
        solo: {
          bars: 8,
          lead: "f#4:8 a4 f#4 g4 a4 d5 a4 g4 | a4 c#5 a4 g4 f#4 e4 f#4 g4 | d4 f#4 a4 f#4 e4 g4 f#4 a4 | f#4:4. e4:8 e4:2 | f#4:8 a4 d5 a4 g4 b4 d5 b4 | a4 c#5 e5 c#5 g4 a4 f#4 g4 | d4 e4 f#4 g4 a4 b4 c#5 e5 | d5:1",
          chords: "D:1 A D A | D:2 G A:1 D:2 A:2 D:1",
          drums: "drive",
          bass: "octaves",
          gtr: "eighths",
        },
        final: { bars: 16, lead: high, chords: themeChords, drums: "drive", bass: "eighths", gtr: "eighths" },
        outro: { bars: 4, lead: "d4+a4:2 a3+e4 | g3+d4 a3+e4 | d4+a4:0.5", chords: "D:2 A G A D:0.5", drums: "half", bass: "hold", gtr: "hold" },
      },
      form: [
        ["Intro", "intro", { sp: [[0, 2]] }],
        ["Verse 1", "verse", { sp: [[12, 4]] }],
        ["Verse 2", "verse2", { sp: [[4, 4]] }],
        ["Solo", "solo", { sp: [[4, 4]] }],
        ["Finale", "final", { sp: [[0, 4], [12, 4]] }],
        ["Outro", "outro"],
      ],
    });
  }

  // Pachelbel, Canon in D: the ground bass progression, the first violin
  // entries and the quarter-note variation, then original rock variations.
  {
    const cycle = "D:2 A Bm F#m G D G A";
    const m1 = "f#5:2 e5 d5 c#5 b4 a4 b4 c#5";
    const m2 = "d5:2 c#5 b4 a4 g4 f#4 g4 e4";
    const m3 = "d5:4 f#5 a5 g5 | f#5 d5 f#5 e5 | d5 b4 d5 a5 | g5 b5 a5 g5";
    const intro = "d4+a4:2 a3+e4 b3+f#4 f#3+c#4 g3+d4 d4+a4 g3+d4 a3+e4";
    add({
      id: "bi-canon-riot",
      title: "Canon Riot",
      composer: "Johann Pachelbel",
      credit: "Pachelbel (public domain), arranged by Illicit Arcade",
      work: "Canon in D major",
      genre: "Neo-classical rock",
      year: 1680,
      tier: 2,
      hue: 205,
      bpm: 96,
      parts: {
        intro: { bars: 4, lead: intro, chords: cycle, drums: "half", bass: "hold", gtr: "hold" },
        theme: { bars: 8, lead: `${m1} ${m2}`, chords: `${cycle} ${cycle}`, drums: "half", bass: "quarters", gtr: "hold" },
        quarters: { bars: 8, lead: `${m3} | ${m3}`, chords: `${cycle} ${cycle}`, drums: "rock", bass: "eighths", gtr: "chug" },
        variation: {
          bars: 8,
          lead:
            "d5:8 f#5 a5 f#5 e5 a5 c#6 a5 | d5 f#5 b5 f#5 c#5 f#5 a5 f#5 | b4 d5 g5 d5 a4 d5 f#5 d5 | b4 d5 g5 b5 a5 g5 f#5 e5 | " +
            "f#5 e5 d5 a4 c#5 e5 a5 g5 | f#5 d5 b4 d5 c#5 a4 f#4 a4 | b4 d5 g5 f#5 f#5 d5 a4 d5 | g5 d5 b4 d5 e5 c#5 a4 c#5",
          chords: `${cycle} ${cycle}`,
          drums: "drive",
          bass: "octaves",
          gtr: "chug",
        },
        solo: {
          bars: 8,
          lead:
            "d5:16 f#5 a5 d6 a5 f#5 d5 f#5 c#5 e5 a5 c#6 a5 e5 c#5 e5 | b4 d5 f#5 b5 f#5 d5 b4 d5 a4 c#5 f#5 a5 f#5 c#5 a4 c#5 | " +
            "b4 d5 g5 b5 g5 d5 b4 d5 a4 d5 f#5 a5 f#5 d5 a4 d5 | b4 d5 g5 b5 g5 d5 b4 d5 c#5 e5 a5 c#6 e6:4 | " +
            "d5+f#5:2 c#5+e5 b4+d5 a4+c#5 g4+b4 f#4+a4 g4+b4 a4+c#5",
          chords: `${cycle} ${cycle}`,
          drums: "drive",
          bass: "eighths",
          gtr: "eighths",
        },
        reprise: {
          bars: 8,
          lead: "d5+f#5:2 c#5+e5 b4+d5 a4+c#5 g4+b4 f#4+a4 g4+b4 a4+c#5 | b4+d5 a4+c#5 g4+b4 f#4+a4 e4+g4 d4+f#4 e4+g4 c#4+e4",
          chords: `${cycle} ${cycle}`,
          drums: "rock",
          bass: "quarters",
          gtr: "hold",
        },
        outro: { bars: 6, lead: `${intro} | d4+a4+d5:0.5`, chords: `${cycle} D:0.5`, drums: "half", bass: "hold", gtr: "hold" },
      },
      form: [
        ["Intro", "intro"],
        ["Theme", "theme", { sp: [[4, 4]] }],
        ["Variation 1", "quarters", { sp: [[0, 4]] }],
        ["Variation 2", "variation", { sp: [[4, 4]] }],
        ["Solo", "solo", { sp: [[0, 4]] }],
        ["Variation 1 reprise", "quarters", { gtr: "eighths" }],
        ["Harmonies", "reprise", { sp: [[4, 4]] }],
        ["Outro", "outro", { sp: [[4, 2]] }],
      ],
    });
  }

  // Beethoven, Für Elise (A minor, 3/8 — two measures per 3/4 bar here).
  {
    const body = "e5:16 d#5 e5 b4 d5 c5 | a4:8 r:16 c4 e4 a4 | b4:8 r:16 e4 g#4 b4 | c5:8 r:16 e4 e5 d#5 | e5:16 d#5 e5 b4 d5 c5 | a4:8 r:16 c4 e4 a4 | b4:8 r:16 e4 c5 b4";
    const theme = (end, shift = 0) => `${tr(body, shift)} | ${end}`;
    const toRepeat = "a4:8 r:8 e5:16 d#5";
    const toEpisode = "a4:8 r:16 b4 c5 d5";
    const episode = "e5:8. g4:16 f5 e5 | d5:8. f4:16 e5 d5 | c5:8. e4:16 d5 c5 | b4:8 r:16 e4 e5 d#5";
    const chordsA = "E:4. Am E Am E Am E Am";
    const chordsB = "C:4. G Am E";
    const riff = (end) => `a2:16 a2 c3 a2 d3 d#3 | e3:8 d3:16 c3 b2 c3 | a2:16 a2 c3 a2 d3 d#3 | e3:8 g3:16 e3 d3 b2 | a2:16 a2 f3 e3 d3 c3 | b2:16 c3 d3 e3 f3 g#3 | a3:8 e3:16 c3 b2 g#2 | ${end}`;
    const band = { drums: "six8", bass: "arp" };
    add({
      id: "bi-fur-elise-fury",
      title: "Für Elise Fury",
      composer: "Ludwig van Beethoven",
      credit: "Beethoven (public domain), arranged by Illicit Arcade",
      work: "Bagatelle No. 25 in A minor, WoO 59 – “Für Elise”",
      genre: "Gothic metal",
      year: 1810,
      tier: 3,
      hue: 330,
      bpm: 104,
      ts: 3,
      opens: [45],
      parts: {
        intro: { bars: 4, lead: "a3:8 e4 c5 | a3 e4 c5 | e3 b3 g#4 | e3 b3 g#4 | a3 e4 c5 | a3 e4 c5 | e3 b3 g#4 | e3 b3 e5:16 d#5", chords: "Am:4. Am E E Am Am E E", drums: "hats", bass: "hold" },
        a: { bars: 4, lead: theme(toRepeat), chords: chordsA, ...band },
        ab: { bars: 4, lead: theme(toEpisode), chords: chordsA, ...band, gtr: "sixeight" },
        ax: { bars: 4, lead: theme("a4:8 r:4"), chords: chordsA, ...band, gtr: "sixeight" },
        b: { bars: 2, lead: episode, chords: chordsB, ...band, gtr: "sixeight" },
        riff: { bars: 4, lead: riff("a2:8 r:8 e6:16 d#6"), chords: "Am:4. E Am E F E Am Am", drums: "six8drive", bass: "eighths", gtr: "chug" },
        riff2: { bars: 4, lead: riff("a2:8 r:8 e5:16 d#5"), chords: "Am:4. E Am E F E Am Am", drums: "six8drive", bass: "eighths", gtr: "chug" },
        solo: { bars: 6, lead: `${theme(tr(toEpisode, 12), 12)} | ${tr(episode, 12)}`, chords: `${chordsA} ${chordsB}`, drums: "six8drive", bass: "eighths", gtr: "chug" },
        high: { bars: 4, lead: theme("a5:8 r:8 e5:16 d#5", 12), chords: chordsA, drums: "six8drive", bass: "arp", gtr: "sixeight" },
        finale: {
          bars: 4,
          lead: "e5:16 d#5 e5 b4 d5 c5 | a3+a4:8 r:16 c4 e4 a4 | b3+b4:8 r:16 e4 g#4 b4 | c4+c5:8 r:16 e4 e5 d#5 | e5:16 d#5 e5 b4 d5 c5 | a3+a4:8 r:16 c4 e4 a4 | b3+b4:8 r:16 e4 c5 b4 | a3+a4:4.",
          chords: chordsA,
          drums: "six8drive",
          bass: "eighths",
          gtr: "sixeight",
        },
        outro: { bars: 2, lead: "a3+e4+a4:1.", chords: "Am:1.", drums: "half", bass: "hold", gtr: "hold" },
      },
      form: [
        ["Intro", "intro"],
        ["Theme", "a", { sp: [[0, 2]] }],
        ["Theme", "ab"],
        ["Episode", "b", { sp: [[0, 2]] }],
        ["Theme", "ax"],
        ["Riff", "riff", { sp: [[2, 2]] }],
        ["Solo", "solo", { sp: [[4, 2]] }],
        ["High theme", "high"],
        ["Theme", "ab", { drums: "six8drive", sp: [[0, 2]] }],
        ["Episode", "b"],
        ["Theme", "ax"],
        ["Riff", "riff2", { sp: [[0, 2]] }],
        ["Finale", "finale", { sp: [[2, 2]] }],
        ["Outro", "outro"],
      ],
    });
  }

  // Grieg, Peer Gynt: In the Hall of the Mountain King (B minor). The theme
  // repeats while the tempo climbs from 100 to 190 BPM.
  {
    const t3 = "b3:8 c#4 d4 e4 f#4 d4 f#4:4 | e#4:8 c#4 e#4:4 e4:8 c4 e4:4 | b3:8 c#4 d4 e4 f#4 d4 f#4 b4 | a4:8 f#4 d4 f#4 a4:2";
    const t4 = tr(t3, 12);
    const t2 = tr(t3, -12);
    const th = "b4:8 c#5 d5 e5 f#5 d5 b4+f#5:4 | e#5:8 c#5 a#4+e#5:4 e5:8 c5 a4+e5:4 | b4:8 c#5 d5 e5 f#5 d5 f#5 b5 | a5:8 f#5 d5 f#5 d5+a5:2";
    const ch = "Bm:1 C#:2 C:2 Bm:1 Bm:2 F#:2";
    const two = (a, b) => ({ lead: `${a} | ${b}`, chords: `${ch} ${ch}`, bars: 8 });
    add({
      id: "bi-mountain-king-mayhem",
      title: "Mountain King Mayhem",
      composer: "Edvard Grieg",
      credit: "Grieg (public domain), arranged by Illicit Arcade",
      work: "Peer Gynt, Op. 23 – “In the Hall of the Mountain King”",
      genre: "Speed metal",
      year: 1875,
      tier: 4,
      hue: 128,
      bpm: 100,
      opens: [47],
      parts: {
        lurk: { ...two(t2, t2), drums: "tribal", bass: "lead", sp: [[4, 4]] },
        creep: { ...two(t3, t3), drums: "half", bass: "lead", gtr: "stabs" },
        stomp: { ...two(t3, t4), drums: "rock", bass: "lead", gtr: "chug", sp: [[4, 4]] },
        march: { ...two(t4, th), drums: "rock", bass: "eighths", gtr: "chug", sp: [[4, 4]] },
        charge: { ...two(th, th), drums: "drive", bass: "eighths", gtr: "eighths" },
        gallop: { ...two(t4, t4), drums: "gallop", bass: "gallop", gtr: "gallop", sp: [[0, 4]] },
        frenzy: { ...two(th, th), drums: "double", bass: "eighths", gtr: "chug", sp: [[4, 4]] },
        finale: {
          bars: 8,
          lead: `${t4} | b4+f#5:4 r b4+f#5 r | f#4+c#5:4 r f#4+c#5 r | b4+f#5:8 b4+f#5 r:4 b4+f#5:8 b4+f#5 r:4 | b3+f#4+b4:1`,
          chords: `${ch} Bm:1 F#:1 Bm:1 Bm:1`,
          drums: "double",
          bass: "eighths",
          gtr: "chug",
          sp: [[4, 4]],
        },
        outro: { bars: 2, lead: "b3+f#4+b4:0.5", chords: "Bm:0.5", drums: "half", bass: "hold", gtr: "hold" },
      },
      form: [
        ["The Hall", "lurk", { bpm: 100 }],
        ["Footsteps", "creep", { bpm: 112 }],
        ["Stomp", "stomp", { bpm: 124 }],
        ["March", "march", { bpm: 136 }],
        ["Charge", "charge", { bpm: 150 }],
        ["Gallop", "gallop", { bpm: 164 }],
        ["Frenzy", "frenzy", { bpm: 178 }],
        ["Collapse", "finale", { bpm: 190 }],
        ["Outro", "outro"],
      ],
    });
  }

  // Bach (attr.), Toccata and Fugue in D minor: the opening toccata
  // gestures, then an original metal treatment over an organ pedal.
  {
    const riff = "a4:16 g4 a4:8 d4 a4 g4:16 f4 g4:8 d4 g4 | f4:16 e4 f4:8 d4 f4 e4:16 d4 c#4:8 a3 c#4 | a4:16 g4 a4:8 d4 a4 g4:16 f4 g4:8 d4 g4 | f4:16 e4 f4:8 d4 f4 e4:8 c#4 d4:4";
    const riffChords = "Dm:2 Gm Dm A Dm Gm Dm:2 A:4 Dm:4";
    const pedal =
      "d3:16 f4 d3 e4 d3 f4 d3 g4 d3 a4 d3 g4 d3 f4 d3 e4 | d3 g4 d3 f4 d3 g4 d3 a4 d3 a#4 d3 a4 d3 g4 d3 f4 | " +
      "d3 e4 d3 c#4 d3 e4 d3 f4 d3 g4 d3 f4 d3 e4 d3 c#4 | d3 f4 d3 a4 d3 d5 d3 a4 d3:4 d4+a4:4";
    add({
      id: "bi-toccata-in-distortion",
      title: "Toccata in Distortion",
      composer: "Johann Sebastian Bach (attributed)",
      credit: "Bach (public domain), arranged by Illicit Arcade",
      work: "Toccata and Fugue in D minor, BWV 565",
      genre: "Symphonic metal",
      year: 1704,
      tier: 5,
      hue: 275,
      bpm: 80,
      opens: [50],
      tone: "organ",
      parts: {
        opening: {
          bars: 12,
          bpm: 80,
          lead:
            "a5:32 g5 a5:4.. r:2 | g5:32 f5 e5 d5 c#5:4. d5:2 | r:1 | a4:32 g4 a4:4.. r:2 | e4:16 f4 c#4:8 d4:2. | r:1 | " +
            "a3:32 g3 a3:4.. r:2 | g3:32 f3 e3 d3 c#3:4. d3:2 | d3:1 | c#4:8 e4 g4 a#4 c#5 e5 g5 a#5 | c#5+e5+a#5:2 d5+f#5+a5:2 | d4+a4+d5:1",
          chords: "x:1 x Dm x x Dm x x Dm C#dim7 C#dim7:2 D:2 D:1",
          drums: "none",
          bass: "hold",
          pad: true,
          sp: [[9, 3]],
        },
        riff: { bars: 4, bpm: 140, lead: riff, chords: riffChords, drums: "drive", bass: "sixteenths", gtr: "chug" },
        riffHigh: { bars: 4, lead: tr(riff, 12), chords: riffChords, drums: "double", bass: "sixteenths", gtr: "chug", sp: [[0, 4]] },
        pedal: { bars: 4, lead: pedal, chords: "Dm:1 Gm A Dm", drums: "double", bass: "sixteenths", gtr: "chug" },
        chorale: {
          bars: 4,
          lead: "d4+a4+d5:2 a#3+f4+a#4 | g3+d4+g4 a3+e4+a4 | d4+a4+d5 f4+c5+f5 | e4+a4+c#5:2. d4+a4+d5:4",
          chords: "Dm:2 Bb Gm A Dm F A:2. Dm:4",
          drums: "half",
          bass: "hold",
          gtr: "hold",
          pad: true,
          sp: [[0, 4]],
        },
        solo: {
          bars: 4,
          lead: "c#5:16 e5 g5 a#5 c#6 a#5 g5 e5 c#5 e5 g5 a#5 c#6:4 | d5:16 f5 a5 d6 a5 f5 d5 f5 a5 d6 f6:8 e6 d6 | a#5:16 a5 g5 f5 e5 d5 c#5 d5 e5 f5 g5 a5 a#5 a5 g5 f5 | e5 f5 e5 d5 c#5 d5 e5 c#5 a4:2",
          chords: "A7:1 Dm Gm:2 A:2 A:1",
          drums: "double",
          bass: "eighths",
          gtr: "eighths",
          tap: true,
        },
        reprise: {
          bars: 4,
          lead: "a5:16 g5 a5:4. r:2 | g5:16 f5 e5 d5 c#5:2 d5:4 | a4:16 g4 a4:4. r:2 | e4:16 f4 c#4:8 d4:2.",
          chords: "A:1 A:2. Dm:4 A:1 Dm:1",
          drums: "drive",
          bass: "eighths",
          gtr: "hold",
          pad: true,
          sp: [[2, 2]],
        },
        outro: { bars: 2, lead: "d3+a3+d4:0.5", chords: "Dm:0.5", drums: "half", bass: "hold", gtr: "hold", pad: true },
      },
      form: [
        ["Toccata", "opening"],
        ["Riff", "riff"],
        ["Riff", "riffHigh"],
        ["Pedal point", "pedal", { sp: [[2, 2]] }],
        ["Pedal point", "pedal"],
        ["Chorale", "chorale"],
        ["Solo", "solo", { sp: [[2, 2]] }],
        ["Riff", "riff"],
        ["Pedal point", "pedal", { sp: [[0, 2]] }],
        ["Reprise", "reprise"],
        ["Outro", "outro"],
      ],
    });
  }

  // Beethoven, "Moonlight" Sonata, 3rd movement (C-sharp minor): rising
  // arpeggios that restart low every bar, capped by two chord stabs.
  {
    const shapes = {
      "C#m": [1, [0, 3, 7], 44],
      "G#7": [8, [0, 4, 7, 10], 44],
      "G#": [8, [0, 4, 7], 44],
      A: [9, [0, 4, 7], 45],
      "F#m": [6, [0, 3, 7], 42],
    };
    const tones = (name, from, count, dir = 1) => {
      const [rootPc, iv] = shapes[name];
      const out = [];
      for (let m = from; out.length < count; m += dir) if (iv.includes((((m - rootPc) % 12) + 12) % 12)) out.push(m);
      return out;
    };
    const stab = (name) => tones(name, 61, 3).map(pitchName).join("+");
    const rise = (name) => `r:16 ${tones(name, shapes[name][2], 11).map(pitchName).join(" ")} ${stab(name)}:8 ${stab(name)}`;
    const wave = (name) => {
      const down = tones(name, 85, 8, -1);
      const up = tones(name, down[down.length - 1] + 1, 8);
      return [...down, ...up].map((n, i) => pitchName(n) + (i ? "" : ":16")).join(" ");
    };
    const prog = ["C#m", "C#m", "G#7", "G#7", "A", "F#m", "G#", "G#"];
    const arps = (list) => list.map(rise).join(" | ");
    const progChords = "C#m:1 C#m G#7 G#7 A F#m G# G#";
    const theme = "g#4:4. a4:8 g#4:4 e4 | c#5:2 b4:4 g#4 | b#4:4. a#4:8 b#4:4 d#5 | f#5:2 d#5 | e5:4. d#5:8 c#5:4 a4 | c#5 a4 f#4 a4 | g#4 b#4 d#5 g#5 | g#5:1";
    add({
      id: "bi-moonlight-shred",
      title: "Moonlight Shred",
      composer: "Ludwig van Beethoven",
      credit: "Beethoven (public domain), arranged by Illicit Arcade",
      work: "Piano Sonata No. 14 in C-sharp minor, Op. 27 No. 2 – III. Presto agitato",
      genre: "Neo-classical shred",
      year: 1801,
      tier: 6,
      hue: 228,
      bpm: 132,
      parts: {
        intro: { bars: 4, lead: arps(prog.slice(0, 4)), chords: "C#m:1 C#m G#7 G#7", drums: "none", bass: "hold", tap: true, sp: [[2, 2]] },
        arpA: { bars: 8, lead: arps(prog), chords: progChords, drums: "rock", bass: "eighths", gtr: "push", tap: true },
        arpB: { bars: 8, lead: arps(prog), chords: progChords, drums: "double", bass: "eighths", gtr: "chug", tap: true, sp: [[4, 4]] },
        theme: { bars: 8, lead: theme, chords: progChords, drums: "rock", bass: "octaves", gtr: "hold", sp: [[4, 4]] },
        climax: { bars: 4, lead: ["C#m", "G#7", "A", "G#"].map(wave).join(" | "), chords: "C#m:1 G#7 A G#", drums: "double", bass: "sixteenths", gtr: "chug", tap: true, sp: [[0, 2]] },
        outro: { bars: 2, lead: "c#4+g#4+c#5:4 r c#4+g#4+c#5 r | c#3+g#3+c#4:1", chords: "C#m:1 C#m", drums: "half", bass: "hold", gtr: "hold" },
      },
      form: [
        ["Intro", "intro"],
        ["Presto", "arpA", { sp: [[6, 2]] }],
        ["Agitato", "arpB"],
        ["Theme", "theme"],
        ["Presto", "arpA"],
        ["Climax", "climax"],
        ["Theme", "theme", { drums: "drive", gtr: "eighths" }],
        ["Agitato", "arpB"],
        ["Climax", "climax"],
        ["Outro", "outro"],
      ],
    });
  }

  // Rimsky-Korsakov, The Tale of Tsar Saltan: Flight of the Bumblebee
  // (A minor): the falling chromatic opening and the buzzing theme.
  {
    const fall = "e6:16 d#6 d6 c#6 d6 c#6 c6 b5 c6 b5 a#5 a5 g#5 g5 f#5 f5";
    const buzz = "e4:16 d#4 d4 c#4 c4 f4 e4 d#4 e4 d#4 d4 c#4 c4 c#4 d4 d#4";
    const zig = "e4:16 d#4 d4 c#4 d4 c#4 c4 b3 c4 b3 a#3 a3 g#3 g3 f#3 f3";
    const climb = "e3:16 f3 f#3 g3 g#3 a3 a#3 b3 c4 c#4 d4 d#4 e4 f4 e4 d#4";
    const back = "a4:16 g#4 g4 f#4 f4 e4 d#4 d4 c#4 c4 b3 a#3 b3 c4 d4 d#4";
    const theme = [buzz, buzz, zig, climb, tr(buzz, 5), tr(buzz, 5), tr(zig, 5), back].join(" | ");
    const themeChords = "Am:1 Am E E Dm Dm A E";
    const run =
      "e4:16 f4 f#4 g4 g#4 a4 a#4 b4 c5 c#5 d5 d#5 e5 f5 f#5 g5 | g#5 g5 f#5 f5 e5 d#5 d5 c#5 c5 b4 a#4 a4 g#4 g4 f#4 f4 | " +
      "e4 g#4 b4 e5 g#4 b4 e5 g#5 b4 e5 g#5 b5 e5 g#5 b5 e6 | d6 c6 b5 a5 g#5 a5 b5 c6 b5 a5 g#5 f5 e5:4";
    const chug = "(a3+e4:8 a3+e4 r:4 a3+e4:8 a3+e4 g3+d4 g3+d4 | f3+c4 f3+c4 r:4 e3+b3:8 e3+b3 e3+b3:4)*2";
    add({
      id: "bi-bumblebee-blitz",
      title: "Bumblebee Blitz",
      composer: "Nikolai Rimsky-Korsakov",
      credit: "Rimsky-Korsakov (public domain), arranged by Illicit Arcade",
      work: "The Tale of Tsar Saltan – “Flight of the Bumblebee”",
      genre: "Shred metal",
      year: 1900,
      tier: 7,
      hue: 48,
      bpm: 160,
      parts: {
        intro: { bars: 4, lead: `${fall} | ${tr(fall, -12)} | e3+b3:8 r e3+b3 r e3+b3:4 r | e3+b3+e4:8 r e3+b3+e4 r e3+b3+e4:2`, chords: "E:1 E E E", drums: "hats", bass: "hold", gtr: "stabs", sp: [[2, 2]] },
        swarm: { bars: 8, lead: theme, chords: themeChords, drums: "drive", bass: "eighths", gtr: "chug" },
        swarmHigh: { bars: 8, lead: tr(theme, 12), chords: themeChords, drums: "double", bass: "sixteenths", gtr: "chug", sp: [[4, 4]] },
        breakdown: { bars: 4, lead: chug, chords: "(Am:2 Am:4 G F:2 E)*2", drums: "half", bass: "quarters", gtr: "hold", sp: [[0, 2]] },
        solo: { bars: 8, lead: `${run} | ${run.split(" | ").slice(0, 2).join(" | ")} | ${buzz} | ${climb}`, chords: "E:1 E E E E E Am E", drums: "double", bass: "eighths", gtr: "eighths", tap: true, sp: [[2, 2]] },
        outro: { bars: 4, lead: `${fall} | ${tr(fall, -12)} | a3+e4+a4:8 r a3+e4+a4 r a3+e4+a4:2 | a2+e3+a3:1`, chords: "E:1 E Am Am", drums: "rock", bass: "eighths", gtr: "stabs", sp: [[2, 2]] },
      },
      form: [
        ["Intro", "intro"],
        ["Swarm", "swarm", { sp: [[0, 2]] }],
        ["High swarm", "swarmHigh"],
        ["Breakdown", "breakdown"],
        ["Solo", "solo"],
        ["Swarm", "swarm", { sp: [[4, 2]] }],
        ["Breakdown", "breakdown", { drums: "rock" }],
        ["High swarm", "swarmHigh"],
        ["Solo", "solo", { drums: "drive" }],
        ["Outro", "outro"],
      ],
    });
  }

  // ---------------------------------------------------------------------------
  const byId = new Map(SONGS.map((s) => [s.id, s]));
  const built = new Map();
  function load(id) {
    const def = byId.get(String(id || ""));
    if (!def) return null;
    if (!built.has(def.id)) {
      const { score, notes } = build(def);
      const chart = C.normalizeChart({
        title: def.title,
        artist: `${def.composer.replace(/ \(attributed\)$/, "")} · arr. ${ARRANGER}`,
        charter: ARRANGER,
        resolution: RES,
        offset: 0,
        tempos: score.tempos,
        ts: score.ts,
        sections: score.sections,
        audio: { builtin: def.id, name: def.title, duration: score.duration },
        tracks: { expert: { notes, sp: score.sp } },
      });
      const full = C.normalizeChart(C.fillDifficulties(chart));
      built.set(def.id, { def, score, chart: full, meta: describe(def, full, score) });
    }
    return built.get(def.id);
  }
  function describe(def, chart, score) {
    const summary = C.chartSummary(chart);
    const difficulties = {};
    for (const [diff, d] of Object.entries(summary.difficulties)) {
      const times = C.buildNotes(chart, diff).map((n) => n.time);
      let peak = 0;
      for (let a = 0, b = 0; b < times.length; b++) {
        while (times[b] - times[a] >= 2) a++;
        peak = Math.max(peak, b - a + 1);
      }
      const span = Math.max(1, d.end - d.start);
      difficulties[diff] = { notes: d.notes, nps: Math.round((d.notes / span) * 100) / 100, peakNps: peak / 2 };
    }
    return {
      id: def.id,
      title: def.title,
      artist: chart.artist,
      composer: def.composer,
      credit: def.credit,
      work: def.work,
      genre: def.genre,
      year: def.year,
      tier: def.tier,
      tierLabel: TIERS[def.tier],
      hue: def.hue,
      bpmMin: summary.bpmMin,
      bpmMax: summary.bpmMax,
      duration: Math.round(score.duration * 10) / 10,
      difficulties,
    };
  }
  const clone = (value) => JSON.parse(JSON.stringify(value));

  const api = {
    RES,
    ids: () => SONGS.map((s) => s.id),
    has: (id) => byId.has(String(id || "")),
    list: () => SONGS.map((s) => clone(load(s.id).meta)).sort((a, b) => a.tier - b.tier),
    meta: (id) => (load(id) ? clone(load(id).meta) : null),
    score: (id) => (load(id) ? clone(load(id).score) : null),
    chart: (id) => (load(id) ? clone(load(id).chart) : null),
    parseLine,
    parseChords,
    midi,
    transpose: tr,
  };
  root.RhythmSongs = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
