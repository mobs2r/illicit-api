"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const C = require("./arcade-lab/rhythm-core");
const CH = require("./arcade-lab/rhythm-clonehero");

// Tiny Standard MIDI File writer. Events: { t, b: [status, ...data] } or
// { t, meta, data } or { t, sysex }. Running status is used when asked.
function vlq(n) {
  const out = [n & 0x7f];
  while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80);
  return out;
}
function smf(tracks, { division = 480, format = 1, running = false } = {}) {
  const chunk = (id, body) => [...Buffer.from(id), (body.length >>> 24) & 255, (body.length >>> 16) & 255, (body.length >>> 8) & 255, body.length & 255, ...body];
  const header = chunk("MThd", [0, format, 0, tracks.length, (division >> 8) & 255, division & 255]);
  const body = tracks.flatMap((events) => {
    const sorted = events.map((e, i) => ({ ...e, i })).sort((a, b) => a.t - b.t || a.i - b.i);
    const bytes = [];
    let last = 0;
    let status = 0;
    for (const e of sorted) {
      bytes.push(...vlq(e.t - last));
      last = e.t;
      if (e.meta != null) bytes.push(0xff, e.meta, ...vlq(e.data.length), ...e.data);
      else if (e.sysex) bytes.push(0xf0, ...vlq(e.sysex.length), ...e.sysex);
      else {
        let [s, ...data] = e.b;
        // Running-status writers send note-offs as note-on velocity 0.
        if (running && (s & 0xf0) === 0x80) [s, data] = [0x90 | (s & 15), [data[0], 0]];
        if (!(running && s === status)) bytes.push(s);
        status = s;
        bytes.push(...data);
      }
    }
    bytes.push(0, 0xff, 0x2f, 0);
    return chunk("MTrk", bytes);
  });
  return Uint8Array.from([...header, ...body]);
}
const name = (text) => ({ t: 0, meta: 3, data: [...Buffer.from(text)] });
const text = (t, value) => ({ t, meta: 1, data: [...Buffer.from(value)] });
const tempo = (t, bpm) => {
  const us = Math.round(60e6 / bpm);
  return { t, meta: 0x51, data: [(us >> 16) & 255, (us >> 8) & 255, us & 255] };
};
const note = (t, pitch, len = 60) => [{ t, b: [0x90, pitch, 100] }, { t: t + len, b: [0x80, pitch, 64] }];
const open = (t, diff, on) => ({ t, sysex: [0x50, 0x53, 0, 0, diff, 1, on ? 1 : 0, 0xf7] });

function songMidi() {
  const conductor = [name("Midi Song"), tempo(0, 120), { t: 0, meta: 0x58, data: [4, 2, 24, 8] }, tempo(1920, 60)];
  const events = [name("EVENTS"), text(0, "[section intro]"), text(1920, "[prc_verse_1]"), text(2000, "[crowd_normal]")];
  const guitar = [
    name("PART GUITAR"),
    ...note(0, 96, 120), // short note: sustain cut
    ...note(240, 97), ...note(240, 101, 10), // forced HOPO on a strummed gap
    ...note(360, 98), ...note(360, 102, 10), // forced strum on a natural HOPO
    ...note(480, 99, 960), // real sustain
    ...note(960, 100), ...note(960, 104, 10), // tap
    open(1440, 3, true), ...note(1440, 96), open(1460, 3, false), // Phase Shift open
    ...note(1920, 96), ...note(1920, 97), ...note(1920, 101, 10), // forced HOPO chord
    { t: 2400, b: [0x90, 96, 90] }, { t: 2500, b: [0x90, 96, 90] }, { t: 2600, b: [0x80, 96, 0] }, // overlap
    ...note(0, 116, 500), // star power
    ...note(0, 84), ...note(480, 85, 480), ...note(480, 89, 10), // hard + forced HOPO
    ...note(0, 72), ...note(0, 60),
  ];
  const bass = [name("PART BASS"), ...note(0, 96), ...note(480, 98)];
  const drums = [name("PART DRUMS"), ...note(0, 96), ...note(0, 97)];
  const vocals = [name("PART VOCALS"), ...note(0, 60), text(0, "Hel-")];
  return smf([conductor, events, guitar, bass, drums, vocals], { running: true });
}

