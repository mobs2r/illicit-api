"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("./arcade-lab/rhythm-core");
const S = require("./arcade-lab/rhythm-songs");
const { createRhythmService, rewardFor, RUN_CAP, DAILY_CAP } = require("./rhythm-service");

const ids = S.ids();
const CAPS = { hard: { lanes: 5, chord: 3, nps: 6, gap: 48 }, medium: { lanes: 4, chord: 2, nps: 4, gap: 96 }, easy: { lanes: 3, chord: 1, nps: 2.5, gap: 192 } };
const peakNps = (notes) => {
  let peak = 0;
  for (let a = 0, b = 0; b < notes.length; b++) {
    while (notes[b].time - notes[a].time >= 2) a++;
    peak = Math.max(peak, b - a + 1);
  }
  return peak / 2;
};

test("the setlist has seven valid, unique, credited built-ins on a difficulty ladder", () => {
  assert.equal(ids.length, 7);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^bi-[a-z0-9-]{3,40}$/);
  const list = S.list();
  assert.deepEqual(list.map((s) => s.tier), [1, 2, 3, 4, 5, 6, 7]);
  for (const s of list) {
    assert.ok(s.title && s.composer && s.work && s.genre && s.tierLabel, s.id);
    assert.match(s.credit, /\(public domain\), arranged by Illicit Arcade$/);
    assert.ok(s.year >= 1600 && s.year <= 1928, `${s.id} composed ${s.year}`);
    assert.ok(s.hue >= 0 && s.hue < 360);
    assert.ok(s.duration >= 90 && s.duration <= 180, `${s.id} lasts ${s.duration}s`);
    assert.deepEqual(Object.keys(s.difficulties), C.DIFFICULTIES);
  }
  assert.equal(S.chart("bi-missing-song"), null);
  assert.equal(S.has("demo"), false);
});

test("every song normalizes and points its audio at itself", () => {
  for (const id of ids) {
    const chart = S.chart(id);
    assert.deepEqual(C.normalizeChart(chart), chart, id);
    assert.equal(chart.audio.builtin, id);
    assert.equal(chart.resolution, 192);
    assert.ok(chart.sections.length >= 5 && chart.sections[0].name === "Count-in");
    assert.deepEqual(C.parseDotChart(C.toDotChart(chart)).tracks, chart.tracks, `${id} survives .chart export`);
    // Callers get copies, never the cached chart.
    chart.tracks.expert.notes.length = 0;
    assert.ok(S.chart(id).tracks.expert.notes.length > 0);
  }
  assert.equal(C.normalizeChart({ audio: { builtin: "bi-x" }, tracks: { easy: { notes: [[0, 0, 0, 0]] } } }).audio.builtin, undefined, "short ids are not built-ins");
});

test("chart and audio come from the same score", () => {
  for (const id of ids) {
    const score = S.score(id);
    const chart = S.chart(id);
    const ticks = [...new Set(chart.tracks.expert.notes.map((n) => n[0]))];
    assert.deepEqual(ticks, score.lead.map((n) => n.tick), id);
    assert.deepEqual(score.tempos, chart.tempos);
    for (const part of ["bass", "drums"]) assert.ok(score[part].length > 50, `${id} has ${part}`);
    assert.ok(score.drums.every((d) => ["kick", "snare", "hat", "ohat", "ride", "crash", "tom", "ftom", "stick"].includes(d.kind)));
    assert.ok(Math.abs(score.duration - chart.audio.duration) < 0.01);
    assert.ok(score.duration >= C.chartEnd(chart) + 1, `${id} audio outlasts its last note`);
  }
});

