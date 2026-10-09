"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("./arcade-lab/rhythm-core");
const { createRhythmService, rewardFor, DAILY_CAP } = require("./rhythm-service");

const chart = (notes, extra = {}) =>
  C.normalizeChart({ title: "Test", artist: "Band", resolution: 192, tempos: [{ tick: 0, bpm: 120 }], tracks: { expert: { notes, sp: extra.sp || [] } }, ...extra });

test("charts normalize, dedupe and reject empty or oversized input", () => {
  const c = chart([[192, 0, 0, 0], [192, 0, 0, 0], [96, 9, -5, 7]]);
  assert.deepEqual(c.tracks.expert.notes, [[96, 5, 0, 3], [192, 0, 0, 0]]);
  assert.equal(c.title, "Test");
  assert.throws(() => C.normalizeChart({ tracks: {} }), /at least one note/);
  assert.throws(() => chart(Array.from({ length: 6001 }, (_, i) => [i * 10, 0, 0, 0])), /more than 6000/);
  assert.equal(C.normalizeChart({ title: "<b>Hi</b>", tracks: { easy: { notes: [[0, 0, 0, 0]] } } }).title, "bHi/b");
});

test("tempo map converts ticks and seconds across tempo changes", () => {
  const c = chart([[0, 0, 0, 0]], { tempos: [{ tick: 0, bpm: 120 }, { tick: 768, bpm: 60 }], offset: 0.5 });
  const tm = C.tempoMap(c);
  assert.equal(C.tickToSec(tm, 768), 0.5 + 2);
  assert.equal(C.tickToSec(tm, 960), 0.5 + 2 + 1);
  assert.equal(Math.round(C.secToTick(tm, 3.5)), 960);
});

test("HOPOs, chords, open notes and star power phrases are resolved", () => {
  const c = chart([[0, 0, 0, 0], [48, 1, 0, 0], [48 * 2, 1, 0, 0], [192, 0, 0, 0], [192, 2, 0, 0], [384, 5, 0, 0], [432, 3, 0, 1]], { sp: [[0, 100]] });
  const notes = C.buildNotes(c, "expert");
  assert.equal(notes.length, 6);
  assert.equal(notes[1].hopo, true, "close different fret is a HOPO");
  assert.equal(notes[2].hopo, false, "same fret repeated is strummed");
  assert.equal(notes[3].gems, 2);
  assert.equal(notes[3].hopo, false, "chords are strummed");
  assert.equal(notes[4].open, true);
  assert.equal(notes[5].hopo, false, "forced flag flips a natural HOPO");
  assert.equal(notes[0].sp, 0);
  assert.equal(notes[2].spLast, true, "the last note inside a phrase completes it");
});

test("a session scores strums, anchoring, overstrums, sustains and star power", () => {
  const c = chart(
    [[0, 0, 0, 0], [192, 2, 0, 0], [384, 0, 0, 0], [384, 1, 0, 0], [576, 3, 384, 0], [1152, 4, 0, 0], [1344, 4, 0, 0]],
    { offset: 1, sp: [[0, 200]] },
  );
  const s = new C.Session(c, "expert");
  const at = (i) => s.notes[i].time;
  s.update(at(0) - 0.5);
  s.setFrets(1, at(0));
  s.strum(at(0) + 0.01);
  assert.equal(s.hits, 1);
  s.setFrets(0b101, at(1));
  s.strum(at(1));
  assert.equal(s.hits, 2, "lower frets may be anchored under a single note");
  assert.ok(s.spEnergy >= 0.25, "completing a phrase fills Overdrive");
  s.setFrets(0b111, at(2));
  s.strum(at(2));
  assert.equal(s.overstrums, 1, "chords need exactly their frets");
  s.setFrets(0b011, at(2) + 0.01);
  s.strum(at(2) + 0.02);
  assert.equal(s.hits, 3);
  s.setFrets(0b1000, at(3));
  s.strum(at(3));
  const before = s.score;
  s.update(at(3) + 0.5);
  assert.ok(s.score > before, "held sustains earn points");
  s.setFrets(0, at(3) + 0.6);
  s.update(at(3) + 0.7);
  assert.equal(s.holds.length, 0, "releasing ends the sustain");
  s.update(at(5) + 1);
  assert.equal(s.misses, 2);
  assert.equal(s.streak, 0);
  const r = s.result();
  assert.equal(r.total, 6);
  assert.equal(r.hits, 4);
  assert.equal(r.fullCombo, false);
});