test("MIDI charts: tempo map, sections, difficulties, forces, taps, opens, star power", () => {
  const bytes = songMidi();
  assert.equal(CH.isMidi(bytes), true);
  assert.deepEqual(CH.listParts(bytes), [
    { part: "guitar", difficulties: ["expert", "hard", "medium", "easy"] },
    { part: "bass", difficulties: ["expert"] },
  ]);
  const chart = CH.parseChartFile(bytes, "mid", { part: "guitar" });
  assert.equal(chart.resolution, 480);
  assert.equal(chart.title, "Midi Song");
  assert.deepEqual(chart.tempos, [{ tick: 0, bpm: 120 }, { tick: 1920, bpm: 60 }]);
  assert.deepEqual(chart.ts, [{ tick: 0, num: 4 }]);
  assert.deepEqual(chart.sections.map((s) => [s.tick, s.name]), [[0, "Intro"], [1920, "Verse 1"]]);
  assert.equal(chart.hopoFrequency, 170);
  assert.deepEqual(Object.keys(chart.tracks), ["expert", "hard", "medium", "easy"]);
  assert.deepEqual(chart.tracks.expert.sp, [[0, 500]]);
  const notes = C.buildNotes(chart, "expert");
  const at = (tick) => notes.find((n) => n.tick === tick);
  assert.equal(at(0).len, 0, "1/16 notes are not sustains");
  assert.equal(at(240).hopo, true, "force HOPO on");
  assert.equal(at(360).hopo, false, "force strum");
  assert.equal(at(480).len, 960);
  assert.equal(at(960).tap, true);
  assert.equal(at(1440).open, true, "sysex open note");
  assert.equal(at(1920).gems, 2);
  assert.equal(at(1920).hopo, true, "forced HOPO chord");
  assert.equal(at(1920).time, 2, "four beats at 120 BPM");
  assert.ok(at(2400) && at(2500), "overlapping note-ons split into two notes");
  assert.equal(notes[0].sp, 0);
  assert.equal(C.buildNotes(chart, "hard").find((n) => n.tick === 480).hopo, true);
  assert.equal(C.buildNotes(chart, "hard").find((n) => n.tick === 480).len, 480);
  const bass = CH.parseChartFile(bytes, "mid", { part: "bass" });
  assert.deepEqual(bass.tracks.expert.notes.map((n) => n[1]), [0, 2]);
  assert.throws(() => CH.parseMidiChart(bytes, { part: "keys" }), /no keys part/);
  // Exporting every part to one .chart keeps the final HOPO/tap states.
  const dot = CH.toDotChartParts({ guitar: chart, bass });
  assert.deepEqual(CH.listParts(dot), [{ part: "guitar", difficulties: ["expert", "hard", "medium", "easy"] }, { part: "bass", difficulties: ["expert"] }]);
  const again = C.parseDotChart(dot);
  const state = (c, d) => C.buildNotes(c, d).map((n) => [n.tick, n.mask, n.open, n.hopo, n.tap, n.len]);
  for (const diff of C.DIFFICULTIES) assert.deepEqual(state(again, diff), state(chart, diff), diff);
  assert.deepEqual(C.parseDotChart(dot, { part: "bass" }).tracks.expert.notes, bass.tracks.expert.notes);
});