test("difficulties respect lane, chord, spacing and notes-per-second caps", () => {
  for (const id of ids) {
    const chart = S.chart(id);
    const counts = {};
    for (const diff of C.DIFFICULTIES) {
      const notes = C.buildNotes(chart, diff);
      counts[diff] = notes.length;
      const cap = CAPS[diff];
      if (!cap) continue;
      const where = `${id} ${diff}`;
      assert.ok(peakNps(notes) <= cap.nps, `${where} peaks at ${peakNps(notes)} nps`);
      assert.ok(notes.every((n) => n.gems <= cap.chord), `${where} chord size`);
      assert.ok(chart.tracks[diff].notes.every((n) => n[1] < cap.lanes || (n[1] === C.OPEN && diff !== "easy")), `${where} lanes`);
      assert.ok(notes.every((n, i) => !i || n.tick - notes[i - 1].tick >= cap.gap), `${where} spacing`);
      if (diff !== "hard") assert.ok(notes.every((n) => !n.tap), `${where} has no taps`);
    }
    assert.ok(counts.expert >= counts.hard && counts.hard >= counts.medium && counts.medium >= counts.easy && counts.expert > counts.easy, `${id} ${JSON.stringify(counts)}`);
    const easy = C.buildNotes(chart, "easy");
    const quarters = easy.filter((n, i) => i && n.tick - easy[i - 1].tick >= 192).length;
    assert.ok(quarters / easy.length > 0.9, `${id} easy is mostly quarter notes or slower`);
  }
});

test("sustains never run into the next note and Overdrive is on every difficulty", () => {
  for (const id of ids) {
    const chart = S.chart(id);
    for (const diff of C.DIFFICULTIES) {
      const { notes, sp } = chart.tracks[diff];
      const ticks = [...new Set(notes.map((n) => n[0]))];
      for (const [tick, lane, len] of notes) {
        if (!len) continue;
        assert.ok(len > 48, `${id} ${diff} sustain at ${tick} is long enough to read`);
        const next = ticks.find((t) => t > tick);
        if (next !== undefined) assert.ok(tick + len < next, `${id} ${diff} sustain at ${tick} lane ${lane} overlaps ${next}`);
      }
      assert.ok(sp.length >= 4, `${id} ${diff} has Overdrive phrases`);
      for (const [start, len] of sp) assert.ok(notes.some((n) => n[0] >= start && n[0] < start + len), `${id} ${diff} phrase at ${start} has notes`);
    }
  }
});

test("arrangements use the guitar vocabulary", () => {
  const expert = (id) => C.buildNotes(S.chart(id), "expert");
  const has = (id, fn) => expert(id).some(fn);
  assert.ok(has("bi-toccata-in-distortion", (n) => n.open), "Toccata pedal tones are open notes");
  assert.ok(has("bi-fur-elise-fury", (n) => n.open), "Für Elise riff uses open A");
  assert.ok(has("bi-toccata-in-distortion", (n) => n.gems === 3 && n.end > n.time), "Toccata has sustained three-note chords");
  for (const id of ["bi-moonlight-shred", "bi-bumblebee-blitz", "bi-toccata-in-distortion"]) assert.ok(has(id, (n) => n.tap), `${id} has taps`);
  const elise = expert("bi-fur-elise-fury");
  assert.ok(elise.filter((n) => n.hopo).length > elise.length / 3, "Für Elise is HOPO-friendly");
  for (const id of ids) {
    const notes = expert(id);
    assert.ok(notes.some((n) => n.gems > 1), `${id} has chords`);
    assert.ok(notes.some((n) => n.end > n.time), `${id} has sustains`);
    const lanes = new Set(notes.flatMap((n) => [0, 1, 2, 3, 4].filter((l) => n.mask & (1 << l))));
    assert.equal(lanes.size, 5, `${id} uses all five frets`);
  }
  const nps = Object.fromEntries(S.list().map((s) => [s.id, s.difficulties.expert.nps]));
  assert.ok(nps["bi-bumblebee-blitz"] === Math.max(...Object.values(nps)), "Bumblebee is the densest chart");
});

test("contour mapping follows the melody", () => {
  const lanes = (id, section, count) => {
    const chart = S.chart(id);
    const start = chart.sections.find((s) => s.name === section).tick;
    return C.buildNotes(chart, "expert")
      .filter((n) => n.tick >= start)
      .slice(0, count)
      .map((n) => C.highest(n.mask));
  };
  // Ode to Joy: F# F# G A A G F# E D D E F# — repeats share a fret, steps move one.
  assert.deepEqual(lanes("bi-ode-to-overdrive", "Verse 1", 12), [2, 2, 3, 4, 4, 3, 2, 1, 0, 0, 1, 2]);
  // Mountain King: B C# D E F# rises across the highway.
  assert.deepEqual(lanes("bi-mountain-king-mayhem", "Footsteps", 5), [0, 1, 2, 3, 4]);
  // Every expert step keeps the direction of the pitch outside of long-run resets.
  const shape = C.contourLanes([60, 62, 64, 62, 60, 60, 67, 72], 5);
  for (let i = 1; i < shape.length; i++) {
    const d = [60, 62, 64, 62, 60, 60, 67, 72][i] - [60, 62, 64, 62, 60, 60, 67, 72][i - 1];
    assert.equal(Math.sign(shape[i] - shape[i - 1]), Math.sign(d), JSON.stringify(shape));
  }
});

