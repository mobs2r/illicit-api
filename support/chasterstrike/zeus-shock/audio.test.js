'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

const { createMonitor, judgeStereo, loadReferenceDir, readWav, rms, writeWav } = require('./audio');
const { loadLoopback, startSystemLoopback } = require('./capture');
const { normalizeConfig } = require('./config');
const { createCorrelator } = require('./correlate');
const { diffGsi } = require('./detect');
const { CANDIDATES, EXCLUDED, parseSoundEvents, roleForPath } = require('./sounds');

const RATE = 16000;
const WEARER = '76561197960265839';
const ENEMY = '76561197960265950';

function lcg(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function peakNormalize(samples, target) {
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak === 0) return samples;
  for (let i = 0; i < samples.length; i += 1) samples[i] /= peak / target;
  return samples;
}

function synthZap(seconds = 0.22) {
  const n = Math.floor(RATE * seconds);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / RATE;
    const env = Math.exp(-t * 12) * Math.min(1, t / 0.008);
    const am = 0.55 + 0.45 * Math.sin(2 * Math.PI * 73 * t);
    const tone = Math.sin(2 * Math.PI * 1480 * t)
      + 0.75 * Math.sin(2 * Math.PI * 3720 * t)
      + 0.4 * Math.sin(2 * Math.PI * 6340 * t);
    out[i] = env * am * tone;
  }
  return peakNormalize(out, 0.8);
}

function synthShoot(seconds = 0.07) {
  const rand = lcg(99);
  const n = Math.floor(RATE * seconds);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / RATE;
    const env = Math.exp(-t * 55);
    out[i] = env * ((rand() * 2 - 1) * 0.9 + 0.35 * Math.sin(2 * Math.PI * 210 * t));
  }
  return peakNormalize(out, 0.8);
}

function synthVoice(seconds) {
  const n = Math.floor(RATE * seconds);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / RATE;
    let tone = 0;
    for (let h = 1; h <= 6; h += 1) tone += Math.sin(2 * Math.PI * 170 * h * t) / h;
    out[i] = (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t)) * tone;
  }
  return peakNormalize(out, 0.45);
}

function synthNoise(seconds, seed) {
  const rand = lcg(seed);
  const n = Math.floor(RATE * seconds);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) out[i] = (rand() * 2 - 1) * 0.3;
  return out;
}

function synthTone(seconds, freq, gain) {
  const n = Math.floor(RATE * seconds);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) out[i] = Math.sin((2 * Math.PI * freq * i) / RATE) * gain;
  return out;
}

function place(extra, atSeconds, totalSeconds, gain = 1) {
  const out = new Float64Array(Math.floor(RATE * totalSeconds));
  const offset = Math.floor(RATE * atSeconds);
  for (let i = 0; i < extra.length; i += 1) {
    const j = offset + i;
    if (j >= 0 && j < out.length) out[j] += extra[i] * gain;
  }
  return out;
}

function add(base, extra, gain = 1) {
  const out = new Float64Array(base);
  const n = Math.min(out.length, extra.length);
  for (let i = 0; i < n; i += 1) out[i] += extra[i] * gain;
  return out;
}

function centered(mid) {
  return { left: mid, right: Float64Array.from(mid) };
}

function referencesOf(zap, shoot) {
  return [
    { name: 'taser_hit', role: 'hit', arms: true, sampleRate: RATE, samples: zap },
    { name: 'taser_shoot', role: 'shoot', arms: false, sampleRate: RATE, samples: shoot }
  ];
}

function judge(mid, refs, fullLevelRms, right) {
  const stereo = right ? { left: mid, right } : centered(mid);
  return judgeStereo({
    left: stereo.left,
    right: stereo.right,
    sampleRate: RATE,
    references: refs,
    fullLevelRms,
    thresholds: {}
  });
}

function gate(decision, id) {
  return decision.checks.find((item) => item.id === id);
}