test("MIDI: ENHANCED_OPENS, legacy star power, format 0, song.ini HOPO and sustain rules", () => {
  const guitar = [name("T1 GEMS"), text(0, "[ENHANCED_OPENS]"), ...note(0, 95, 240), ...note(96, 96), ...note(0, 103, 400)];
  const conductor = [name("Old"), tempo(0, 150)];
  const chart = CH.parseChartFile(smf([conductor, guitar], { division: 192 }), "mid");
  assert.deepEqual(chart.tracks.expert.notes[0].slice(0, 2), [0, C.OPEN]);
  assert.equal(chart.tracks.expert.notes[0][2], 240);
  assert.deepEqual(chart.tracks.expert.sp, [[0, 400]], "103 is star power when 116 is absent");
  // With an eighth-note HOPO rule the 96-tick gap (>68) becomes a HOPO.
  const strict = CH.parseChartFile(smf([conductor, guitar], { division: 192 }), "mid", { ini: { hopo_frequency: 100 } });
  assert.equal(strict.hopoFrequency, 40);
  assert.equal(C.buildNotes(strict, "expert")[1].hopo, false);
  const eighth = CH.parseChartFile(smf([conductor, guitar], { division: 192 }), "mid", { ini: { eighthnote_hopo: true, sustain_cutoff_threshold: 300 } });
  assert.equal(eighth.hopoFrequency, 96);
  assert.equal(C.buildNotes(eighth, "expert")[1].hopo, true);
  assert.equal(eighth.tracks.expert.notes[0][2], 0, "ini sustain cutoff");
  const single = smf([[tempo(0, 100), text(0, "[section solo]"), ...note(0, 96), ...note(96, 97)]], { format: 0, division: 96 });
  const zero = CH.parseChartFile(single, "mid");
  assert.equal(zero.tempos[0].bpm, 100);
  assert.equal(zero.tracks.expert.notes.length, 2);
  assert.deepEqual(zero.sections.map((s) => s.name), ["Solo"]);
  const fine = CH.parseChartFile(smf([conductor, [name("PART GUITAR"), ...note(1920, 96, 3840)]], { division: 1920 }), "mid");
  assert.equal(fine.resolution, 960, "divisions above 960 are rescaled");
  assert.deepEqual(fine.tracks.expert.notes, [[960, 0, 1920, 0]]);
  assert.throws(() => CH.parseMidiChart(Uint8Array.from([1, 2, 3])), /not a MIDI file/);
});

test(".chart files load other parts and keep hopo thresholds through export", () => {
  const text = '[Song]\n{\n  Resolution = 1920\n}\n[SyncTrack]\n{\n  0 = B 120000\n}\n[ExpertSingle]\n{\n  0 = N 0 0\n}\n[ExpertDoubleBass]\n{\n  0 = N 2 960\n  1920 = N 7 0\n}\n[HardKeyboard]\n{\n  0 = N 1 0\n}\n[EasyDoubleRhythm]\n{\n}\n';
  assert.deepEqual(C.dotChartParts(text), [
    { part: "guitar", difficulties: ["expert"] },
    { part: "bass", difficulties: ["expert"] },
    { part: "keys", difficulties: ["hard"] },
  ]);
  assert.deepEqual(CH.listParts(text), C.dotChartParts(text));
  const bass = C.parseDotChart(text, { part: "bass" });
  assert.equal(bass.resolution, 960);
  assert.deepEqual(bass.tracks.expert.notes, [[0, 2, 480, 0], [960, C.OPEN, 0, 0]]);
  assert.equal(C.parseDotChart(text).tracks.expert.notes.length, 1, "lead guitar stays the default");
  assert.throws(() => C.parseDotChart(text, { part: "drums" }), /Unknown part/);

  const base = { title: "H", resolution: 192, tempos: [{ tick: 0, bpm: 120 }], tracks: { expert: { notes: [[0, 0, 0, 0], [96, 1, 0, 0], [192, 2, 0, 0], [240, 3, 0, 1], [300, 4, 0, 2]] } } };
  assert.equal("hopoFrequency" in C.normalizeChart(base), false, "existing charts are unchanged");
  const custom = C.normalizeChart({ ...base, hopoFrequency: 96 });
  assert.equal(custom.hopoFrequency, 96);
  const before = C.buildNotes(custom, "expert").map((n) => [n.hopo, n.tap]);
  assert.deepEqual(before.map((h) => h[0]), [false, true, true, false, false]);
  const back = C.parseDotChart(C.toDotChart(custom));
  assert.equal(back.hopoFrequency, undefined);
  assert.deepEqual(C.buildNotes(back, "expert").map((n) => [n.hopo, n.tap]), before, "custom thresholds are baked into force flags");
  assert.equal(C.normalizeChart({ ...base, hopoFrequency: -4 }).hopoFrequency, undefined);
  const big = { ...base, tracks: { expert: { notes: Array.from({ length: 7000 }, (_, i) => [i * 48, i % 5, 0, 0]) } } };
  assert.throws(() => C.normalizeChart(big), /more than 6000/);
  assert.equal(C.normalizeChart(big, { limits: C.LOCAL_LIMITS }).tracks.expert.notes.length, 7000);
});