test("Mountain King accelerates from 100 to 190 BPM", () => {
  const chart = S.chart("bi-mountain-king-mayhem");
  const bpms = chart.tempos.map((t) => t.bpm);
  assert.equal(bpms[0], 100);
  assert.equal(bpms[bpms.length - 1], 190);
  assert.ok(bpms.length >= 6 && bpms.every((b, i) => !i || b > bpms[i - 1]), JSON.stringify(bpms));
  const meta = S.meta("bi-mountain-king-mayhem");
  assert.equal(meta.bpmMin, 100);
  assert.equal(meta.bpmMax, 190);
});

// Plays a chart with perfect inputs: frets at each note, strums unless the
// note is a HOPO or tap, Overdrive as soon as it is ready.
function perfectRun(chart, diff) {
  const s = new C.Session(chart, diff);
  let usedOverdrive = false;
  for (const n of s.notes) {
    s.update(n.time - 0.03, 1);
    if (s.activateStarPower(n.time - 0.03)) usedOverdrive = true;
    const mask = n.open ? 0 : n.mask;
    if (n.tap || n.hopo) s.setFrets(mask, n.time);
    else {
      s.setFrets(mask, n.time - 0.005);
      s.strum(n.time);
    }
  }
  const last = s.notes[s.notes.length - 1];
  for (let t = last.time; t < Math.max(last.end, last.time) + 1; t += 0.05) s.update(t, 1);
  return { s, result: s.result(), usedOverdrive };
}

test("every chart can be played to a full combo with sane scores", () => {
  for (const id of ids) {
    const chart = S.chart(id);
    for (const diff of C.DIFFICULTIES) {
      const { s, result, usedOverdrive } = perfectRun(chart, diff);
      const where = `${id} ${diff}`;
      assert.equal(result.fullCombo, true, `${where}: ${result.hits}/${result.total}, ${result.overstrums} overstrums`);
      assert.equal(result.overstrums, 0, where);
      assert.equal(result.maxStreak, result.total, where);
      assert.equal(result.stars, 5, `${where} earns five stars`);
      assert.ok(usedOverdrive, `${where} fills Overdrive`);
      assert.ok(result.score > s.totals.base * 3 && result.score <= s.totals.max, `${where} score ${result.score} of ${s.totals.max}`);
    }
  }
  // A sloppy run (every third note missed) is not a full combo and earns fewer stars.
  const chart = S.chart("bi-canon-riot");
  const s = new C.Session(chart, "medium");
  s.notes.forEach((n, i) => {
    s.update(n.time - 0.03);
    if (i % 3 === 0) return;
    s.setFrets(n.open ? 0 : n.mask, n.time - 0.005);
    s.strum(n.time);
  });
  s.update(1e4);
  assert.equal(s.result().fullCombo, false);
  assert.ok(s.result().stars < 5);
});

test("rewards scale with notes and difficulty, with diminishing returns and caps", () => {
  const full = (hits, difficulty = "expert", seconds) => rewardFor({ hits, total: hits, completed: true, fullCombo: true, difficulty, seconds });
  assert.equal(full(200), 27, "unchanged for a 200-note expert full combo");
  assert.ok(full(400) > full(200) && full(400) < 2 * full(200), "more notes earn more, but less than linearly");
  assert.ok(full(660) - full(440) < full(440) - full(220), "each extra note is worth a little less");
  assert.equal(full(20000), RUN_CAP);
  assert.ok(full(300, "easy") < full(300, "medium") && full(300, "medium") < full(300, "hard") && full(300, "hard") < full(300, "expert"));
  assert.ok(full(40, "expert", 10) < full(40, "expert", 60) / 2, "very short charts earn a smaller completion bonus");
  assert.equal(full(300, "expert", 45), full(300, "expert"));
  const quit = rewardFor({ hits: 100, total: 600, completed: false, difficulty: "expert" });
  assert.equal(quit, 5);
  assert.ok(quit < full(100) / 2, "quitting early never pays better than finishing");
  // Across the setlist a perfect expert run pays 25-45 coins: long songs earn
  // more, short ones are not starved.
  for (const s of S.list()) {
    const d = s.difficulties.expert;
    const reward = full(d.notes, "expert", s.duration);
    assert.ok(reward >= 25 && reward <= 45, `${s.id} pays ${reward}`);
  }
  assert.ok(DAILY_CAP === 400 && RUN_CAP === 60);
});