function gsi({ health = 100, deaths = 0, prevHealth, prevDeaths, playerSteam, playerName } = {}) {
  const payload = {
    provider: { name: 'Counter-Strike 2', appid: 730, steamid: WEARER },
    player: {
      steamid: playerSteam || WEARER,
      name: playerName || 'Wearer',
      state: { health },
      match_stats: { deaths }
    }
  };
  if (prevHealth != null || prevDeaths != null) {
    payload.previously = { player: {} };
    if (prevHealth != null) payload.previously.player.state = { health: prevHealth };
    if (prevDeaths != null) payload.previously.player.match_stats = { deaths: prevDeaths };
  }
  return payload;
}

function passedReport(overrides = {}) {
  return {
    name: 'taser_hit',
    score: 0.95,
    qualified: true,
    nearMiss: false,
    ild: 0.01,
    itdMs: 0,
    levelRatio: 1,
    checks: [
      { id: 'identity', pass: true, detail: 'hit' },
      { id: 'center', pass: true, detail: 'center' },
      { id: 'level', pass: true, detail: 'level' },
      { id: 'mix', pass: true, detail: 'mix' }
    ],
    ...overrides
  };
}

test('catalog arms only the victim hit and rejects fire, handling, and generic death', () => {
  const hit = CANDIDATES.find((item) => item.vpk.endsWith('taser_hit.vsnd_c'));
  const shoot = CANDIDATES.find((item) => item.vpk.endsWith('taser_shoot.vsnd_c'));
  assert.equal(hit.arms, true);
  assert.equal(shoot.arms, false);
  assert.equal(CANDIDATES.filter((item) => item.arms).length, 1);
  assert.equal(roleForPath('sounds/weapons/taser/taser_shoot.vsnd_c').arms, false);
  assert.equal(roleForPath('sounds/weapons/taser/taser_hit.vsnd_c').arms, true);
  assert.equal(roleForPath('sounds/player/death3.vsnd_c').arms, false);
  assert.ok(EXCLUDED.some((item) => item.vpk.includes('death3')));
  const parsed = parseSoundEvents(`
    Weapon_Taser.Single = { vsnd_files_track_01 = "sounds/weapons/taser/taser_shoot.vsnd" }
    Weapon_Taser.Hit = { vsnd_files = "sounds/weapons/taser/taser_hit.vsnd" }
    Player.Death = { vsnd_files = "sounds/player/death3.vsnd" }
  `);
  const byEvent = Object.fromEntries(parsed.map((item) => [item.event, item]));
  assert.equal(byEvent['Weapon_Taser.Single'].arms, false);
  assert.equal(byEvent['Weapon_Taser.Hit'].arms, true);
  assert.equal(byEvent['Player.Death'].arms, false);
});

test('fingerprint qualifies a centered full-level zap and rejects the other mixes', () => {
  const zap = synthZap();
  const shoot = synthShoot();
  const refs = referencesOf(zap, shoot);
  const full = rms(zap);
  const clean = judge(place(zap, 0.25, 0.8), refs, full);
  const quiet = judge(place(zap, 0.25, 0.8, 0.3), refs, full);
  const noise = judge(synthNoise(0.8, 7), refs, full);
  const voice = judge(add(synthNoise(0.8, 3), synthVoice(0.8), 1), refs, full);
  const shot = judge(place(shoot, 0.3, 0.8), refs, full);
  const mixed = judge(add(add(place(zap, 0.25, 0.8), synthNoise(0.8, 11), 0.35), synthVoice(0.8), 0.25), refs, full);
  assert.equal(clean.qualified, true, clean.checks.map((item) => `${item.id}:${item.pass}`).join(' '));
  assert.ok(clean.score >= 0.82, `clean score ${clean.score}`);
  assert.equal(gate(clean, 'identity').pass, true);
  assert.equal(gate(clean, 'center').pass, true);
  assert.equal(gate(clean, 'level').pass, true);
  assert.equal(quiet.qualified, false);
  assert.equal(gate(quiet, 'identity').pass, true, `quiet score ${quiet.score}`);
  assert.equal(gate(quiet, 'level').pass, false);
  assert.equal(noise.qualified, false);
  assert.ok(noise.score < 0.82, `noise score ${noise.score}`);
  assert.equal(voice.qualified, false);
  assert.ok(voice.score < clean.score - 0.15, `voice ${voice.score} clean ${clean.score}`);
  assert.equal(shot.qualified, false, `shoot score ${shot.score} other ${shot.otherScore}`);
  assert.ok(mixed.score > voice.score + 0.1, `mixed ${mixed.score} voice ${voice.score}`);
  assert.equal(mixed.qualified, false);
});