test("song.ini parsing tolerates BOM, CRLF, case and = in values", () => {
  const ini = CH.parseSongIni("﻿; comment\r\n[Song]\r\nName = <color=#ff0000>Red</color> Song\r\nARTIST=Band\r\nfrets = Someone\r\nloading_phrase = a=b <b>c</b>\r\ndelay = 250\r\nsong_length = 180000\r\nhopo_frequency = 240\r\neighthnote_hopo = 1\r\ndiff_guitar = 4\r\ndiff_bass = -1\r\nyear = , 1999\r\n\r\n[other]\r\nname = ignored\r\n");
  assert.equal(ini.name, "<color=#ff0000>Red</color> Song");
  assert.equal(ini.artist, "Band");
  assert.equal(ini.charter, "Someone");
  assert.equal(ini.loading_phrase, "a=b <b>c</b>");
  assert.equal(ini.delay, 250);
  assert.equal(ini.eighthnote_hopo, true);
  const meta = CH.songMeta(ini, "Folder Artist - Folder Title");
  assert.equal(meta.name, "Red Song");
  assert.equal(meta.year, "1999");
  assert.equal(meta.loadingPhrase, "a=b c");
  assert.deepEqual(meta.diffs, { guitar: 4, coop: null, rhythm: null, bass: null, keys: null });
  assert.deepEqual([CH.songMeta({}, "A - B").artist, CH.songMeta({}, "A - B").name], ["A", "B"]);
  const chart = C.normalizeChart(CH.applySongIni(C.demoChart(), ini));
  assert.equal(chart.title, "Red Song");
  assert.equal(chart.charter, "Someone");
  assert.equal(chart.offset, 0.25);
  assert.equal(chart.hopoFrequency, 96, "hopo_frequency is in 480-resolution ticks");
  assert.equal(CH.parseSongIni("name=No header\n").name, "No header");
  assert.equal(CH.parseSongIni(CH.toSongIni({ name: "X", delay: 0, diff_guitar: 3 })).diff_guitar, 3);
});

test(".sng packages round trip with the xor mask", () => {
  const mask = Uint8Array.from({ length: 16 }, (_, i) => (i * 37 + 11) & 255);
  const audio = Uint8Array.from({ length: 700 }, (_, i) => (i * 7) & 255);
  const files = new Map([["notes.mid", songMidi()], ["Song.ogg", audio], ["album.png", Uint8Array.from([1, 2, 3])]]);
  const bytes = CH.writeSng(files, { name: "Packed", artist: "Band", diff_guitar: "5" }, { xorMask: mask });
  assert.deepEqual([...bytes.subarray(0, 6)], [...Buffer.from("SNGPKG")]);
  const index = CH.sngIndex(bytes);
  assert.equal(index.version, 1);
  assert.deepEqual([...index.xorMask], [...mask]);
  const ogg = index.files.find((f) => f.name === "Song.ogg");
  for (const i of [0, 1, 15, 16, 255, 256, 699]) assert.equal(bytes[ogg.offset + i], audio[i] ^ mask[i % 16] ^ (i & 0xff), `masked byte ${i}`);
  const sng = CH.readSng(bytes);
  assert.deepEqual(sng.metadata, { name: "Packed", artist: "Band", diff_guitar: "5" });
  assert.deepEqual([...sng.files.keys()], ["notes.mid", "song.ogg", "album.png"]);
  assert.deepEqual(sng.files.get("song.ogg"), audio);
  assert.equal(CH.parseChartFile(sng.files.get("notes.mid"), null, { ini: CH.songIniFromPairs(sng.metadata) }).title, "Packed");
  assert.throws(() => CH.sngIndex(bytes.subarray(0, 40)), (e) => e.needBytes > 40);
  assert.deepEqual(CH.sngLayout(index.files.map((f) => f.name)), { chart: null, mid: "notes.mid", ini: null, art: "album.png", stems: { song: "Song.ogg" } });
});