function fakeService() {
  const state = { earned: 0, balance: 100, inserted: [], plays: 0 };
  const client = {
    async query(sql, params = []) {
      if (/SELECT balance FROM players/.test(sql)) return { rows: [{ balance: state.balance }] };
      if (/SUM\(reward\)/.test(sql)) return { rows: [{ total: state.earned }] };
      if (/INSERT INTO rhythm_scores/.test(sql)) {
        state.inserted.push(params);
        return { rowCount: 1, rows: [{ id: 1 }] };
      }
      if (/UPDATE players SET balance/.test(sql)) state.balance = params[0];
      if (/UPDATE rhythm_charts SET plays/.test(sql)) state.plays++;
      if (/count\(\*\)::integer \+ 1 AS rank/.test(sql)) return { rows: [{ rank: 1 }] };
      if (/FROM rhythm_scores WHERE chart_id=\$1/.test(sql)) return { rows: [{ score: 1234, stars: 5, full_combo: true, accuracy: "1", username: "Ann", avatar: "" }] };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const pool = { connect: async () => client, query: (sql, params) => client.query(sql, params) };
  const service = createRhythmService({
    pool,
    secret: "test-secret",
    normalizeCoinAmount: (v, min = 0, max = 1e6) => Number(Math.max(min, Math.min(max, Number(v) || 0)).toFixed(3)),
    applyB1BonusAmount: (amount) => amount,
    getB1BonusForSteamId: async () => ({ multiplier: 1 }),
    coinMax: 1e9,
  });
  return { service, state };
}

test("ranked runs work on built-in songs", async (t) => {
  const { service, state } = fakeService();
  const id = "bi-bumblebee-blitz";
  const read = await service.read(id);
  assert.deepEqual(read.chart, S.chart(id));
  assert.equal((await service.scores(id, "hard")).scores[0].username, "Ann");
  await assert.rejects(service.read("bi-not-a-real-song"), /not found/);
  await assert.rejects(service.scores("bi-../../etc", "expert"), /not found/);
  await assert.rejects(service.start("p1", { chartId: "bi-not-a-real-song", difficulty: "easy" }), /not found/);
  const ticket = await service.start("p1", { chartId: id, difficulty: "hard" });
  const summary = C.chartSummary(S.chart(id)).difficulties.hard;
  assert.equal(ticket.notes, summary.notes);
  const issuedAt = JSON.parse(Buffer.from(ticket.token.split(".")[0], "base64url")).issuedAt;
  t.mock.method(Date, "now", () => issuedAt + (summary.end + 1) * 1000);
  const total = ticket.notes;
  const result = await service.submit("p1", { token: ticket.token, hits: total, misses: 0, maxStreak: total, score: 30000, inputDevice: "guitar" });
  assert.equal(result.fullCombo, true);
  assert.equal(result.reward, rewardFor({ hits: total, total, completed: true, fullCombo: true, difficulty: "hard", seconds: summary.end - summary.start }));
  assert.equal(state.inserted[0][1], id, "the score row keeps the built-in id");
  assert.equal(state.plays, 0, "built-ins have no community play counter");
  assert.equal(state.balance, 100 + result.reward);
});

test("the schema accepts built-in ids idempotently", () => {
  const sql = fs.readFileSync(path.join(__dirname, "start-up.sql"), "utf8");
  const check = "CHECK (chart_id = 'demo' OR chart_id ~ '^bi-[a-z0-9-]{3,40}$' OR chart_id ~ '^[a-f0-9]{16}$')";
  assert.ok(sql.includes(`chart_id text NOT NULL CONSTRAINT rhythm_scores_chart_id_check ${check}`), "fresh installs");
  assert.ok(sql.includes("ALTER TABLE public.rhythm_scores DROP CONSTRAINT IF EXISTS rhythm_scores_chart_id_check;"), "existing installs");
  assert.ok(sql.includes(`ALTER TABLE public.rhythm_scores ADD CONSTRAINT rhythm_scores_chart_id_check\n  ${check};`));
  const pattern = /^bi-[a-z0-9-]{3,40}$/;
  for (const id of ids) assert.match(id, pattern);
});

test("the notation parser counts beats exactly", () => {
  const { events, length } = S.parseLine("e5:16 d#5 r:8 c4+e4+g4:4. bb3:32 a3:8t (g3 f3)*2");
  assert.deepEqual(events.map((e) => e.d), [48, 48, 96, 288, 24, 64, 64, 64, 64, 64]);
  assert.equal(length, 824);
  assert.deepEqual(events[3].p, [60, 64, 67]);
  assert.deepEqual(events[4].p, [58]);
  assert.equal(S.transpose("e#4:8 c#5 bb3", 12), "f5:8 c#6 a#4");
  assert.deepEqual(S.parseChords("Am:2 G#7/B# x:4 D").events.map((c) => [c.t, c.d, c.root, c.bass]), [[0, 384, 9, 9], [384, 384, 8, 0], [960, 192, 2, 2]]);
});

// rhythm-audio.js is a browser module without imports; load it from a data
// URL so its pure DSP runs here on any supported Node.
const loadAudio = () => import("data:text/javascript;base64," + fs.readFileSync(path.join(__dirname, "arcade-lab", "rhythm-audio.js")).toString("base64"));

test("songs synthesize loud, unclipped stems that follow the chart", async () => {
  const audio = await loadAudio();
  const id = "bi-fur-elise-fury";
  const score = S.score(id);
  const rate = 16000;
  const started = Date.now();
  const mix = await audio.mixSong(score, { rate });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 15000, `rendered in ${elapsed} ms`);
  assert.equal(mix.length, Math.ceil(score.duration * rate));
  let peak = 0;
  let energy = 0;
  let finite = true;
  for (let c = 0; c < 2; c++)
    for (let i = 0; i < mix.length; i++) {
      const v = mix.main[c][i] + mix.guitar[c][i];
      if (!Number.isFinite(v)) finite = false;
      peak = Math.max(peak, Math.abs(v));
      energy += v * v;
    }
  assert.ok(finite);
  assert.ok(peak <= 0.891 && peak > 0.6, `peak ${peak}`);
  const rmsDb = 10 * Math.log10(energy / (2 * mix.length));
  assert.ok(rmsDb > -20 && rmsDb < -10, `rms ${rmsDb.toFixed(1)} dBFS`);
  // The guitar stem is silent before the first lead note and plays its pitch.
  const tm = C.tempoMap(S.chart(id));
  const first = Math.floor(C.tickToSec(tm, score.lead[0].tick) * rate) - 64;
  assert.ok(mix.guitar[0].subarray(0, first).every((v) => Math.abs(v) < 1e-4), "no lead before the first note");
  const long = score.lead.find((n) => n.pitches.length === 1 && C.tickToSec(tm, n.tick + n.len) - C.tickToSec(tm, n.tick) > 0.4);
  const from = Math.round((C.tickToSec(tm, long.tick) + 0.1) * rate);
  const d = mix.guitar[0];
  const ac = (lag) => {
    let s = 0;
    for (let i = 0; i < 2048; i++) s += d[from + i] * d[from + i + lag];
    return s;
  };
  const values = Array.from({ length: 400 }, (_, lag) => (lag < 8 ? -Infinity : ac(lag)));
  const top = Math.max(...values);
  let lag = 8;
  while (!(values[lag] > 0.85 * top && values[lag] >= values[lag - 1] && values[lag] >= values[lag + 1])) lag++;
  const expected = 440 * Math.pow(2, (long.pitches[0] - 69) / 12);
  assert.ok(Math.abs(1200 * Math.log2(rate / lag / expected)) < 60, `heard ${(rate / lag).toFixed(1)} Hz, wanted ${expected.toFixed(1)} Hz`);
  // Renders are deterministic, and the demo renders through the same mixer.
  const again = await audio.mixSong(score, { rate });
  assert.deepEqual(again.main[0].subarray(rate * 30, rate * 31), mix.main[0].subarray(rate * 30, rate * 31));
  const demo = await audio.mixSong(audio.demoScore(C.demoSong()), { rate: 8000 });
  assert.ok(demo.peak <= 0.891 && demo.peak > 0.5);
});