test('pan, delay, and a mono-looking mix fail closed', () => {
  const zap = synthZap();
  const refs = referencesOf(zap, synthShoot());
  const full = rms(zap);
  const mid = place(zap, 0.25, 0.8);
  const pannedRight = new Float64Array(mid.length);
  for (let i = 0; i < mid.length; i += 1) pannedRight[i] = mid[i] * 0.45;
  const panned = judge(mid, refs, full, pannedRight);
  assert.equal(panned.qualified, false);
  assert.equal(gate(panned, 'center').pass, false);

  const delayed = new Float64Array(mid.length);
  for (let i = 6; i < mid.length; i += 1) delayed[i] = mid[i - 6];
  const late = judge(mid, refs, full, delayed);
  assert.equal(late.qualified, false);
  assert.equal(gate(late, 'center').pass, false);

  const tone = synthTone(0.4, 500, 0.7);
  const withCenteredOther = new Float64Array(Math.floor(RATE * 1.4));
  withCenteredOther.set(tone, 0);
  withCenteredOther.set(zap, Math.floor(RATE * 0.95));
  const monoMix = judge(withCenteredOther, refs, full);
  assert.equal(monoMix.qualified, false);
  assert.equal(gate(monoMix, 'mix').pass, false);

  const sided = new Float64Array(tone.length);
  for (let i = 0; i < tone.length; i += 1) sided[i] = tone[i] * 0.1;
  const left = new Float64Array(withCenteredOther);
  const right = new Float64Array(withCenteredOther);
  right.set(sided, 0);
  const spatial = judge(left, refs, full, right);
  assert.equal(gate(spatial, 'mix').pass, true, spatial.checks.map((item) => `${item.id}:${item.detail}`).join(' | '));
  assert.equal(spatial.qualified, true, spatial.checks.map((item) => `${item.id}:${item.pass}:${item.detail}`).join(' | '));
});

test('wav round-trip and reference loading refuse to arm a fire clip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-wav-'));
  const zap = synthZap(0.1);
  writeWav(path.join(dir, 'hit-zap.wav'), zap, RATE);
  const read = readWav(path.join(dir, 'hit-zap.wav'));
  assert.equal(read.sampleRate, RATE);
  assert.ok(Math.abs(rms(read.left) - rms(zap)) < 0.02);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    files: [
      { name: 'taser_hit', role: 'hit', arms: true, file: 'hit-zap.wav' },
      { name: 'taser_shoot', role: 'shoot', arms: true, file: 'hit-zap.wav' }
    ]
  }));
  const loaded = loadReferenceDir(dir);
  assert.equal(loaded.arming.length, 1);
  assert.equal(loaded.arming[0].role, 'hit');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('monitor timestamps the zap inside the buffer', () => {
  const zap = synthZap();
  const refs = referencesOf(zap, synthShoot());
  const reports = [];
  const monitor = createMonitor({
    references: refs,
    fullLevelRms: rms(zap),
    minIntervalMs: 0,
    onReport: (decision) => reports.push(decision)
  });
  const lead = place(zap, 0.2, 0.7);
  const decision = monitor.push(lead, Float64Array.from(lead), RATE, 5000);
  assert.equal(decision.qualified, true, decision.checks.map((item) => `${item.id}:${item.pass}:${item.detail}`).join(' | '));
  assert.ok(Math.abs(decision.at - (5000 - 500)) < 80, `at ${decision.at} offset ${decision.offsetSeconds}`);
  const pcm = Buffer.alloc(480 * 4);
  for (let i = 0; i < 480; i += 1) {
    pcm.writeInt16LE(1000, i * 4);
    pcm.writeInt16LE(1000, i * 4 + 2);
  }
  const decoded = monitor.pushS16le(pcm, 6000);
  assert.equal(decoded.sampleRate || 48000, 48000);
});

