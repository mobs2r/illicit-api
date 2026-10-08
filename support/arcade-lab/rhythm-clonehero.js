// Riff Rush Clone Hero compatibility: MIDI charts, song.ini, .sng packages,
// song folder discovery and a STORE-only zip writer. Pure functions with no
// DOM access, loaded like rhythm-core.js (browser global and CommonJS).
(function (root) {
  "use strict";
  const C = root.RhythmCore || (typeof require === "function" ? require("./rhythm-core.js") : null);
  if (!C) throw new Error("Load rhythm-core.js before rhythm-clonehero.js.");
  const { OPEN, FLAG_TAP, DIFFICULTIES, LOCAL_LIMITS } = C;
  const PARTS = ["guitar", "coop", "rhythm", "bass", "keys"];
  const MIDI_TRACKS = {
    guitar: ["PART GUITAR", "T1 GEMS"],
    coop: ["PART GUITAR COOP"],
    rhythm: ["PART RHYTHM"],
    bass: ["PART BASS"],
    keys: ["PART KEYS"],
  };
  const MIDI_BASE = { expert: 96, hard: 84, medium: 72, easy: 60 };
  const SYSEX_DIFF = { 0: "easy", 1: "medium", 2: "hard", 3: "expert" };
  const NOTE_TAP = 104;
  const NOTE_SP = 116;
  const NOTE_SP_OLD = 103;
  const fail = (message) => Object.assign(new Error(message), { status: 400 });
  const utf8 = (bytes) => new TextDecoder("utf-8").decode(bytes);
  const bytesOf = (data) => {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (typeof data === "string") return new TextEncoder().encode(data);
    throw fail("Expected file bytes.");
  };
  const isMidi = (data) => {
    if (typeof data === "string") return false;
    const b = bytesOf(data);
    return b[0] === 0x4d && b[1] === 0x54 && b[2] === 0x68 && b[3] === 0x64;
  };

  // ------------------------------------------------------------ MIDI reader
  // Standard MIDI File to tracks of { name, notes: [{pitch,start,end,vel}],
  // texts: [{tick,text}], sysex: [{tick,data}], tempos, ts }.
  function readMidi(input) {
    const b = bytesOf(input);
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const tag = (at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
    if (b.length < 14 || tag(0) !== "MThd") throw fail("That is not a MIDI file.");
    const headerLen = view.getUint32(4);
    const format = view.getUint16(8);
    const count = view.getUint16(10);
    const division = view.getUint16(12);
    if (division & 0x8000) throw fail("SMPTE-timed MIDI files are not supported.");
    if (!division) throw fail("The MIDI file has no timing.");
    const tracks = [];
    let pos = 8 + headerLen;
    while (pos + 8 <= b.length && tracks.length < Math.max(count, 1) + 64) {
      const id = tag(pos);
      const len = view.getUint32(pos + 4);
      const start = pos + 8;
      const end = Math.min(b.length, start + len);
      if (id === "MTrk") tracks.push(readTrack(b, start, end));
      pos = start + len;
    }
    return { format, division, tracks };
  }
  function readTrack(b, start, end) {
    let p = start;
    const varlen = () => {
      let value = 0;
      for (let i = 0; i < 4 && p < end; i++) {
        const byte = b[p++];
        value = value * 128 + (byte & 0x7f);
        if (!(byte & 0x80)) break;
      }
      return value;
    };
    const track = { name: "", notes: [], texts: [], sysex: [], tempos: [], ts: [] };
    const raw = [];
    let tick = 0;
    let status = 0;
    let order = 0;
    while (p < end) {
      tick += varlen();
      if (p >= end) break;
      let s = b[p];
      if (s >= 0x80) p++;
      else if (status) s = status;
      else break; // data byte with no running status: corrupt track
      if (s === 0xff) {
        const type = b[p++];
        const len = varlen();
        const data = b.subarray(p, Math.min(end, p + len));
        p += len;
        if (type === 0x2f) break;
        if (type === 0x03 && !track.name) track.name = utf8(data).trim();
        else if (type >= 0x01 && type <= 0x07) track.texts.push({ tick, text: utf8(data).trim(), type });
        else if (type === 0x51 && data.length >= 3) track.tempos.push({ tick, uspq: (data[0] << 16) | (data[1] << 8) | data[2] });
        else if (type === 0x58 && data.length >= 1) track.ts.push({ tick, num: data[0], den: 2 ** (data[1] || 2) });
        continue;
      }
      if (s === 0xf0 || s === 0xf7) {
        const len = varlen();
        track.sysex.push({ tick, data: b.subarray(p, Math.min(end, p + len)) });
        p += len;
        continue;
      }
      if (s >= 0xf0) continue; // stray system common byte
      status = s;
      const kind = s & 0xf0;
      const d1 = b[p++];
      const d2 = kind === 0xc0 || kind === 0xd0 ? 0 : b[p++];
      if (kind === 0x90 || kind === 0x80) raw.push({ tick, on: kind === 0x90 && d2 > 0, pitch: d1 & 0x7f, vel: d2, order: order++ });
    }
    // Same-tick note-offs settle before note-ons so back-to-back notes pair.
    raw.sort((x, y) => x.tick - y.tick || x.on - y.on || x.order - y.order);
    const open = new Map();
    for (const e of raw) {
      const started = open.get(e.pitch);
      if (e.on) {
        if (started && started.start === e.tick) continue;
        if (started) started.end = e.tick; // overlapping on: close the previous one
        const note = { pitch: e.pitch, start: e.tick, end: e.tick, vel: e.vel };
        track.notes.push(note);
        open.set(e.pitch, note);
      } else if (started) {
        started.end = e.tick;
        open.delete(e.pitch);
      }
    }
    for (const note of open.values()) note.end = Math.max(note.end, tick);
    return track;
  }

  const trackPart = (name) => {
    const upper = String(name || "").toUpperCase().trim();
    return PARTS.find((part) => MIDI_TRACKS[part].includes(upper)) || null;
  };
  function midiPartTracks(midi) {
    const found = {};
    for (const track of midi.tracks) {
      const part = trackPart(track.name);
      if (part && !found[part]) found[part] = track;
    }
    // A lone unnamed format 0 track is treated as lead guitar.
    if (!Object.keys(found).length && midi.tracks.length === 1) found.guitar = midi.tracks[0];
    return found;
  }
  const ranges = (notes, pitch) => notes.filter((n) => n.pitch === pitch).map((n) => [n.start, n.end]);
  const inRange = (list, tick) => list.some(([a, z]) => (tick >= a && tick < z) || tick === a);
  function sysexRanges(track, type, diff) {
    const out = [];
    const open = {};
    for (const { tick, data } of track.sysex) {
      // Phase Shift: 50 53 00 00 <diff|FF> <type> <on/off> F7
      if (data.length < 7 || data[0] !== 0x50 || data[1] !== 0x53 || data[2] !== 0 || data[3] !== 0 || data[5] !== type) continue;
      if (data[4] !== 0xff && SYSEX_DIFF[data[4]] !== diff) continue;
      const key = data[4];
      if (data[6]) {
        if (open[key] == null) open[key] = tick;
      } else if (open[key] != null) {
        out.push([open[key], tick]);
        open[key] = null;
      }
    }
    for (const key of Object.keys(open)) if (open[key] != null) out.push([open[key], Infinity]);
    return out;
  }

  // HOPO and sustain rules from song.ini, at the chart's resolution.
  function hopoThreshold(ini, res, kind) {
    const freq = Number(ini && ini.hopo_frequency);
    if (freq > 0) return Math.max(1, Math.round((freq * res) / 480));
    if (ini && ini.eighthnote_hopo) return Math.round(res / 2);
    return kind === "mid" ? Math.round((res * 170) / 480) : C.defaultHopo(res);
  }
  function sustainCutoff(ini, res, kind) {
    const cut = ini ? Number(ini.sustain_cutoff_threshold) : NaN;
    if (cut >= 0) return cut;
    return kind === "mid" ? Math.round(res / 3) : 0;
  }

  // Standard MIDI File (Rock Band / Clone Hero layout) to a chart object for
  // RhythmCore.normalizeChart. Forced HOPO/strum markers are absolute in .mid,
  // so they are turned into our "invert the natural HOPO" flag here.
  function parseMidiChart(bytes, options = {}) {
    const midi = readMidi(bytes);
    const part = options.part || "guitar";
    const ini = options.ini || {};
    const parts = midiPartTracks(midi);
    const track = parts[part];
    if (!track) throw fail(`This song has no ${part} part.`);
    const raw = midi.division;
    const res = Math.min(960, Math.max(48, raw));
    const scale = res / raw;
    const at = (tick) => (tick === Infinity ? tick : Math.round(tick * scale));
    const conductor = midi.tracks[0];
    let tempoEvents = conductor.tempos;
    if (!tempoEvents.length) tempoEvents = midi.tracks.flatMap((t) => t.tempos).sort((a, b) => a.tick - b.tick);
    const tempos = tempoEvents.map((t) => ({ tick: at(t.tick), bpm: Math.round((60e9 / Math.max(1, t.uspq))) / 1000 }));
    const ts = conductor.ts.map((t) => ({ tick: at(t.tick), num: t.num }));
    const eventsTrack = midi.tracks.find((t) => t.name.toUpperCase() === "EVENTS") || (midi.tracks.length === 1 ? conductor : null);
    const sections = [];
    for (const { tick, text } of eventsTrack ? eventsTrack.texts : []) {
      const match = text.match(/^\[?\s*(?:section|prc)[ _]+(.+?)\s*\]?$/i);
      if (!match) continue;
      const name = match[1].replace(/_/g, " ").replace(/\s+/g, " ").trim();
      if (name) sections.push({ tick: at(tick), name: name[0].toUpperCase() + name.slice(1) });
    }
    const enhancedOpens = track.texts.some((t) => /^\[?ENHANCED_OPENS\]?$/i.test(t.text));
    const hopoFrequency = hopoThreshold(ini, res, "mid");
    const cutoff = sustainCutoff(ini, res, "mid");
    const taps = ranges(track.notes, NOTE_TAP);
    const spPitch = track.notes.some((n) => n.pitch === NOTE_SP) ? NOTE_SP : NOTE_SP_OLD;
    const sp = ranges(track.notes, spPitch).map(([a, z]) => [at(a), Math.max(1, at(z) - at(a))]);
    const tapSysex = (diff) => sysexRanges(track, 4, diff);
    const tracks = {};
    const base = { resolution: res, offset: 0, tempos, hopoFrequency };
    for (const diff of DIFFICULTIES) {
      const lo = MIDI_BASE[diff];
      const forceOn = ranges(track.notes, lo + 5);
      const forceOff = ranges(track.notes, lo + 6);
      const opens = sysexRanges(track, 1, diff);
      const tapsHere = taps.concat(tapSysex(diff));
      const notes = [];
      const wanted = new Map();
      for (const n of track.notes) {
        let lane = n.pitch - lo;
        if (lane === -1 && enhancedOpens) lane = OPEN;
        else if (lane < 0 || lane > 4) continue;
        if (lane === 0 && inRange(opens, n.start)) lane = OPEN;
        const len = n.end - n.start;
        const tick = at(n.start);
        const flags = inRange(tapsHere, n.start) ? FLAG_TAP : 0;
        notes.push([tick, lane, at(len) > cutoff ? at(len) : 0, flags]);
        if (inRange(forceOn, n.start)) wanted.set(tick, true);
        else if (inRange(forceOff, n.start)) wanted.set(tick, false);
      }
      if (!notes.length) continue;
      notes.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const chartLike = { ...base, tracks: { [diff]: { notes, sp } } };
      tracks[diff] = { notes: C.resolveForces(chartLike, diff, wanted).notes, sp: sp.map((p) => p.slice()) };
    }
    if (!Object.keys(tracks).length) throw fail(`The ${part} part has no notes.`);
    return {
      title: conductor.name || "",
      artist: "",
      charter: "",
      resolution: res,
      offset: 0,
      hopoFrequency,
      tempos: tempos.length ? tempos : [{ tick: 0, bpm: 120 }],
      ts,
      sections,
      audio: { name: "" },
      tracks,
    };
  }

  // Five-fret parts and difficulties in a .mid (bytes) or .chart (text).
  function listParts(data, kind) {
    const mid = kind ? kind === "mid" : isMidi(data);
    if (!mid) return C.dotChartParts(typeof data === "string" ? data : utf8(bytesOf(data)));
    const midi = readMidi(data);
    const parts = midiPartTracks(midi);
    const out = [];
    for (const part of PARTS) {
      const track = parts[part];
      if (!track) continue;
      const enhanced = track.texts.some((t) => /^\[?ENHANCED_OPENS\]?$/i.test(t.text));
      const difficulties = DIFFICULTIES.filter((diff) => {
        const lo = MIDI_BASE[diff] - (enhanced ? 1 : 0);
        return track.notes.some((n) => n.pitch >= lo && n.pitch <= MIDI_BASE[diff] + 4);
      });
      if (difficulties.length) out.push({ part, difficulties });
    }
    return out;
  }

  // ------------------------------------------------------------- song.ini
  const NUMBER_KEYS = [
    "song_length", "preview_start_time", "preview_end_time", "delay", "hopo_frequency", "sustain_cutoff_threshold", "multiplier_note",
    "diff_guitar", "diff_guitar_coop", "diff_rhythm", "diff_bass", "diff_keys", "diff_drums", "diff_drums_real", "diff_vocals", "diff_band",
    "album_track", "track", "playlist_track", "video_start_time", "star_power_note",
  ];
  const BOOL_KEYS = ["eighthnote_hopo", "modchart", "pro_drums", "five_lane_drums", "end_events"];
  // Tolerant song.ini: [song]/[Song] section, any case keys, BOM, CRLF, "="
  // inside values, ";" comments. Unknown keys are kept as strings.
  function parseSongIni(source) {
    const pairs = {};
    let section = null;
    let sawSection = false;
    for (const rawLine of String(source || "").replace(/^﻿/, "").split(/\r\n|\r|\n/)) {
      const line = rawLine.trim();
      if (!line || line[0] === ";" || line[0] === "#") continue;
      const header = line.match(/^\[(.*)\]$/);
      if (header) {
        section = header[1].trim().toLowerCase();
        sawSection = true;
        continue;
      }
      if (sawSection && section !== "song") continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim().toLowerCase();
      if (key && !(key in pairs)) pairs[key] = line.slice(eq + 1).trim();
    }
    return songIniFromPairs(pairs);
  }
  // Typed metadata from key/value strings (song.ini or .sng metadata).
  function songIniFromPairs(input) {
    const out = {};
    for (const [k, v] of Object.entries(input || {})) out[String(k).toLowerCase().trim()] = String(v == null ? "" : v).trim();
    for (const key of NUMBER_KEYS) {
      if (!(key in out)) continue;
      const n = Number(out[key]);
      if (out[key] === "" || !Number.isFinite(n)) delete out[key];
      else out[key] = n;
    }
    for (const key of BOOL_KEYS) if (key in out) out[key] = /^(1|true|yes|on)$/i.test(out[key]);
    if (!out.charter && out.frets) out.charter = out.frets;
    return out;
  }
  // Clone Hero rich text such as <color=#f00>Name</color> is dropped.
  const plain = (value) => String(value == null ? "" : value).replace(/<\/?[a-z]+(?:=[^>]*)?>/gi, "").trim();

  // Applies title/artist/charter/delay and HOPO/sustain rules. MIDI charts
  // should also get `ini` at parse time since their forces are absolute.
  function applySongIni(chart, ini, kind = "chart") {
    if (!ini) return chart;
    const out = { ...chart, tracks: { ...chart.tracks } };
    if (plain(ini.name)) out.title = plain(ini.name);
    if (plain(ini.artist)) out.artist = plain(ini.artist);
    if (plain(ini.charter || ini.frets)) out.charter = plain(ini.charter || ini.frets);
    if (Number(ini.delay)) out.offset = (Number(out.offset) || 0) + Number(ini.delay) / 1000;
    const res = out.resolution || C.RES;
    if (Number(ini.hopo_frequency) > 0 || ini.eighthnote_hopo) out.hopoFrequency = hopoThreshold(ini, res, kind);
    if (ini.sustain_cutoff_threshold != null && Number(ini.sustain_cutoff_threshold) > 0) {
      const cut = Number(ini.sustain_cutoff_threshold);
      for (const diff of Object.keys(out.tracks)) {
        const track = out.tracks[diff];
        out.tracks[diff] = { ...track, notes: track.notes.map((n) => (n[2] && n[2] <= cut ? [n[0], n[1], 0, n[3]] : n)) };
      }
    }
    return out;
  }
  // Lightweight library metadata from a song.ini and the folder name.
  function songMeta(ini, folderName = "") {
    const i = ini || {};
    const [guessArtist, guessTitle] = String(folderName).includes(" - ") ? String(folderName).split(/ - (.+)/) : ["", folderName];
    const diff = (key) => (Number.isFinite(i[key]) && i[key] >= 0 ? i[key] : null);
    return {
      name: plain(i.name) || plain(guessTitle) || "Untitled",
      artist: plain(i.artist) || plain(guessArtist) || "Unknown artist",
      album: plain(i.album),
      genre: plain(i.genre),
      year: plain(i.year).replace(/^,\s*/, ""),
      charter: plain(i.charter || i.frets),
      songLength: Number(i.song_length) > 0 ? Number(i.song_length) : 0,
      previewStart: Number(i.preview_start_time) > 0 ? Number(i.preview_start_time) : 0,
      icon: plain(i.icon),
      loadingPhrase: plain(i.loading_phrase),
      diffs: { guitar: diff("diff_guitar"), coop: diff("diff_guitar_coop"), rhythm: diff("diff_rhythm"), bass: diff("diff_bass"), keys: diff("diff_keys") },
    };
  }
  function toSongIni(meta) {
    const lines = ["[song]"];
    for (const [key, value] of Object.entries(meta || {})) {
      if (value == null || value === "" || typeof value === "object") continue;
      const shown = typeof value === "boolean" ? (value ? "True" : "False") : String(value).replace(/[\r\n]/g, " ");
      lines.push(`${String(key).replace(/[=;\r\n\[\]]/g, "")} = ${shown}`);
    }
    return lines.join("\r\n") + "\r\n";
  }

  // One .chart with every part: { guitar: chart, bass: chart, ... } sharing a
  // tempo map (as when they came from one song).
  function toDotChartParts(charts) {
    const parts = PARTS.filter((part) => charts && charts[part]);
    if (!parts.length) throw fail("Nothing to export.");
    const first = C.toDotChart(charts[parts[0]]);
    const head = first.slice(0, first.search(/\[(?:Expert|Hard|Medium|Easy)Single\]/));
    let body = "";
    for (const part of parts) {
      const blocks = C.toDotChart(charts[part]).match(/\[(?:Expert|Hard|Medium|Easy)Single\]\r\n\{\r\n[\s\S]*?\}\r\n/g) || [];
      body += blocks.map((b) => b.replace(/^\[(Expert|Hard|Medium|Easy)Single\]/, (_, d) => `[${d}${C.DOT_PARTS[part]}]`)).join("");
    }
    return head + body;
  }

  // One call from chart file to a normalized chart: part, ini and local caps.
  function parseChartFile(data, kind, options = {}) {
    const mid = kind ? kind === "mid" : isMidi(data);
    const ini = options.ini || null;
    const opts = { part: options.part || "guitar", limits: options.limits || LOCAL_LIMITS };
    let chart = mid ? parseMidiChart(data, { part: opts.part, ini: ini || {} }) : C.parseDotChart(typeof data === "string" ? data : utf8(bytesOf(data)), opts);
    if (ini) chart = applySongIni(chart, ini, mid ? "mid" : "chart");
    return C.normalizeChart(chart, opts);
  }

  // ------------------------------------------------------------------ .sng
  const SNG_MAGIC = [0x53, 0x4e, 0x47, 0x50, 0x4b, 0x47];
  const u64 = (view, at) => Number(view.getBigUint64(at, true));
  const needMore = (n) => Object.assign(new Error("The .sng header is incomplete."), { needBytes: n });
  // Header, metadata and file index. Works on a prefix of the file; throws an
  // error with `needBytes` when the prefix is too short.
  function sngIndex(input) {
    const b = bytesOf(input);
    if (b.length < 26) throw needMore(26);
    for (let i = 0; i < 6; i++) if (b[i] !== SNG_MAGIC[i]) throw fail("That is not a .sng file.");
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const version = view.getUint32(6, true);
    const xorMask = b.slice(10, 26);
    let p = 26;
    if (b.length < p + 16) throw needMore(p + 16);
    const metaLen = u64(view, p);
    const metaEnd = p + 8 + metaLen;
    if (b.length < metaEnd + 16) throw needMore(metaEnd + 16);
    const metaCount = u64(view, p + 8);
    p += 16;
    const metadata = {};
    for (let i = 0; i < metaCount && p < metaEnd; i++) {
      const keyLen = view.getInt32(p, true);
      const key = utf8(b.subarray(p + 4, p + 4 + keyLen));
      p += 4 + keyLen;
      const valueLen = view.getInt32(p, true);
      metadata[key] = utf8(b.subarray(p + 4, p + 4 + valueLen));
      p += 4 + valueLen;
    }
    p = metaEnd;
    const indexLen = u64(view, p);
    const indexEnd = p + 8 + indexLen;
    if (b.length < indexEnd + 8) throw needMore(indexEnd + 8);
    const fileCount = u64(view, p + 8);
    p += 16;
    const files = [];
    for (let i = 0; i < fileCount && p < indexEnd; i++) {
      const nameLen = b[p];
      const name = utf8(b.subarray(p + 1, p + 1 + nameLen));
      p += 1 + nameLen;
      files.push({ name, size: u64(view, p), offset: u64(view, p + 8) });
      p += 16;
    }
    return { version, xorMask, metadata, files, dataOffset: indexEnd + 8, dataLength: u64(view, indexEnd) };
  }
  // Unmasks one file's bytes (index i restarts at 0 for every file).
  function unmaskSng(masked, xorMask) {
    const src = bytesOf(masked);
    const out = new Uint8Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = src[i] ^ xorMask[i % 16] ^ (i & 0xff);
    return out;
  }
  function readSng(input) {
    const b = bytesOf(input);
    const index = sngIndex(b);
    const files = new Map();
    for (const f of index.files) {
      if (f.offset + f.size > b.length) throw fail(`The .sng file is truncated (${f.name}).`);
      files.set(f.name.toLowerCase(), unmaskSng(b.subarray(f.offset, f.offset + f.size), index.xorMask));
    }
    return { version: index.version, metadata: index.metadata, files };
  }
  // files: Map or object of name -> bytes, or [{ name, data }].
  function writeSng(files, metadata = {}, options = {}) {
    const enc = new TextEncoder();
    const list = files instanceof Map ? [...files].map(([name, data]) => ({ name, data })) : Array.isArray(files) ? files : Object.entries(files).map(([name, data]) => ({ name, data }));
    const xorMask = options.xorMask ? bytesOf(options.xorMask) : randomBytes(16);
    const meta = Object.entries(metadata).map(([k, v]) => [enc.encode(String(k).replace(/[=;\r\n\0]/g, "")), enc.encode(String(v).replace(/[;\r\n\0]/g, ""))]);
    const names = list.map((f) => enc.encode(String(f.name).replace(/\\/g, "/")).slice(0, 255));
    const datas = list.map((f) => bytesOf(f.data));
    const metaLen = 8 + meta.reduce((s, [k, v]) => s + 8 + k.length + v.length, 0);
    const indexLen = 8 + names.reduce((s, n) => s + 1 + n.length + 16, 0);
    const dataLen = datas.reduce((s, d) => s + d.length, 0);
    const total = 26 + 8 + metaLen + 8 + indexLen + 8 + dataLen;
    const out = new Uint8Array(total);
    const view = new DataView(out.buffer);
    out.set(SNG_MAGIC, 0);
    view.setUint32(6, options.version || 1, true);
    out.set(xorMask.subarray(0, 16), 10);
    let p = 26;
    view.setBigUint64(p, BigInt(metaLen), true);
    view.setBigUint64(p + 8, BigInt(meta.length), true);
    p += 16;
    for (const [k, v] of meta) {
      view.setInt32(p, k.length, true);
      out.set(k, p + 4);
      p += 4 + k.length;
      view.setInt32(p, v.length, true);
      out.set(v, p + 4);
      p += 4 + v.length;
    }
    view.setBigUint64(p, BigInt(indexLen), true);
    view.setBigUint64(p + 8, BigInt(list.length), true);
    p += 16;
    let offset = 26 + 8 + metaLen + 8 + indexLen + 8;
    names.forEach((name, i) => {
      out[p] = name.length;
      out.set(name, p + 1);
      p += 1 + name.length;
      view.setBigUint64(p, BigInt(datas[i].length), true);
      view.setBigUint64(p + 8, BigInt(offset), true);
      p += 16;
      offset += datas[i].length;
    });
    view.setBigUint64(p, BigInt(dataLen), true);
    p += 8;
    for (const d of datas) {
      out.set(unmaskSng(d, xorMask), p); // masking is its own inverse
      p += d.length;
    }
    return out;
  }
  function randomBytes(n) {
    const out = new Uint8Array(n);
    if (root.crypto && root.crypto.getRandomValues) root.crypto.getRandomValues(out);
    else for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
    return out;
  }

  // -------------------------------------------------------- song folders
  const STEM_RE = /^(song|guitar|rhythm|bass|keys|vocals(?:_[12])?|drums(?:_[1-4])?|crowd|preview)\.(ogg|opus|mp3|wav|flac|m4a)$/i;
  const AUDIO_EXT = ["ogg", "opus", "mp3", "wav", "flac", "m4a"];
  const ART_RE = /^album\.(png|jpe?g)$/i;
  // The stem a part plays (muted on misses); everything else is backing.
  const PART_STEM = { guitar: "guitar", coop: "guitar", rhythm: "rhythm", bass: "bass", keys: "keys" };
  const splitPath = (path) => String(path || "").replace(/\\/g, "/").split("/").filter(Boolean);
  const hidden = (segment) => segment[0] === "." || segment === "__MACOSX";
  function classify(name) {
    const lower = name.toLowerCase();
    if (lower === "notes.chart") return { role: "chart" };
    if (lower === "notes.mid" || lower === "notes.midi") return { role: "mid" };
    if (lower === "song.ini") return { role: "ini" };
    if (ART_RE.test(lower)) return { role: "art" };
    const stem = lower.match(STEM_RE);
    if (stem) return stem[1] === "preview" ? null : { role: "stem", stem: stem[1], ext: stem[2] };
    if (/\.sng$/.test(lower)) return { role: "sng" };
    return null;
  }
  // Groups a flat list of { path, file } into song descriptors:
  // { kind: "folder", path, name, files: { chart, mid, ini, art, stems: { song, guitar, ... } } }
  // { kind: "sng", path, name, files: { sng } }  (each file slot is the original entry)
  // options.loose: also accept a lone *.chart / *.mid with any audio next to it.
  function groupSongFiles(entries, options = {}) {
    const folders = new Map();
    const songs = [];
    for (const entry of entries || []) {
      const parts = splitPath(entry.path || (entry.file && (entry.file.webkitRelativePath || entry.file.name)) || entry.name);
      if (!parts.length || parts.some(hidden)) continue;
      const name = parts[parts.length - 1];
      const dir = parts.slice(0, -1).join("/");
      const kind = classify(name);
      if (kind && kind.role === "sng") {
        songs.push({ kind: "sng", path: parts.join("/"), name: name.replace(/\.sng$/i, ""), files: { sng: entry } });
        continue;
      }
      if (!folders.has(dir)) folders.set(dir, { kind: "folder", path: dir, name: parts[parts.length - 2] || "", files: { chart: null, mid: null, ini: null, art: null, stems: {} }, other: [] });
      const folder = folders.get(dir);
      if (!kind) {
        folder.other.push({ name, entry });
        continue;
      }
      if (kind.role === "stem") {
        const prev = folder.files.stems[kind.stem];
        if (!prev || AUDIO_EXT.indexOf(kind.ext) < AUDIO_EXT.indexOf(prev.ext)) folder.files.stems[kind.stem] = { ...entry, ext: kind.ext };
      } else if (!folder.files[kind.role]) folder.files[kind.role] = entry;
    }
    for (const folder of folders.values()) {
      if (!folder.files.chart && !folder.files.mid && options.loose) {
        const chart = folder.other.find((o) => /\.chart$/i.test(o.name));
        const mid = folder.other.find((o) => /\.midi?$/i.test(o.name));
        if (chart) folder.files.chart = chart.entry;
        if (mid) folder.files.mid = mid.entry;
        if (!folder.files.ini) folder.files.ini = (folder.other.find((o) => /\.ini$/i.test(o.name)) || {}).entry || null;
        if (!folder.files.stems.song) {
          const audio = folder.other.find((o) => new RegExp(`\\.(${AUDIO_EXT.join("|")})$`, "i").test(o.name));
          if (audio) folder.files.stems.song = audio.entry;
        }
      }
      delete folder.other;
      if (folder.files.chart || folder.files.mid) songs.push(folder);
    }
    const key = (song) => song.path.toLowerCase();
    return songs.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  }
  // Stem names from a .sng file listing, mirroring a folder's files.
  function sngLayout(names) {
    const files = { chart: null, mid: null, ini: null, art: null, stems: {} };
    for (const name of names) {
      const base = splitPath(name).pop() || "";
      const kind = classify(base);
      if (!kind || kind.role === "sng") continue;
      if (kind.role === "stem") {
        const prev = files.stems[kind.stem];
        if (!prev || AUDIO_EXT.indexOf(kind.ext) < AUDIO_EXT.indexOf(prev.split(".").pop())) files.stems[kind.stem] = name;
      } else if (!files[kind.role]) files[kind.role] = name;
    }
    return files;
  }

  // ------------------------------------------------------------------ zip
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();
  function crc32(input, crc = 0) {
    const b = bytesOf(input);
    let c = ~crc >>> 0;
    for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return ~c >>> 0;
  }
  // STORE-only zip (no compression; audio is already compressed).
  function zipStore(files, date = new Date()) {
    const enc = new TextEncoder();
    const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    const dosDate = (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    const entries = files.map((f) => ({ name: enc.encode(String(f.name).replace(/\\/g, "/")), data: bytesOf(f.data) }));
    for (const e of entries) e.crc = crc32(e.data);
    const localSize = entries.reduce((s, e) => s + 30 + e.name.length + e.data.length, 0);
    const centralSize = entries.reduce((s, e) => s + 46 + e.name.length, 0);
    const out = new Uint8Array(localSize + centralSize + 22);
    const view = new DataView(out.buffer);
    let p = 0;
    const header = (sig, central, e) => {
      view.setUint32(p, sig, true);
      p += 4;
      if (central) {
        view.setUint16(p, 20, true); // made by
        p += 2;
      }
      view.setUint16(p, 20, true); // version needed
      view.setUint16(p + 2, 0x0800, true); // UTF-8 names
      view.setUint16(p + 4, 0, true); // STORE
      view.setUint16(p + 6, dosTime, true);
      view.setUint16(p + 8, dosDate, true);
      view.setUint32(p + 10, e.crc, true);
      view.setUint32(p + 14, e.data.length, true);
      view.setUint32(p + 18, e.data.length, true);
      view.setUint16(p + 22, e.name.length, true);
      view.setUint16(p + 24, 0, true);
      p += 26;
      if (central) {
        view.setUint16(p, 0, true); // comment
        view.setUint16(p + 2, 0, true); // disk
        view.setUint16(p + 4, 0, true); // internal attrs
        view.setUint32(p + 6, 0, true); // external attrs
        view.setUint32(p + 10, e.offset, true);
        p += 14;
      }
      out.set(e.name, p);
      p += e.name.length;
    };
    for (const e of entries) {
      e.offset = p;
      header(0x04034b50, false, e);
      out.set(e.data, p);
      p += e.data.length;
    }
    const centralStart = p;
    for (const e of entries) header(0x02014b50, true, e);
    view.setUint32(p, 0x06054b50, true);
    view.setUint16(p + 8, entries.length, true);
    view.setUint16(p + 10, entries.length, true);
    view.setUint32(p + 12, p - centralStart, true);
    view.setUint32(p + 16, centralStart, true);
    return out;
  }
  // A Clone Hero folder name that is safe on FAT32 SD cards and Windows.
  const safeName = (value) => String(value || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").replace(/[. ]+$/, "").trim().slice(0, 100) || "Riff Rush song";

  const api = {
    PARTS, PART_STEM, MIDI_BASE, STEM_RE,
    readMidi, parseMidiChart, listParts, isMidi,
    parseSongIni, songIniFromPairs, applySongIni, songMeta, toSongIni, parseChartFile, toDotChartParts, hopoThreshold,
    sngIndex, unmaskSng, readSng, writeSng, sngLayout,
    groupSongFiles, classify,
    crc32, zipStore, safeName,
  };
  root.RhythmCloneHero = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
