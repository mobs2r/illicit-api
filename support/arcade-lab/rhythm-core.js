// Riff Rush core: chart model, tempo math, scoring session, Clone Hero .chart
// import/export, difficulty reduction, onset-based drafting and the built-in
// demo song. No imports or exports so the same file loads as a browser module
// (side effect on globalThis) and as a CommonJS module on the server.
(function (root) {
  "use strict";
  const RES = 192;
  const OPEN = 5;
  const FLAG_FORCE = 1;
  const FLAG_TAP = 2;
  const DIFFICULTIES = ["expert", "hard", "medium", "easy"];
  const DOT_NAMES = { expert: "ExpertSingle", hard: "HardSingle", medium: "MediumSingle", easy: "EasySingle" };
  const LIMITS = { notes: 6000, tempos: 512, sections: 200, phrases: 400, duration: 1200, ticks: 192 * 4000 };
  // Looser caps for songs played straight from a local Clone Hero library;
  // they are never sent to the server, which keeps LIMITS.
  const LOCAL_LIMITS = { notes: 30000, tempos: 20000, sections: 1000, phrases: 2000, duration: 1200, ticks: 192 * 40000 };
  // .chart track names per part; "Single" is lead guitar.
  const DOT_PARTS = { guitar: "Single", coop: "DoubleGuitar", rhythm: "DoubleRhythm", bass: "DoubleBass", keys: "Keyboard" };
  const defaultHopo = (res) => Math.round((res * 65) / 192);
  const LIMITS_BASE = LIMITS;
  const WINDOW = 0.07;
  const PERFECT = 0.035;
  const fail = (message) => Object.assign(new Error(message), { status: 400 });
  // Built-in songs synthesized in the browser: the demo and the bi-* setlist.
  const BUILTIN = /^(?:demo|bi-[a-z0-9-]{3,40})$/;

  const int = (value, min, max, fallback = min) => {
    const n = Math.round(Number(value));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const num = (value, min, max, fallback = min) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const text = (value, max) =>
    String(value == null ? "" : value)
      .replace(/[\u0000-\u001f\u007f<>]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  const bits = (mask) => {
    let count = 0;
    for (let m = mask; m; m &= m - 1) count++;
    return count;
  };
  const highest = (mask) => (mask ? 31 - Math.clz32(mask) : -1);

  // Charts are stored in ticks so tempo edits keep notes on the grid.
  function normalizeChart(input, options = {}) {
    if (!input || typeof input !== "object") throw fail("Chart data is missing.");
    const LIMITS = options.limits ? { ...LIMITS_BASE, ...options.limits } : LIMITS_BASE;
    const resolution = int(input.resolution, 48, 960, RES);
    const maxTick = LIMITS.ticks * (resolution / RES);
    const tempos = (Array.isArray(input.tempos) ? input.tempos : [])
      .slice(0, LIMITS.tempos)
      .map((t) => ({ tick: int(t && t.tick, 0, maxTick), bpm: num(t && t.bpm, 20, 400, 120) }))
      .sort((a, b) => a.tick - b.tick)
      .filter((t, i, all) => i === 0 || t.tick !== all[i - 1].tick);
    if (!tempos.length || tempos[0].tick !== 0) tempos.unshift({ tick: 0, bpm: tempos[0] ? tempos[0].bpm : 120 });
    const ts = (Array.isArray(input.ts) ? input.ts : [])
      .slice(0, 128)
      .map((t) => ({ tick: int(t && t.tick, 0, maxTick), num: int(t && t.num, 1, 16, 4) }))
      .sort((a, b) => a.tick - b.tick);
    const sections = (Array.isArray(input.sections) ? input.sections : [])
      .slice(0, LIMITS.sections)
      .map((s) => ({ tick: int(s && s.tick, 0, maxTick), name: text(s && s.name, 40) }))
      .filter((s) => s.name)
      .sort((a, b) => a.tick - b.tick);
    const tracks = {};
    const source = input.tracks && typeof input.tracks === "object" ? input.tracks : {};
    for (const diff of DIFFICULTIES) {
      const track = source[diff];
      if (!track || !Array.isArray(track.notes) || !track.notes.length) continue;
      if (track.notes.length > LIMITS.notes) throw fail(`The ${diff} chart has more than ${LIMITS.notes} notes.`);
      const seen = new Set();
      const notes = [];
      for (const raw of track.notes) {
        if (!Array.isArray(raw)) continue;
        const tick = int(raw[0], 0, maxTick);
        const lane = int(raw[1], 0, OPEN);
        const key = tick * 8 + lane;
        if (seen.has(key)) continue;
        seen.add(key);
        notes.push([tick, lane, int(raw[2], 0, maxTick, 0), int(raw[3], 0, 3, 0)]);
      }
      notes.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const sp = (Array.isArray(track.sp) ? track.sp : [])
        .slice(0, LIMITS.phrases)
        .filter(Array.isArray)
        .map((p) => [int(p[0], 0, maxTick), int(p[1], 1, maxTick, resolution)])
        .sort((a, b) => a[0] - b[0]);
      if (notes.length) tracks[diff] = { notes, sp };
    }
    if (!Object.keys(tracks).length) throw fail("Add at least one note before saving.");
    const audio = input.audio && typeof input.audio === "object" ? input.audio : {};
    const chart = {
      v: 1,
      title: text(input.title, 80) || "Untitled",
      artist: text(input.artist, 80) || "Unknown artist",
      charter: text(input.charter, 40),
      resolution,
      offset: num(input.offset, -5, 30, 0),
      // Optional natural HOPO threshold in ticks (Clone Hero song.ini).
      ...(Number(input.hopoFrequency) > 0 ? { hopoFrequency: int(input.hopoFrequency, 1, resolution * 4) } : {}),
      tempos,
      ts,
      sections,
      audio: {
        sha256: /^[a-f0-9]{64}$/.test(String(audio.sha256 || "")) ? String(audio.sha256) : "",
        name: text(audio.name, 120),
        duration: num(audio.duration, 0, LIMITS.duration, 0),
        ...(BUILTIN.test(String(audio.builtin || "")) ? { builtin: String(audio.builtin) } : {}),
      },
      tracks,
    };
    const end = chartEnd(chart);
    if (end > LIMITS.duration) throw fail("Charts can be up to 20 minutes long.");
    return chart;
  }

  function tempoMap(chart) {
    const res = chart.resolution || RES;
    const map = [];
    let sec = Number(chart.offset) || 0;
    const tempos = chart.tempos && chart.tempos.length ? chart.tempos : [{ tick: 0, bpm: 120 }];
    for (let i = 0; i < tempos.length; i++) {
      const t = tempos[i];
      if (i > 0) {
        const prev = map[i - 1];
        sec = prev.sec + ((t.tick - prev.tick) / res) * (60 / prev.bpm);
      }
      map.push({ tick: t.tick, bpm: t.bpm, sec });
    }
    return { res, map };
  }
  function tickToSec(tm, tick) {
    const { res, map } = tm;
    let seg = map[0];
    for (let i = 1; i < map.length && map[i].tick <= tick; i++) seg = map[i];
    return seg.sec + ((tick - seg.tick) / res) * (60 / seg.bpm);
  }
  function secToTick(tm, sec) {
    const { res, map } = tm;
    let seg = map[0];
    for (let i = 1; i < map.length && map[i].sec <= sec; i++) seg = map[i];
    return seg.tick + ((sec - seg.sec) * seg.bpm * res) / 60;
  }
  function bpmAt(tm, tick) {
    let bpm = tm.map[0].bpm;
    for (const seg of tm.map) if (seg.tick <= tick) bpm = seg.bpm;
    return bpm;
  }
  function chartEnd(chart) {
    const tm = tempoMap(chart);
    let end = 0;
    for (const diff of Object.keys(chart.tracks || {}))
      for (const n of chart.tracks[diff].notes) end = Math.max(end, n[0] + n[2]);
    return tickToSec(tm, end);
  }

  // Playable notes are chords: every gem on a tick, with HOPO/tap state and
  // star power phrase membership resolved the way Clone Hero players expect.
  function buildNotes(chart, diff) {
    const track = chart.tracks && chart.tracks[diff];
    if (!track) return [];
    const tm = tempoMap(chart);
    const res = tm.res;
    const hopoGap = chart.hopoFrequency > 0 ? chart.hopoFrequency : defaultHopo(res);
    const out = [];
    for (const [tick, lane, len, flags] of track.notes) {
      let note = out[out.length - 1];
      if (!note || note.tick !== tick) {
        note = { tick, mask: 0, open: false, len: 0, flags: 0 };
        out.push(note);
      }
      if (lane === OPEN) note.open = true;
      else note.mask |= 1 << lane;
      note.len = Math.max(note.len, len);
      note.flags |= flags;
    }
    let prev = null;
    out.forEach((note, i) => {
      if (note.open) note.mask = 0;
      const single = note.open || bits(note.mask) === 1;
      let hopo = !!prev && single && note.tick - prev.tick <= hopoGap && (note.mask !== prev.mask || note.open !== prev.open);
      if (note.flags & FLAG_FORCE) hopo = !hopo;
      note.i = i;
      note.tap = !!(note.flags & FLAG_TAP);
      note.hopo = hopo && !note.tap;
      note.time = tickToSec(tm, note.tick);
      note.end = note.len > res / 4 ? tickToSec(tm, note.tick + note.len) : note.time;
      note.gems = note.open ? 1 : bits(note.mask);
      note.sp = -1;
      note.spLast = false;
      prev = note;
    });
    (track.sp || []).forEach(([start, len], phrase) => {
      let last = null;
      for (const note of out)
        if (note.tick >= start && note.tick < start + len) {
          note.sp = phrase;
          last = note;
        }
      if (last) last.spLast = true;
    });
    return out;
  }

  // Sets FLAG_FORCE so each tick in `wanted` (tick -> HOPO or not) ends up in
  // that state under the chart's own threshold. Other ticks keep their flags.
  function resolveForces(chart, diff, wanted) {
    const track = chart.tracks[diff];
    const sorted = track.notes.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const plain = { ...chart, tracks: { [diff]: { notes: sorted.map((n) => [n[0], n[1], n[2], n[3] & ~(FLAG_FORCE | FLAG_TAP)]), sp: [] } } };
    const natural = new Map(buildNotes(plain, diff).map((n) => [n.tick, n.hopo]));
    const notes = sorted.map((n) => {
      if (!wanted.has(n[0])) return n.slice();
      const flags = (n[3] & ~FLAG_FORCE) | (!!wanted.get(n[0]) !== natural.get(n[0]) ? FLAG_FORCE : 0);
      return [n[0], n[1], n[2], flags];
    });
    return { ...track, notes };
  }

  function scoreTotals(notes, tm) {
    let base = 0;
    let sustainBeats = 0;
    for (const n of notes) {
      base += 50 * n.gems;
      if (n.end > n.time) sustainBeats += n.len / tm.res;
    }
    base += Math.round(sustainBeats * 25);
    return { base, max: base * 8 + 1000, notes: notes.length };
  }
  function starsFor(score, base) {
    const ratio = base ? score / base : 0;
    return [0.1, 0.5, 1, 2, 2.8].reduce((stars, threshold) => (ratio >= threshold ? stars + 1 : stars), 0);
  }
  function chartSummary(chart) {
    const tm = tempoMap(chart);
    const difficulties = {};
    for (const diff of DIFFICULTIES) {
      const notes = buildNotes(chart, diff);
      if (!notes.length) continue;
      const totals = scoreTotals(notes, tm);
      const last = notes[notes.length - 1];
      difficulties[diff] = { notes: notes.length, base: totals.base, max: totals.max, end: Math.max(last.end, last.time), start: notes[0].time };
    }
    const bpms = chart.tempos.map((t) => t.bpm);
    return {
      title: chart.title,
      artist: chart.artist,
      charter: chart.charter,
      duration: Math.max(chart.audio.duration || 0, chartEnd(chart)),
      bpmMin: Math.min(...bpms),
      bpmMax: Math.max(...bpms),
      difficulties,
    };
  }

  // A scoring session is driven by the game loop: fret masks, strums, star
  // power and the current song time. It emits render events but draws nothing.
  class Session {
    constructor(chart, diff, options = {}) {
      this.tm = tempoMap(chart);
      this.notes = buildNotes(chart, diff);
      // All strums: every note must be strummed, no hammer-ons or taps.
      if (options.allStrum) for (const note of this.notes) note.hopo = note.tap = false;
      this.totals = scoreTotals(this.notes, this.tm);
      this.window = options.window || WINDOW;
      this.tapStyle = !!options.tapStyle;
      this.noFail = options.noFail !== false;
      this.score = 0;
      this.streak = 0;
      this.maxStreak = 0;
      this.hits = 0;
      this.misses = 0;
      this.perfects = 0;
      this.overstrums = 0;
      this.next = 0;
      this.frets = 0;
      this.whammy = 0;
      this.spEnergy = 0;
      this.spActive = false;
      this.spBroken = new Set();
      this.rock = 0.5;
      this.failed = false;
      this.holds = [];
      this.lastHopoHit = -1;
      this.events = [];
      this.time = -10;
      // Inputs can arrive slightly after the frame that passed them, so misses
      // are only settled once that late input could no longer count.
      this.grace = options.grace ?? 0.1;
    }
    get multiplier() {
      return Math.min(4, 1 + Math.floor(this.streak / 10)) * (this.spActive ? 2 : 1);
    }
    get accuracy() {
      const judged = this.hits + this.misses;
      return judged ? this.hits / judged : 1;
    }
    get stars() {
      return starsFor(this.score, this.totals.base);
    }
    get done() {
      return this.failed || (this.next >= this.notes.length && !this.holds.length);
    }
    matches(note, mask) {
      if (note.open) return mask === 0;
      if (note.gems > 1) return mask === note.mask;
      // Anchoring: lower frets may stay held under a single note.
      return highest(mask) === highest(note.mask);
    }
    candidate(t) {
      for (let i = this.next; i < this.notes.length; i++) {
        const note = this.notes[i];
        if (note.hit || note.missed) continue;
        if (note.time - t > this.window) return null;
        if (t - note.time <= this.window) return note;
      }
      return null;
    }
    strum(t) {
      if (this.failed) return;
      if (this.lastHopoHit >= 0 && t - this.lastHopoHit < 0.06) {
        this.lastHopoHit = -1;
        return;
      }
      const note = this.candidate(t);
      if (note && this.matches(note, this.frets)) return this.hit(note, t, "strum");
      this.overstrums++;
      this.breakStreak(t, "over", note ? note.mask : this.frets);
      this.adjustRock(-0.03);
    }
    setFrets(mask, t) {
      const pressed = mask & ~this.frets;
      this.frets = mask;
      if (this.failed) return;
      if (this.tapStyle && !pressed) return;
      const note = this.candidate(t);
      if (!note || !this.matches(note, mask)) return;
      const chained = this.streak > 0 || note.i === 0 || (this.notes[note.i - 1] && this.notes[note.i - 1].hit);
      if (this.tapStyle || note.tap || (note.hopo && chained)) {
        this.hit(note, t, "hopo");
        this.lastHopoHit = t;
      }
    }
    activateStarPower(t) {
      if (this.spActive || this.spEnergy < 0.5 || this.failed) return false;
      this.spActive = true;
      this.events.push({ type: "spon", t });
      return true;
    }
    hit(note, t, via) {
      note.hit = true;
      note.hitAt = t;
      this.hits++;
      this.streak++;
      this.maxStreak = Math.max(this.maxStreak, this.streak);
      const perfect = Math.abs(t - note.time) <= PERFECT;
      if (perfect) this.perfects++;
      this.score += 50 * note.gems * this.multiplier;
      this.adjustRock(this.spActive ? 0.04 : 0.025);
      if (note.end > note.time) this.holds.push({ note, tick: note.tick, mask: note.open ? 0 : note.mask });
      this.events.push({ type: "hit", t, mask: note.mask, open: note.open, perfect, via, note });
      if (this.streak % 50 === 0) this.events.push({ type: "milestone", t, streak: this.streak });
      if (this.streak === 10 || this.streak === 20 || this.streak === 30) this.events.push({ type: "mult", t, value: this.multiplier });
      if (note.spLast && !this.spBroken.has(note.sp)) {
        const ready = this.spEnergy < 0.5;
        this.spEnergy = Math.min(1, this.spEnergy + 0.25);
        this.events.push({ type: "spphrase", t });
        if (ready && this.spEnergy >= 0.5) this.events.push({ type: "spready", t });
      }
      this.advance();
    }
    breakStreak(t, type, mask) {
      if (this.streak >= 10) this.events.push({ type: "break", t, streak: this.streak });
      this.streak = 0;
      this.events.push({ type, t, mask });
    }
    adjustRock(delta) {
      this.rock = Math.max(0, Math.min(1, this.rock + delta));
      if (this.rock <= 0 && !this.noFail && !this.failed) {
        this.failed = true;
        this.events.push({ type: "fail", t: this.time });
      }
    }
    advance() {
      while (this.next < this.notes.length && (this.notes[this.next].hit || this.notes[this.next].missed)) this.next++;
    }
    update(t, whammy = 0) {
      const dt = Math.max(0, Math.min(0.25, t - this.time));
      this.time = t;
      this.whammy = whammy;
      if (this.failed) return;
      for (let i = this.next; i < this.notes.length; i++) {
        const note = this.notes[i];
        if (note.time + this.window + this.grace >= t) break;
        if (note.hit || note.missed) continue;
        note.missed = true;
        this.misses++;
        if (note.sp >= 0) this.spBroken.add(note.sp);
        this.breakStreak(t, "miss", note.mask);
        this.adjustRock(-0.06);
      }
      this.advance();
      const nowTick = secToTick(this.tm, t);
      this.holds = this.holds.filter((hold) => {
        const note = hold.note;
        const held = note.open ? true : note.gems > 1 ? (this.frets & note.mask) === note.mask : highest(this.frets) === highest(note.mask);
        const endTick = note.tick + note.len;
        const upto = Math.min(nowTick, endTick);
        if (upto > hold.tick) {
          const beats = (upto - hold.tick) / this.tm.res;
          if (held) {
            this.score += beats * 25 * this.multiplier;
            if (note.sp >= 0 && whammy > 0.2 && !this.spBroken.has(note.sp)) this.spEnergy = Math.min(1, this.spEnergy + beats * 0.02 * whammy);
          }
          hold.tick = upto;
        }
        if (!held) {
          this.events.push({ type: "release", t, mask: note.mask });
          return false;
        }
        return nowTick < endTick;
      });
      this.score = Math.round(this.score * 1000) / 1000;
      if (this.spActive) {
        // A full meter lasts 32 beats at the current tempo, like the classics.
        const beatsPerSecond = bpmAt(this.tm, nowTick) / 60;
        this.spEnergy -= (dt * beatsPerSecond) / 32;
        if (this.spEnergy <= 0) {
          this.spEnergy = 0;
          this.spActive = false;
          this.events.push({ type: "spoff", t });
        }
      }
    }
    result() {
      return {
        score: Math.round(this.score),
        hits: this.hits,
        misses: this.misses,
        total: this.notes.length,
        perfects: this.perfects,
        overstrums: this.overstrums,
        maxStreak: this.maxStreak,
        accuracy: this.notes.length ? this.hits / this.notes.length : 0,
        stars: this.stars,
        fullCombo: this.hits === this.notes.length && this.notes.length > 0,
        failed: this.failed,
      };
    }
  }

  // Song sections with their time ranges, for practice and the results
  // breakdown. A chart without sections is one "Full song" section.
  function sectionRanges(chart) {
    const tm = tempoMap(chart);
    const end = chartEnd(chart);
    const list = (chart.sections || []).filter((s) => s && s.name).slice().sort((a, b) => a.tick - b.tick);
    if (!list.length || list[0].tick > 0) list.unshift({ tick: 0, name: list.length ? "Intro" : "Full song" });
    return list.map((s, i) => {
      const nextTick = i + 1 < list.length ? list[i + 1].tick : Infinity;
      return { index: i, name: s.name, tick: s.tick, endTick: nextTick, start: tickToSec(tm, s.tick), end: nextTick === Infinity ? end : tickToSec(tm, nextTick) };
    }).filter((s, i, all) => s.end > s.start || i === all.length - 1);
  }

  // A copy of the chart keeping only notes and phrases in [fromTick, toTick).
  // Tempos are untouched, so note times stay where they are in the audio.
  function sliceChart(chart, fromTick, toTick) {
    const tracks = {};
    for (const [diff, track] of Object.entries(chart.tracks || {})) {
      const notes = track.notes.filter((n) => n[0] >= fromTick && n[0] < toTick).map((n) => [n[0], n[1], Math.min(n[2], Math.max(0, toTick - n[0])), n[3]]);
      if (notes.length) tracks[diff] = { notes, sp: (track.sp || []).filter((p) => p[0] < toTick && p[0] + p[1] > fromTick).map((p) => p.slice()) };
    }
    return { ...chart, tracks };
  }

  // Mirror: green and orange swap places (open notes stay open).
  function mirrorChart(chart) {
    const tracks = {};
    for (const [diff, track] of Object.entries(chart.tracks || {})) {
      tracks[diff] = { notes: track.notes.map((n) => [n[0], n[1] === OPEN ? OPEN : 4 - n[1], n[2], n[3]]), sp: (track.sp || []).map((p) => p.slice()) };
    }
    return { ...chart, tracks };
  }

  // After a run: hit timing (negative = early), per-section accuracy and the
  // weakest section, from the session's notes.
  function runBreakdown(session, chart, { binMs = 10, windowMs = Math.round((session.window || WINDOW) * 1000) } = {}) {
    const offsets = session.notes.filter((n) => n.hit && Number.isFinite(n.hitAt)).map((n) => (n.hitAt - n.time) * 1000);
    const bins = [];
    for (let from = -windowMs; from < windowMs; from += binMs) bins.push({ from, to: from + binMs, count: 0 });
    for (const ms of offsets) {
      const i = Math.min(bins.length - 1, Math.max(0, Math.floor((ms + windowMs) / binMs)));
      bins[i].count++;
    }
    const mean = offsets.length ? offsets.reduce((a, b) => a + b, 0) / offsets.length : 0;
    const sections = sectionRanges(chart).map((range) => {
      const notes = session.notes.filter((n) => n.tick >= range.tick && n.tick < range.endTick);
      return { name: range.name, index: range.index, tick: range.tick, endTick: range.endTick, start: range.start, end: range.end, total: notes.length, hits: notes.filter((n) => n.hit).length };
    }).filter((s) => s.total > 0);
    const weakest = sections.filter((s) => s.hits < s.total).sort((a, b) => a.hits / a.total - b.hits / b.total || b.total - a.total)[0] || null;
    return {
      bins,
      mean: Math.round(mean * 10) / 10,
      early: offsets.filter((ms) => ms < -PERFECT * 1000).length,
      late: offsets.filter((ms) => ms > PERFECT * 1000).length,
      onTime: offsets.filter((ms) => Math.abs(ms) <= PERFECT * 1000).length,
      sections,
      weakest,
    };
  }

  // Clone Hero .chart text format (sections of "tick = TYPE values").
  // options.part picks lead (default), coop, rhythm, bass or keys.
  function readDotSections(source) {
    const sections = {};
    let current = null;
    for (const rawLine of String(source || "").replace(/^﻿/, "").split(/\r?\n/)) {
      const line = rawLine.trim();
      const header = line.match(/^\[(.+)\]$/);
      if (header) {
        current = sections[header[1]] = sections[header[1]] || [];
        continue;
      }
      if (!current || !line || line === "{" || line === "}") continue;
      const eq = line.indexOf("=");
      if (eq > 0) current.push([line.slice(0, eq).trim(), line.slice(eq + 1).trim()]);
    }
    return sections;
  }
  const dotTrackName = (diff, part = "guitar") => diff[0].toUpperCase() + diff.slice(1) + DOT_PARTS[part];
  function parseDotChart(source, options = {}) {
    const part = options.part || "guitar";
    if (!DOT_PARTS[part]) throw fail("Unknown part.");
    const sections = readDotSections(source);
    const song = Object.fromEntries((sections.Song || []).map(([k, v]) => [k, v.replace(/^"|"$/g, "")]));
    const resolution = int(song.Resolution, 48, 960, RES);
    // Out-of-range resolutions are rescaled rather than clamped.
    const raw = Number(song.Resolution) > 0 ? Number(song.Resolution) : resolution;
    const scale = resolution / raw;
    const at = (value) => Math.round(int(value, 0, 1e9) * scale);
    const tempos = [];
    const ts = [];
    for (const [key, value] of sections.SyncTrack || []) {
      const [type, a] = value.split(/\s+/);
      if (type === "B") tempos.push({ tick: at(key), bpm: Number(a) / 1000 });
      if (type === "TS") ts.push({ tick: at(key), num: int(a, 1, 16, 4) });
    }
    const sectionList = [];
    for (const [key, value] of sections.Events || []) {
      const match = value.match(/^E\s+"?section\s+([^"]+)"?/i);
      if (match) sectionList.push({ tick: at(key), name: match[1].replace(/_/g, " ") });
    }
    const tracks = {};
    for (const diff of DIFFICULTIES) {
      const lines = sections[dotTrackName(diff, part)];
      if (!lines) continue;
      const byTick = new Map();
      const sp = [];
      for (const [key, value] of lines) {
        const tick = at(key);
        const [type, a, b] = value.split(/\s+/);
        if (type === "S" && a === "2") sp.push([tick, Math.max(1, Math.round(int(b, 1, 1e9, raw) * scale))]);
        if (type !== "N") continue;
        const code = Number(a);
        const len = Math.round(int(b, 0, 1e9, 0) * scale);
        if (!byTick.has(tick)) byTick.set(tick, { lanes: [], flags: 0 });
        const entry = byTick.get(tick);
        if (code >= 0 && code <= 4) entry.lanes.push([code, len]);
        else if (code === 7) entry.lanes.push([OPEN, len]);
        else if (code === 5) entry.flags |= FLAG_FORCE;
        else if (code === 6) entry.flags |= FLAG_TAP;
      }
      const notes = [];
      for (const [tick, entry] of byTick) for (const [lane, len] of entry.lanes) notes.push([tick, lane, len, entry.flags]);
      if (notes.length) tracks[diff] = { notes, sp };
    }
    return normalizeChart(
      {
        title: song.Name,
        artist: song.Artist,
        charter: song.Charter,
        resolution,
        offset: Number(song.Offset) || 0,
        tempos,
        ts,
        sections: sectionList,
        audio: { name: song.MusicStream || "" },
        tracks,
      },
      options,
    );
  }
  // Which parts and difficulties a .chart file has.
  function dotChartParts(source) {
    const sections = readDotSections(source);
    const out = [];
    for (const part of Object.keys(DOT_PARTS)) {
      const difficulties = DIFFICULTIES.filter((diff) => (sections[dotTrackName(diff, part)] || []).some(([, v]) => /^N\s+[0-47]\b/.test(v)));
      if (difficulties.length) out.push({ part, difficulties });
    }
    return out;
  }
  function toDotChart(chart) {
    const q = (value) => '"' + String(value || "").replace(/"/g, "'") + '"';
    const lines = ["[Song]", "{"];
    lines.push(`  Name = ${q(chart.title)}`, `  Artist = ${q(chart.artist)}`, `  Charter = ${q(chart.charter)}`);
    lines.push(`  Offset = ${Number(chart.offset) || 0}`, `  Resolution = ${chart.resolution}`, `  Player2 = bass`, `  Difficulty = 0`);
    lines.push(`  MusicStream = ${q(chart.audio && chart.audio.name ? chart.audio.name : "song.ogg")}`, "}", "[SyncTrack]", "{");
    const sync = [];
    for (const t of chart.ts && chart.ts.length ? chart.ts : [{ tick: 0, num: 4 }]) sync.push([t.tick, 0, `TS ${t.num}`]);
    for (const t of chart.tempos) sync.push([t.tick, 1, `B ${Math.round(t.bpm * 1000)}`]);
    sync.sort((a, b) => a[0] - b[0] || a[1] - b[1]).forEach(([tick, , value]) => lines.push(`  ${tick} = ${value}`));
    lines.push("}", "[Events]", "{");
    for (const s of chart.sections || []) lines.push(`  ${s.tick} = E "section ${s.name}"`);
    lines.push("}");
    // .chart has no HOPO threshold, so a custom one is baked into force flags.
    const custom = chart.hopoFrequency > 0 && chart.hopoFrequency !== defaultHopo(chart.resolution);
    for (const diff of DIFFICULTIES) {
      let track = chart.tracks[diff];
      if (!track) continue;
      if (custom) {
        const wanted = new Map(buildNotes(chart, diff).filter((n) => !n.tap).map((n) => [n.tick, n.hopo]));
        track = resolveForces({ ...chart, hopoFrequency: 0 }, diff, wanted);
      }
      const rows = [];
      const flagged = new Map();
      for (const [tick, lane, len, flags] of track.notes) {
        rows.push([tick, 0, `N ${lane === OPEN ? 7 : lane} ${len}`]);
        flagged.set(tick, (flagged.get(tick) || 0) | flags);
      }
      for (const [tick, flags] of flagged) {
        if (flags & FLAG_FORCE) rows.push([tick, 1, "N 5 0"]);
        if (flags & FLAG_TAP) rows.push([tick, 1, "N 6 0"]);
      }
      for (const [tick, len] of track.sp || []) rows.push([tick, 2, `S 2 ${len}`]);
      rows.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2]));
      lines.push(`[${DOT_NAMES[diff]}]`, "{", ...rows.map(([tick, , value]) => `  ${tick} = ${value}`), "}");
    }
    return lines.join("\r\n") + "\r\n";
  }

  // Lower difficulties thin the grid, cap chord size and fold lanes inward.
  function reduceTrack(track, res, level) {
    const rules = {
      hard: { gap: res / 3, chord: 2, fold: (l) => l },
      medium: { gap: (res * 2) / 3, chord: 2, fold: (l) => (l === 4 ? 3 : l) },
      easy: { gap: res * 1.5, chord: 1, fold: (l) => Math.round((l * 2) / 4) },
    }[level];
    if (!rules) return track;
    const groups = new Map();
    for (const n of track.notes) {
      if (!groups.has(n[0])) groups.set(n[0], []);
      groups.get(n[0]).push(n);
    }
    const notes = [];
    let last = -Infinity;
    for (const [tick, group] of [...groups].sort((a, b) => a[0] - b[0])) {
      if (tick - last < rules.gap - 0.5) continue;
      last = tick;
      const open = group.find((n) => n[1] === OPEN);
      if (open) {
        notes.push([tick, OPEN, open[2], 0]);
        continue;
      }
      const lanes = [...new Set(group.map((n) => rules.fold(n[1])))].sort((a, b) => a - b);
      const keep = rules.chord === 1 ? [lanes[lanes.length - 1]] : lanes.length > 2 ? [lanes[0], lanes[lanes.length - 1]] : lanes;
      const len = Math.max(...group.map((n) => n[2]));
      for (const lane of keep) notes.push([tick, lane, len >= rules.gap ? len : 0, 0]);
    }
    return { notes, sp: (track.sp || []).map((p) => p.slice()) };
  }
  // Contour mapping, shared by the song arranger (pitches) and the reducer
  // (lanes). Each value's target is its place inside a sliding window of its
  // phrase; a Viterbi pass then picks the lanes that stay closest to those
  // targets while every step keeps its direction and size, repeats stay put,
  // trills return to the same frets and different pitches avoid sharing a
  // lane in a row. Long runs zig-zag back the way charters chart scales.
  // Phrase breaks relax the rules so the next phrase can re-anchor.
  function contourLanes(values, lanes, opts = {}) {
    const n = values.length;
    if (!n) return [];
    const radius = opts.radius ?? 6;
    const minSpan = opts.minSpan ?? lanes - 1;
    const top = lanes - 1;
    const step = opts.step || ((d) => (d <= 2 ? 1 : d <= 5 ? 2 : d <= 9 ? 3 : 4));
    const leap = opts.leap || ((d) => (d >= 5 ? 2 : 1));
    const breaks = opts.breaks || [];
    const target = [];
    for (let i = 0, start = 0; i < n; i++) {
      if (breaks[i]) start = i;
      let end = i;
      while (end + 1 < n && end + 1 - i <= radius && !breaks[end + 1]) end++;
      let lo = Infinity;
      let hi = -Infinity;
      for (let j = Math.max(start, i - radius); j <= end; j++) {
        lo = Math.min(lo, values[j]);
        hi = Math.max(hi, values[j]);
      }
      const span = Math.max(hi - lo, minSpan, 1e-9);
      target.push(((values[i] - lo + (span - (hi - lo)) / 2) / span) * top);
    }
    const node = (i, b) => 1.5 * Math.abs(b - target[i]);
    const move = (i, a, b) => {
      const d = values[i] - values[i - 1];
      const size = Math.abs(b - a);
      if (breaks[i]) return d === 0 ? (size ? 10 : 0) : !size ? 4 : (b - a) * d < 0 ? 2 : 0;
      if (d === 0) return size ? 100 : 0;
      if (!size) return 80;
      if ((b - a) * d < 0) return (d > 0 ? a === top : a === 0) ? 30 + size : 40 + 2 * size;
      return 4 * Math.max(0, size - step(Math.abs(d))) + (size < leap(Math.abs(d)) ? 3 : 0);
    };
    const trill = (i, c, b) => (i >= 2 && !breaks[i] && !breaks[i - 1] && values[i] === values[i - 2] && c !== b ? 6 : 0);
    // State (a, b): lanes of notes i-1 and i.
    const L = lanes;
    let cost = new Float64Array(L * L).fill(Infinity);
    const back = [];
    if (n === 1) return [Math.round(Math.min(top, Math.max(0, target[0])))];
    for (let a = 0; a < L; a++) for (let b = 0; b < L; b++) cost[a * L + b] = node(0, a) + node(1, b) + move(1, a, b);
    for (let i = 2; i < n; i++) {
      const next = new Float64Array(L * L).fill(Infinity);
      const ptr = new Int8Array(L * L);
      for (let a = 0; a < L; a++)
        for (let b = 0; b < L; b++) {
          const base = node(i, b) + move(i, a, b);
          for (let c = 0; c < L; c++) {
            const value = cost[c * L + a] + base + trill(i, c, b);
            if (value < next[a * L + b]) {
              next[a * L + b] = value;
              ptr[a * L + b] = c;
            }
          }
        }
      back.push(ptr);
      cost = next;
    }
    let best = 0;
    for (let k = 1; k < L * L; k++) if (cost[k] < cost[best]) best = k;
    const out = new Array(n);
    out[n - 1] = best % L;
    out[n - 2] = Math.floor(best / L);
    for (let i = n - 1; i >= 2; i--) out[i - 2] = back[i - 2][out[i - 1] * L + out[i]];
    return out;
  }

  // Balanced reduction: notes are ranked by beat strength, length, chords,
  // contour peaks and phrase starts, then kept greedily under a minimum gap and
  // a notes-per-second ceiling (any 2 s window). Lanes are remapped by contour,
  // chords shrink, sustains never run into the next note, and every Overdrive
  // phrase keeps at least one note.
  const BALANCE = {
    hard: { lanes: 5, chord: 3, gap: 1 / 4, nps: 6, taps: true },
    medium: { lanes: 4, chord: 2, gap: 1 / 2, nps: 4, taps: false },
    easy: { lanes: 3, chord: 1, gap: 1, nps: 2.5, taps: false },
  };
  function balanceTrack(chart, level, from = "expert") {
    const rules = BALANCE[level];
    const source = chart.tracks && chart.tracks[from];
    if (!rules || !source) return source;
    const res = chart.resolution || RES;
    const tm = tempoMap(chart);
    const groups = [];
    for (const [tick, lane, len, flags] of [...source.notes].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
      let g = groups[groups.length - 1];
      if (!g || g.tick !== tick) groups.push((g = { tick, lanes: [], open: false, len: 0, flags: 0 }));
      if (lane === OPEN) g.open = true;
      else if (!g.lanes.includes(lane)) g.lanes.push(lane);
      g.len = Math.max(g.len, len);
      g.flags |= flags;
    }
    groups.forEach((g, i) => {
      g.time = tickToSec(tm, g.tick);
      g.rep = g.open && !g.lanes.length ? -1 : Math.max(...g.lanes);
      const beat = g.tick % (res * 2) === 0 ? 4 : g.tick % res === 0 ? 3 : g.tick % (res / 2) === 0 ? 2 : g.tick % (res / 4) === 0 ? 1 : 0.5;
      const prev = groups[i - 1];
      const next = groups[i + 1];
      const gapAfter = next ? next.tick - g.tick : res * 2;
      let p = beat + Math.min(2, gapAfter / res) + (g.len > res / 4 ? 2 : 0) + (g.lanes.length > 1 ? 1 : 0);
      if (!prev || g.tick - prev.tick >= res) p += 1.5;
      if (prev && next && g.rep >= 0 && ((g.rep > prev.rep && g.rep > next.rep) || (g.rep < prev.rep && g.rep < next.rep && prev.rep >= 0 && next.rep >= 0))) p += 1;
      g.priority = p;
    });
    const minGap = res * rules.gap - 0.5;
    const perWindow = Math.floor(rules.nps * 2 + 1e-9);
    // Kept notes stay sorted by tick, so the gap and the window are checked
    // against neighbours only.
    const kept = [];
    const place = (tick) => {
      let lo = 0;
      let hi = kept.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (kept[mid].tick < tick) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const fits = (g, at) => {
      if ((at > 0 && g.tick - kept[at - 1].tick < minGap) || (at < kept.length && kept[at].tick - g.tick < minGap)) return false;
      const near = [g.time];
      for (let j = at - 1; j >= 0 && g.time - kept[j].time < 2; j--) near.unshift(kept[j].time);
      for (let j = at; j < kept.length && kept[j].time - g.time < 2; j++) near.push(kept[j].time);
      for (let a = 0, b = 0; b < near.length; b++) {
        while (near[b] - near[a] >= 2) a++;
        if (b - a + 1 > perWindow) return false;
      }
      return true;
    };
    const take = (g) => {
      if (g.kept) return;
      const at = place(g.tick);
      if (!fits(g, at)) return;
      g.kept = true;
      kept.splice(at, 0, g);
    };
    const ranked = [...groups].sort((a, b) => b.priority - a.priority || a.tick - b.tick);
    for (const [start, len] of source.sp || []) {
      const best = ranked.find((g) => g.tick >= start && g.tick < start + len);
      if (best) take(best);
    }
    ranked.forEach(take);
    const chosen = groups.filter((g) => g.kept);
    const fretted = chosen.filter((g) => g.rep >= 0);
    const mapped =
      rules.lanes === 5
        ? fretted.map((g) => g.rep)
        : contourLanes(fretted.map((g) => g.rep), rules.lanes, {
            minSpan: 4,
            step: (d) => Math.max(1, Math.round((d * (rules.lanes - 1)) / 4)),
            leap: () => 1,
            breaks: fretted.map((g, i) => i > 0 && g.tick - fretted[i - 1].tick >= res * 2),
          });
    fretted.forEach((g, i) => (g.lane = mapped[i]));
    const notes = [];
    chosen.forEach((g, i) => {
      const next = chosen[i + 1];
      let len = g.len > res / 4 ? g.len : 0;
      if (len && next) len = Math.min(len, next.tick - g.tick - res / 8);
      if (len <= res / 4) len = 0;
      const prev = chosen[i - 1];
      const flags = rules.taps && g.flags & FLAG_TAP && prev && g.tick - prev.tick <= res / 4 ? FLAG_TAP : 0;
      if (g.rep < 0) return notes.push([g.tick, level === "easy" ? 0 : OPEN, len, flags]);
      let lanes;
      if (rules.chord === 1 || g.lanes.length === 1) lanes = [g.lane];
      else if (rules.lanes === 5) {
        const sorted = [...g.lanes].sort((a, b) => a - b);
        lanes = sorted.length > rules.chord ? [sorted[0], sorted[1], sorted[sorted.length - 1]].slice(0, rules.chord) : sorted;
      } else {
        const width = Math.max(...g.lanes) - Math.min(...g.lanes) >= 2 ? 2 : 1;
        const hi = Math.max(width, g.lane);
        lanes = [hi - width, hi];
      }
      for (const lane of lanes) notes.push([g.tick, lane, len, flags]);
    });
    return { notes, sp: (source.sp || []).map((p) => p.slice()) };
  }
  function fillDifficulties(chart, from = "expert") {
    const source = chart.tracks[from];
    if (!source) return chart;
    for (const diff of DIFFICULTIES.slice(DIFFICULTIES.indexOf(from) + 1)) chart.tracks[diff] = balanceTrack(chart, diff, from);
    return chart;
  }

  // Spectral-flux onset detection on a mono signal for auto-drafting charts.
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const angle = (-2 * Math.PI) / len;
      const wr = Math.cos(angle);
      const wi = Math.sin(angle);
      for (let i = 0; i < n; i += len) {
        let cr = 1;
        let ci = 0;
        for (let j = 0; j < len / 2; j++) {
          const a = i + j;
          const b = a + len / 2;
          const tr = re[b] * cr - im[b] * ci;
          const ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
          const next = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = next;
        }
      }
    }
  }
  function detectOnsets(samples, sampleRate) {
    const step = Math.max(1, Math.round(sampleRate / 11025));
    const rate = sampleRate / step;
    const length = Math.floor(samples.length / step);
    const mono = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      let sum = 0;
      for (let k = 0; k < step; k++) sum += samples[i * step + k] || 0;
      mono[i] = sum / step;
    }
    const size = 512;
    const hop = 256;
    const half = size / 2;
    const frames = Math.max(0, Math.floor((length - size) / hop));
    const flux = new Float32Array(frames);
    const centroid = new Float32Array(frames);
    let prev = new Float32Array(half);
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    const windowFn = new Float64Array(size).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
    for (let f = 0; f < frames; f++) {
      for (let i = 0; i < size; i++) {
        re[i] = mono[f * hop + i] * windowFn[i];
        im[i] = 0;
      }
      fft(re, im);
      const mags = new Float32Array(half);
      let total = 0;
      let weighted = 0;
      let diff = 0;
      for (let b = 1; b < half; b++) {
        const mag = Math.log1p(Math.hypot(re[b], im[b]) * 10);
        mags[b] = mag;
        total += mag;
        weighted += mag * b;
        const rise = mag - prev[b];
        if (rise > 0) diff += rise;
      }
      flux[f] = diff;
      centroid[f] = total ? weighted / total / half : 0;
      prev = mags;
    }
    const frameTime = hop / rate;
    const onsets = [];
    const span = 8;
    let lastTime = -1;
    for (let f = 1; f < frames - 1; f++) {
      let mean = 0;
      let count = 0;
      for (let k = Math.max(0, f - span); k <= Math.min(frames - 1, f + span); k++) {
        mean += flux[k];
        count++;
      }
      mean /= count;
      const time = (f * hop + size / 2) / rate;
      if (flux[f] > mean * 1.35 + 0.5 && flux[f] >= flux[f - 1] && flux[f] > flux[f + 1] && time - lastTime > 0.07) {
        onsets.push({ time, strength: flux[f], centroid: centroid[f] });
        lastTime = time;
      }
    }
    return { onsets, envelope: flux, frameTime };
  }
  function estimateTempo(analysis) {
    const { envelope, frameTime, onsets } = analysis;
    if (!envelope.length) return { bpm: 120, offset: 0 };
    let best = { bpm: 120, value: -Infinity };
    for (let bpm = 70; bpm <= 190; bpm += 0.5) {
      const lag = 60 / bpm / frameTime;
      let value = 0;
      for (let i = 0; i + lag * 2 < envelope.length; i += 2) {
        const j = Math.round(i + lag);
        const k = Math.round(i + lag * 2);
        value += envelope[i] * (envelope[j] + 0.5 * envelope[k]);
      }
      value /= 1 + Math.abs(bpm - 125) / 300;
      if (value > best.value) best = { bpm, value };
    }
    const beat = 60 / best.bpm;
    let offset = 0;
    let top = -Infinity;
    for (let phase = 0; phase < beat; phase += 0.01) {
      let value = 0;
      for (const o of onsets) {
        const d = Math.abs(((o.time - phase) / beat) % 1);
        if (Math.min(d, 1 - d) < 0.06) value += o.strength;
      }
      if (value > top) {
        top = value;
        offset = phase;
      }
    }
    return { bpm: best.bpm, offset: Math.round(offset * 1000) / 1000 };
  }
  function draftFromOnsets(onsets, { bpm, offset = 0, resolution = RES, snap = 2 }) {
    if (!onsets.length) return [];
    const sorted = onsets.map((o) => o.centroid).sort((a, b) => a - b);
    const cut = [0.2, 0.4, 0.6, 0.8].map((p) => sorted[Math.floor(p * (sorted.length - 1))]);
    const grid = resolution / snap;
    const notes = [];
    const used = new Set();
    let lastLane = -1;
    for (const o of onsets) {
      const tick = Math.round(((o.time - offset) * bpm * resolution) / 60 / grid) * grid;
      if (tick < 0 || used.has(tick)) continue;
      used.add(tick);
      let lane = cut.filter((c) => o.centroid > c).length;
      if (lane === lastLane && notes.length && tick - notes[notes.length - 1][0] <= grid) lane = (lane + (lane < 4 ? 1 : -1)) % 5;
      lastLane = lane;
      notes.push([tick, lane, 0, 0]);
    }
    return notes;
  }

  // The built-in demo is generated from this score so audio and chart agree.
  function demoSong() {
    const bpm = 140;
    const res = RES;
    const beat = res;
    const bar = beat * 4;
    const lead = [];
    const add = (barIndex, beatPos, lanes, lenBeats = 0) =>
      lead.push({ tick: Math.round(barIndex * bar + beatPos * beat), lanes: [].concat(lanes), len: Math.round(lenBeats * beat) });
    const progression = [0, 3, 4, 0];
    for (let b = 1; b <= 4; b++) {
      const root = progression[(b - 1) % 4];
      add(b, 0, [root, Math.min(4, root + 2)], 1.5);
      add(b, 2, [root, Math.min(4, root + 2)], 0);
      add(b, 3, [root, Math.min(4, root + 2)], 0.75);
    }
    const riffs = [
      [0, 0, 1, 0, 2, 0, 1, 0],
      [0, 0, 1, 0, 3, 2, 1, 2],
      [3, 3, 2, 3, 4, 3, 2, 1],
      [0, 1, 2, 1, 0, 1, 2, 3],
    ];
    for (let b = 5; b <= 12; b++) {
      const riff = riffs[(b - 5) % 4];
      riff.forEach((lane, i) => add(b, i / 2, lane));
    }
    const chorus = [
      [0, 2, 1], [1, 3, 0.5], [1.5, 4, 1.5], [3, 3, 0.75],
      [4, 2, 1], [5, 1, 0.5], [5.5, 2, 0.5], [6, 0, 1.75],
      [8, 2, 1], [9, 3, 0.5], [9.5, 4, 1.5], [11, 3, 0.5], [11.5, 4, 0],
      [12, 4, 1], [13, 3, 0.5], [13.5, 2, 0.5], [14, [0, 2], 1.75],
    ];
    for (const half of [0, 16]) for (const [pos, lanes, len] of chorus) add(13 + Math.floor((half + pos) / 4), (half + pos) % 4, lanes, len);
    const runs = [
      [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 4, 3],
      [2, 3, 4, 3, 2, 1, 2, 1, 0, 1, 0, 1, 2, 3, 2, 1],
      [4, 3, 2, 1, 0, 1, 2, 1, 2, 3, 4, 3, 4, 3, 2, 3],
      [0, 2, 1, 3, 2, 4, 3, 4, 2, 4, 3, 1, 2, 0, 1, 0],
    ];
    for (let b = 21; b <= 28; b++) {
      const run = runs[(b - 21) % 4];
      if ((b - 21) % 2 === 1) run.slice(0, 8).forEach((lane, i) => add(b, i / 4, lane)), add(b, 2, run[8], 1.5);
      else run.forEach((lane, i) => add(b, i / 4, lane));
    }
    const outro = [[0, 2], [1, 3], [2, 4], [0, 4]];
    for (let b = 29; b <= 32; b++) {
      const [a, c] = outro[b - 29];
      add(b, 0, [a, c], b === 32 ? 3.5 : 1.5);
      if (b < 32) add(b, 2, [a, c], 1.5);
    }
    lead.sort((a, b) => a.tick - b.tick);
    const sp = [
      [13 * bar, 2 * bar],
      [21 * bar, 2 * bar],
      [25 * bar, 2 * bar],
      [32 * bar, bar],
    ];
    const sections = [
      { tick: 0, name: "Count-in" },
      { tick: bar, name: "Intro" },
      { tick: 5 * bar, name: "Verse" },
      { tick: 13 * bar, name: "Chorus" },
      { tick: 21 * bar, name: "Solo" },
      { tick: 29 * bar, name: "Outro" },
    ];
    return { bpm, res, bars: 34, progression, lead, sp, sections };
  }
  function demoChart(product) {
    const song = demoSong();
    const notes = [];
    for (const n of song.lead) for (const lane of n.lanes) notes.push([n.tick, lane, n.len, 0]);
    const chart = {
      title: product === "atlantis" ? "Tidal Overdrive" : "Neon Overdrive",
      artist: "Illicit Arcade",
      charter: "Illicit Arcade",
      resolution: song.res,
      offset: 0,
      tempos: [{ tick: 0, bpm: song.bpm }],
      ts: [{ tick: 0, num: 4 }],
      sections: song.sections,
      audio: { builtin: "demo", name: "Built-in demo", duration: (song.bars * 4 * 60) / song.bpm },
      tracks: { expert: { notes, sp: song.sp } },
    };
    return normalizeChart(fillDifficulties(normalizeChart(chart)));
  }

  const api = {
    RES, OPEN, FLAG_FORCE, FLAG_TAP, DIFFICULTIES, WINDOW, PERFECT, LIMITS, LOCAL_LIMITS, DOT_PARTS,
    sectionRanges, sliceChart, mirrorChart, runBreakdown,
    normalizeChart, tempoMap, tickToSec, secToTick, bpmAt, chartEnd, buildNotes, scoreTotals, starsFor, chartSummary,
    Session, parseDotChart, dotChartParts, toDotChart, resolveForces, defaultHopo, reduceTrack, fillDifficulties,
    contourLanes, balanceTrack, BALANCE, BUILTIN,
    detectOnsets, estimateTempo, draftFromOnsets, demoSong, demoChart, bits, highest,
  };
  root.RhythmCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