test('gsi audio eligibility requires one health step and deaths + 1', () => {
  let state = diffGsi(null, gsi({ health: 100, deaths: 1 })).state;
  const dropped = diffGsi(state, gsi({ health: 0, deaths: 1, prevHealth: 100 }));
  assert.ok(dropped.death);
  assert.equal(dropped.death.audioEligible, false);
  assert.equal(dropped.death.healthStep, true);
  assert.equal(dropped.death.deathsStep, false);
  state = diffGsi(null, gsi({ health: 100, deaths: 1 })).state;
  const both = diffGsi(state, gsi({ health: 0, deaths: 2, prevHealth: 100, prevDeaths: 1 }));
  assert.equal(both.death.audioEligible, true);
  assert.equal(JSON.stringify(both.death).includes('taser'), false);
  const implied = diffGsi(diffGsi(null, gsi({ health: 80, deaths: 1 })).state, gsi({
    playerSteam: ENEMY,
    playerName: 'Enemy',
    health: 100,
    deaths: 0
  }));
  assert.equal(implied.death.implied, true);
  assert.equal(implied.death.audioEligible, false);
});

test('audio shock requires every gate and the tight GSI window', async () => {
  const triggers = [];
  const notes = [];
  const correlator = createCorrelator({
    identity: { name: 'Wearer', steamId: WEARER },
    windowMs: 5000,
    audioWindowMs: 300,
    dryRun: true,
    onZeusDeath: async (death) => { triggers.push(death); },
    onNote: (message, fields) => notes.push({ message, ...fields })
  });
  await correlator.onGsi(gsi({ health: 100, deaths: 1 }), 0);
  await correlator.onAudio(passedReport(), 1000);
  await correlator.tick(1100);
  assert.equal(triggers.length, 0);

  await correlator.onGsi(gsi({ health: 0, deaths: 2, prevHealth: 100, prevDeaths: 1 }), 1200);
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].source, 'gsi+audio');
  assert.equal(triggers[0].weapon, 'taser');
  assert.equal(triggers[0].audio.score, 0.95);

  await correlator.onAudio(passedReport(), 1300);
  assert.equal(triggers.length, 1);

  const late = createCorrelator({
    identity: { steamId: WEARER },
    windowMs: 5000,
    audioWindowMs: 300,
    onZeusDeath: async (death) => { triggers.push(death); }
  });
  await late.onGsi(gsi({ health: 100, deaths: 4 }), 0);
  await late.onAudio(passedReport(), 2000);
  await late.onGsi(gsi({ health: 0, deaths: 5, prevHealth: 100, prevDeaths: 4 }), 2800);
  assert.equal(triggers.length, 1);

  const after = [];
  const soon = createCorrelator({
    identity: { steamId: WEARER },
    windowMs: 5000,
    audioWindowMs: 300,
    onZeusDeath: async (death) => { after.push(death); }
  });
  await soon.onGsi(gsi({ health: 100, deaths: 0 }), 0);
  await soon.onGsi(gsi({ health: 0, deaths: 1, prevHealth: 100, prevDeaths: 0 }), 3000);
  await soon.onAudio(passedReport(), 3250);
  assert.equal(after.length, 1);
  assert.equal(after[0].source, 'gsi+audio');
});