test("song folders and .sng files are found in a nested library", () => {
  const f = (path) => ({ path, file: { name: path.split("/").pop() } });
  const songs = CH.groupSongFiles([
    f("Lib/Band - Tune/notes.mid"), f("Lib/Band - Tune/song.ini"), f("Lib/Band - Tune/song.ogg"), f("Lib/Band - Tune/guitar.mp3"),
    f("Lib/Band - Tune/guitar.ogg"), f("Lib/Band - Tune/drums_2.ogg"), f("Lib/Band - Tune/vocals_1.opus"), f("Lib/Band - Tune/preview.ogg"),
    f("Lib/Band - Tune/album.JPG"), f("Lib/Band - Tune/background.png"), f("Lib/Band - Tune/video.webm"),
    f("Lib/Pack/Deep/Other\\notes.chart"), f("Lib/Pack/Deep/Other/Song.Opus"),
    f("Lib/.git/x/notes.chart"), f("Lib/__MACOSX/y/notes.chart"), f("Lib/one.sng"), f("Lib/readme/readme.txt"),
  ]);
  assert.deepEqual(songs.map((s) => [s.kind, s.path, s.name]), [
    ["folder", "Lib/Band - Tune", "Band - Tune"],
    ["sng", "Lib/one.sng", "one"],
    ["folder", "Lib/Pack/Deep/Other", "Other"],
  ]);
  const tune = songs[0].files;
  assert.equal(tune.mid.path, "Lib/Band - Tune/notes.mid");
  assert.equal(tune.art.path, "Lib/Band - Tune/album.JPG");
  assert.deepEqual(Object.keys(tune.stems).sort(), ["drums_2", "guitar", "song", "vocals_1"]);
  assert.equal(tune.stems.guitar.path, "Lib/Band - Tune/guitar.ogg", "ogg is preferred over mp3");
  assert.equal(songs[2].files.stems.song.ext, "opus");
  const loose = CH.groupSongFiles([f("My Song.chart"), f("my song.mp3"), f("guitar.ogg")], { loose: true });
  assert.equal(loose.length, 1);
  assert.equal(loose[0].files.chart.path, "My Song.chart");
  assert.equal(loose[0].files.stems.song.path, "my song.mp3");
  assert.equal(CH.groupSongFiles([f("My Song.chart")]).length, 0, "strict mode wants notes.*");
});

test("the STORE zip writer produces valid local and central records", () => {
  const files = [{ name: "Band - Tune/notes.chart", data: Buffer.from(C.toDotChart(C.demoChart())) }, { name: "Band - Tune/song.ogg", data: Uint8Array.from({ length: 5000 }, (_, i) => i & 255) }, { name: "Band - Tune/é.ini", data: new Uint8Array(0) }];
  const zip = Buffer.from(CH.zipStore(files, new Date(2026, 9, 8, 12, 30, 10)));
  assert.equal(CH.crc32(Buffer.from("123456789")), 0xcbf43926);
  const eocd = zip.length - 22;
  assert.equal(zip.readUInt32LE(eocd), 0x06054b50);
  const count = zip.readUInt16LE(eocd + 10);
  const cdSize = zip.readUInt32LE(eocd + 12);
  let cd = zip.readUInt32LE(eocd + 16);
  assert.equal(count, 3);
  assert.equal(cd + cdSize, eocd);
  for (const file of files) {
    assert.equal(zip.readUInt32LE(cd), 0x02014b50);
    const crc = zip.readUInt32LE(cd + 16);
    const size = zip.readUInt32LE(cd + 20);
    const nameLen = zip.readUInt16LE(cd + 28);
    const local = zip.readUInt32LE(cd + 42);
    assert.equal(zip.toString("utf8", cd + 46, cd + 46 + nameLen), file.name);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    assert.equal(zip.readUInt16LE(local + 8), 0, "stored");
    assert.equal(zip.readUInt32LE(local + 14), crc);
    const localName = zip.readUInt16LE(local + 26);
    const data = zip.subarray(local + 30 + localName, local + 30 + localName + size);
    assert.deepEqual(Buffer.from(data), Buffer.from(file.data));
    assert.equal(crc, zlib.crc32(data), "CRC-32 matches zlib");
    cd += 46 + nameLen;
  }
});