test("tap style hits on fret presses and star power doubles the multiplier", () => {
  const c = chart(Array.from({ length: 40 }, (_, i) => [i * 96, i % 5, 0, 0]), { sp: [[0, 96 * 4]] });
  const s = new C.Session(c, "expert", { tapStyle: true });
  for (const n of s.notes) {
    s.update(n.time - 0.01);
    s.setFrets(0, n.time - 0.01);
    s.setFrets(n.mask, n.time);
  }
  assert.equal(s.hits, 40);
  assert.equal(s.multiplier, 4);
  s.spEnergy = 0.5;
  assert.equal(s.activateStarPower(s.time), true);
  assert.equal(s.multiplier, 8);
  for (let i = 0; i < 200; i++) s.update(s.time + 0.2);
  assert.equal(s.spActive, false, "Overdrive drains");
  assert.equal(s.stars, C.starsFor(s.score, s.totals.base));
});

test("Clone Hero .chart files round trip through import and export", () => {
  const demo = C.demoChart("atlantis");
  const back = C.parseDotChart(C.toDotChart(demo));
  assert.deepEqual(back.tracks, demo.tracks);
  assert.deepEqual(back.tempos, demo.tempos);
  assert.deepEqual(back.sections, demo.sections);
  const text = '[Song]\n{\n  Name = "Song"\n  Resolution = 480\n}\n[SyncTrack]\n{\n  0 = TS 4\n  0 = B 150000\n}\n[ExpertSingle]\n{\n  0 = N 0 0\n  0 = N 1 0\n  480 = N 7 240\n  960 = N 2 0\n  960 = N 6 0\n  960 = S 2 480\n}\n';
  const parsed = C.parseDotChart(text);
  assert.equal(parsed.resolution, 480);
  assert.equal(parsed.tempos[0].bpm, 150);
  assert.deepEqual(parsed.tracks.expert.notes, [[0, 0, 0, 0], [0, 1, 0, 0], [480, 5, 240, 0], [960, 2, 0, 2]]);
  assert.deepEqual(parsed.tracks.expert.sp, [[960, 480]]);
});

test("easier difficulties thin the grid and fold lanes", () => {
  const demo = C.demoChart();
  const counts = Object.fromEntries(Object.entries(C.chartSummary(demo).difficulties).map(([d, v]) => [d, v.notes]));
  assert.ok(counts.expert > counts.hard && counts.hard > counts.medium && counts.medium > counts.easy, JSON.stringify(counts));
  assert.ok(demo.tracks.easy.notes.every((n) => n[1] <= 2), "easy uses three lanes");
  assert.ok(demo.tracks.medium.notes.every((n) => n[1] <= 3), "medium uses four lanes");
});

test("onset detection finds a click track's tempo and drafts notes on the grid", () => {
  const rate = 22050;
  const bpm = 128;
  const samples = new Float32Array(rate * 12);
  for (let beat = 0; beat < (12 * bpm) / 60; beat++) {
    const start = Math.round((0.25 + (beat * 60) / bpm) * rate);
    for (let i = 0; i < 600 && start + i < samples.length; i++) samples[start + i] = Math.sin(i * (beat % 2 ? 0.9 : 0.3)) * Math.exp(-i / 150);
  }
  const analysis = C.detectOnsets(samples, rate);
  assert.ok(analysis.onsets.length >= 20, `found ${analysis.onsets.length} onsets`);
  const { bpm: found, offset } = C.estimateTempo(analysis);
  assert.ok(Math.abs(found - bpm) < 2 || Math.abs(found - bpm * 2) < 3 || Math.abs(found - bpm / 2) < 2, `tempo ${found}`);
  const notes = C.draftFromOnsets(analysis.onsets, { bpm: found, offset, resolution: 192, snap: 2 });
  assert.ok(notes.length >= 20);
  assert.ok(notes.every((n) => n[0] % 96 === 0 && n[1] >= 0 && n[1] <= 4));
});