test('a death without the counter, a spectate switch, and a rejected mix do not shock', async () => {
  const triggers = [];
  const notes = [];
  const correlator = createCorrelator({
    identity: { steamId: WEARER, name: 'Wearer' },
    windowMs: 5000,
    audioWindowMs: 300,
    dryRun: true,
    onZeusDeath: async (death) => { triggers.push(death); },
    onNote: (message, fields) => notes.push({ message, fields })
  });
  await correlator.onGsi(gsi({ health: 100, deaths: 1 }), 0);
  await correlator.onAudio(passedReport(), 500);
  await correlator.onGsi(gsi({ health: 0, deaths: 1, prevHealth: 100 }), 600);
  assert.equal(triggers.length, 0);
  assert.ok(notes.some((note) => note.message.includes('deaths + 1')));

  const impliedTriggers = [];
  const implied = createCorrelator({
    identity: { steamId: WEARER },
    windowMs: 5000,
    audioWindowMs: 300,
    onZeusDeath: async (death) => { impliedTriggers.push(death); }
  });
  await implied.onGsi(gsi({ health: 90, deaths: 2 }), 0);
  await implied.onAudio(passedReport(), 1000);
  await implied.onGsi(gsi({ playerSteam: ENEMY, playerName: 'Enemy', health: 100, deaths: 0 }), 1100);
  assert.equal(impliedTriggers.length, 0);

  const quiet = [];
  const live = createCorrelator({
    identity: { steamId: WEARER },
    windowMs: 5000,
    audioWindowMs: 300,
    dryRun: false,
    onZeusDeath: async (death) => { quiet.push(death); },
    onNote: (message) => notes.push({ message })
  });
  const before = notes.length;
  await live.onAudio(passedReport({
    qualified: false,
    nearMiss: true,
    score: 0.7,
    checks: [
      { id: 'identity', pass: false, detail: 'low' },
      { id: 'center', pass: true, detail: 'center' },
      { id: 'level', pass: false, detail: 'low' },
      { id: 'mix', pass: true, detail: 'mix' }
    ]
  }), 50);
  assert.equal(notes.length, before);
  assert.equal(quiet.length, 0);

  const misses = [];
  const dry = createCorrelator({
    identity: { steamId: WEARER },
    windowMs: 5000,
    audioWindowMs: 300,
    dryRun: true,
    onNote: (message) => misses.push(message)
  });
  await dry.onAudio(passedReport({
    qualified: false,
    nearMiss: true,
    score: 0.9,
    checks: [
      { id: 'identity', pass: true, detail: 'hit' },
      { id: 'center', pass: false, detail: 'ILD 0.40' },
      { id: 'level', pass: true, detail: 'level' },
      { id: 'mix', pass: true, detail: 'mix' }
    ]
  }), 10);
  assert.ok(misses.some((message) => message.includes('near-miss')));
});

test('console zeus still shocks once when audio also matches', async () => {
  const triggers = [];
  const correlator = createCorrelator({
    identity: { name: 'Wearer', steamId: WEARER },
    windowMs: 5000,
    audioWindowMs: 300,
    onZeusDeath: async (death) => { triggers.push(death); }
  });
  const line = '"Enemy<2><[U:1:222]><TERRORIST>" killed "Wearer<3><[U:1:111]><CT>" with "taser"';
  await correlator.onGsi(gsi({ health: 100, deaths: 1 }), 0);
  await correlator.onAudio(passedReport(), 1000);
  await correlator.onLine(require('./detect').parseConsoleLine(line), line, 1050);
  await correlator.onGsi(gsi({ health: 0, deaths: 2, prevHealth: 100, prevDeaths: 1 }), 1100);
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].source, 'gsi+console');
});

test('audio window and threshold stay inside the conservative caps', () => {
  const wide = normalizeConfig({ audioWindowMs: 5000, audioThreshold: 0.1, audioMaxIld: 0.9 });
  assert.equal(wide.config.audioWindowMs, 500);
  assert.equal(wide.config.audioThreshold, 0.6);
  assert.equal(wide.config.audioMaxIld, 0.12);
  assert.ok(wide.warnings.some((warning) => warning.includes('audioWindowMs')));
  const defaults = normalizeConfig({});
  assert.equal(defaults.config.audioEnabled, true);
  assert.equal(defaults.config.audioWindowMs, 300);
  assert.equal(defaults.config.dryRun, true);
});

test('capture helper uses system loopback and refuses a per-process-only module', () => {
  const chunks = [];
  const started = startSystemLoopback({
    onChunk: (chunk) => chunks.push(chunk),
    loader: () => ({
      LoopbackCapture: class {
        startSystemAudio(cb) { this.cb = cb; cb(Buffer.from([1, 2, 3, 4])); }
        stop() { this.stopped = true; }
      }
    })
  });
  assert.equal(chunks.length, 1);
  started.stop();
  assert.throws(() => loadLoopback(() => ({ start() {} })), /LoopbackCapture/);
  assert.throws(() => startSystemLoopback({
    onChunk() {},
    loader: () => ({
      LoopbackCapture: class {
        start() {}
        stop() {}
      }
    })
  }), /startSystemAudio/);
});