test("rewards scale with hits and difficulty and stay capped", () => {
  assert.equal(rewardFor({ hits: 0, total: 0 }), 0);
  const expert = rewardFor({ hits: 200, total: 200, completed: true, fullCombo: true, difficulty: "expert" });
  const easy = rewardFor({ hits: 200, total: 200, completed: true, fullCombo: true, difficulty: "easy" });
  assert.equal(expert, 27);
  assert.ok(easy < expert);
  assert.equal(rewardFor({ hits: 6000, total: 6000, completed: true, fullCombo: true, difficulty: "expert" }), 60);
  assert.ok(DAILY_CAP >= 60);
});

function fakeService(overrides = {}) {
  const writes = [];
  const state = { earned: 0, balance: 100, charts: new Map() };
  const client = {
    async query(sql, params = []) {
      writes.push([sql.replace(/\s+/g, " ").trim().slice(0, 40), params]);
      if (/SELECT balance FROM players/.test(sql)) return { rows: [{ balance: state.balance }] };
      if (/SUM\(reward\)/.test(sql)) return { rows: [{ total: state.earned }] };
      if (/INSERT INTO rhythm_scores/.test(sql)) return { rowCount: 1, rows: [{ id: 1 }] };
      if (/UPDATE players SET balance/.test(sql)) state.balance = params[0];
      if (/count\(\*\)::integer \+ 1 AS rank/.test(sql)) return { rows: [{ rank: 3 }] };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const pool = {
    async connect() {
      return client;
    },
    async query(sql, params) {
      if (/SELECT id, owner_id, chart/.test(sql)) {
        const row = state.charts.get(params[0]);
        return { rows: row ? [row] : [] };
      }
      if (/count\(\*\)::integer AS n FROM rhythm_charts/.test(sql)) return { rows: [{ n: 0 }] };
      if (/INSERT INTO rhythm_charts/.test(sql)) {
        state.charts.set(params[0], { id: params[0], owner_id: params[1], chart: JSON.parse(params[10]), published: params[11], hidden: false });
        return { rowCount: 1 };
      }
      return client.query(sql, params);
    },
  };
  const service = createRhythmService({
    pool,
    secret: "test-secret",
    product: "atlantis",
    normalizeCoinAmount: (v, min = 0, max = 1e6) => Number(Math.max(min, Math.min(max, Number(v) || 0)).toFixed(3)),
    applyB1BonusAmount: (amount) => amount,
    getB1BonusForSteamId: async () => ({ multiplier: 1 }),
    coinMax: 1e9,
    ...overrides,
  });
  return { service, state, writes };
}

test("ranked runs are signed, timed and capped per day", async (t) => {
  const { service, state } = fakeService();
  const ticket = await service.start("player-1", { chartId: "demo", difficulty: "expert" });
  assert.equal(ticket.notes, C.chartSummary(C.demoChart("atlantis")).difficulties.expert.notes);
  await assert.rejects(service.submit("player-2", { token: ticket.token, hits: 1, misses: 0, maxStreak: 1, score: 50 }), /expired or was changed/);
  const [payload, sig] = ticket.token.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url")), total: 99999 })).toString("base64url") + "." + sig;
  await assert.rejects(service.submit("player-1", { token: forged, hits: 1, misses: 0, maxStreak: 1, score: 50 }), /expired or was changed/);
  await assert.rejects(service.submit("player-1", { token: ticket.token, hits: 10, misses: 0, maxStreak: 10, score: 500 }), /finished before the song/);
  await assert.rejects(service.submit("player-1", { token: ticket.token, hits: 9999, misses: 0, maxStreak: 1, score: 1 }), /does not match/);
  let now = JSON.parse(Buffer.from(payload, "base64url")).issuedAt + 70000;
  t.mock.method(Date, "now", () => now);
  const total = ticket.notes;
  const result = await service.submit("player-1", { token: ticket.token, hits: total, misses: 0, maxStreak: total, score: 40000, completed: true, inputDevice: "guitar" });
  assert.equal(result.fullCombo, true);
  assert.equal(result.reward, rewardFor({ hits: total, total, completed: true, fullCombo: true, difficulty: "expert" }));
  assert.equal(result.rank, 3);
  assert.equal(state.balance, 100 + result.reward);
  state.earned = DAILY_CAP - 1;
  const again = await service.start("player-1", { chartId: "demo", difficulty: "expert" });
  now += 70000;
  const capped = await service.submit("player-1", { token: again.token, hits: total, misses: 0, maxStreak: total, score: 40000 });
  assert.equal(capped.reward, 1, "the daily cap limits rewards");
});

test("publishing validates charts, names and audio references", async () => {
  const { service } = fakeService({ assertText: (text) => { if (/badword/.test(text)) throw new Error("no"); } });
  const base = { ...C.demoChart(), audio: { sha256: "a".repeat(64), name: "song.ogg", duration: 60 } };
  await assert.rejects(service.save("p", { chart: C.demoChart() }), /own audio/);
  await assert.rejects(service.save("p", { chart: { ...base, audio: {} } }), /Load the song's audio/);
  await assert.rejects(service.save("p", { chart: { ...base, title: "visit www.example.com" } }), /links/);
  await assert.rejects(service.save("p", { chart: { ...base, artist: "badword" } }), /friendly/);
  const saved = await service.save("p", { chart: base, published: true });
  assert.match(saved.id, /^[a-f0-9]{16}$/);
  const read = await service.read(saved.id);
  assert.equal(read.chart.audio.sha256, "a".repeat(64));
  await assert.rejects(service.read("not-an-id"), /not found/);
});

test("Riff Rush is wired into the arcade, policy and schema", () => {
  const root = path.join(__dirname, "..");
  const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
  const html = read("index.html");
  assert.match(html, /data-arcade-lab="rhythm"[^>]*allow="gamepad; hid; fullscreen; autoplay"/);
  assert.match(html, /rhythmPanel: 'Riff Rush'/);
  assert.match(read("support/arcade-lab/app.js"), /rhythm: \(\) => import\("\.\/rhythm\.js"\)/);
  for (const file of ["rhythm.js", "rhythm-core.js", "rhythm-audio.js", "rhythm-input.js", "rhythm-editor.js"]) assert.ok(read("server.js").includes(`'${file}'`), file);
  assert.match(read("support/start-up.sql"), /CREATE TABLE IF NOT EXISTS public\.rhythm_scores/);
  // Atlantis also ships a migration and an HTTP allowlist; Omerta uses start-up.sql only.
  if (!fs.existsSync(path.join(__dirname, "atlantis-policy.js"))) return;
  assert.match(read("supabase/migrations/20261007160000_riff_rush.sql"), /atlantis_runtime/);
  const previous = process.env.PRODUCT_PROFILE;
  process.env.PRODUCT_PROFILE = "atlantis";
  delete require.cache[require.resolve("./atlantis-policy")];
  const policy = require("./atlantis-policy");
  for (const route of ["/arcade-lab/rhythm", "/arcade-assets/rhythm-core.js", "/api/rhythm/charts", "/api/rhythm/charts/demo/scores", "/api/rhythm/charts/0123456789abcdef", "/api/rhythm/charts/0123456789abcdef/unpublish", "/api/rhythm/runs/start", "/api/rhythm/runs/submit"]) assert.ok(policy.httpAllowed(route), route);
  assert.equal(policy.httpAllowed("/api/rhythm/charts/../../admin"), false);
  assert.ok(policy.games.has("rhythm"));
  process.env.PRODUCT_PROFILE = previous;
  delete require.cache[require.resolve("./atlantis-policy")];
});

test("Xbox 360 Guitar Hero guitars and DolphinBar joysticks are recognised", async () => {
  const { looksLikeXinputGuitar, isDolphinBar, detectPreset } = await import(require("node:url").pathToFileURL(path.join(__dirname, "arcade-lab", "rhythm-input.js")).href);
  const xinput = { id: "Xbox 360 Controller (XInput STANDARD GAMEPAD)", mapping: "standard", axes: [0, 0, -1, 0] };
  assert.equal(looksLikeXinputGuitar(xinput), true, "whammy resting at -1");
  assert.equal(looksLikeXinputGuitar({ ...xinput, axes: [0, 0, 0.02, -0.01] }), false, "a gamepad's right stick rests at 0");
  assert.equal(detectPreset({ ...xinput, axes: [0, 0, 0, 0] }), "gamepad");
  assert.equal(isDolphinBar({ id: "USB Joystick (Vendor: 0079 Product: 1803)" }), true);
  assert.equal(isDolphinBar({ id: "Guitar Hero3 for PlayStation (R) 3 (Vendor: 12ba Product: 0100)" }), false);
  assert.equal(detectPreset({ id: "Guitar Hero3 for PlayStation (R) 3 (Vendor: 12ba Product: 0100)", mapping: "" }), "redoctane");
});

test("sections, practice slices, mirror, all strums and the run breakdown", () => {
  const S = require("./arcade-lab/rhythm-songs.js");
  const chart = S.chart(S.ids().find((id) => /mountain/.test(id)));
  const ranges = C.sectionRanges(chart);
  assert.ok(ranges.length > 4);
  ranges.forEach((r, i) => i && assert.equal(r.start, ranges[i - 1].end, "sections are contiguous"));
  const part = ranges[2];
  const sliced = new C.Session(C.sliceChart(chart, part.tick, part.endTick), "expert");
  assert.ok(sliced.notes.length > 0);
  assert.ok(sliced.notes.every((n) => n.tick >= part.tick && n.tick < part.endTick && n.end <= part.end + 1e-6), "slice keeps only that part, sustains clipped");
  const full = new C.Session(chart, "expert");
  const mirrored = new C.Session(C.mirrorChart(chart), "expert");
  full.notes.forEach((n, i) => {
    const m = mirrored.notes[i];
    if (n.open) return assert.equal(m.open, true);
    for (let lane = 0; lane < 5; lane++) assert.equal(!!(m.mask & (1 << (4 - lane))), !!(n.mask & (1 << lane)));
  });
  // All strums, on a built-in that has hammer-ons or taps to remove.
  const legato = S.ids().map((id) => S.chart(id)).find((c) => new C.Session(c, "expert").notes.some((n) => n.hopo || n.tap));
  assert.ok(new C.Session(legato, "expert", { allStrum: true }).notes.every((n) => !n.hopo && !n.tap));
  // 20 ms late on every note in all sections but one.
  full.notes.forEach((n) => {
    if (n.tick >= part.tick && n.tick < part.endTick) return;
    n.hit = true;
    n.hitAt = n.time + 0.02;
  });
  const b = C.runBreakdown(full, chart);
  assert.equal(b.mean, 20);
  assert.equal(b.weakest.name, part.name);
  assert.equal(b.bins.reduce((sum, bin) => sum + bin.count, 0), full.notes.filter((n) => n.hit).length);
  assert.ok(b.sections.find((s) => s.name === part.name).hits === 0);
});
