// Riff Rush audio and local library. Songs stay on the player's device: audio
// files are kept in IndexedDB by SHA-256, and only charts are ever uploaded.
let ctx = null;
export function audioContext() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}
export function outputLatency() {
  const c = audioContext();
  return (Number(c.outputLatency) || 0) + (Number(c.baseLatency) || 0);
}

// The audio clock as it reaches the speakers, extrapolated with
// performance.now() so it moves smoothly between audio callbacks.
let lastHeard = -Infinity;
export function heardClock() {
  const c = audioContext();
  let value = c.currentTime - outputLatency();
  if (c.getOutputTimestamp) {
    const ts = c.getOutputTimestamp();
    if (ts && ts.performanceTime > 0 && Number.isFinite(ts.contextTime)) value = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
  }
  // Never step backwards when a new timestamp lands slightly behind.
  if (value < lastHeard && lastHeard - value < 0.05) value = lastHeard;
  lastHeard = value;
  return value;
}

export async function sha256(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

let dbPromise = null;
function db() {
  if (!dbPromise)
    dbPromise = new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) return reject(new Error("This browser cannot store songs."));
      const request = indexedDB.open("illicit-riff-rush", 1);
      request.onupgradeneeded = () => {
        const d = request.result;
        if (!d.objectStoreNames.contains("audio")) d.createObjectStore("audio", { keyPath: "sha256" });
        if (!d.objectStoreNames.contains("charts")) d.createObjectStore("charts", { keyPath: "localId" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Local song storage is unavailable."));
    });
  return dbPromise;
}
async function run(store, mode, action) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const request = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(request && request.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Storage was blocked."));
  });
}
export const library = {
  putAudio: (record) => run("audio", "readwrite", (s) => s.put(record)),
  getAudio: (sha) => run("audio", "readonly", (s) => s.get(sha)).catch(() => null),
  listAudio: () => run("audio", "readonly", (s) => s.getAll()).catch(() => []),
  deleteAudio: (sha) => run("audio", "readwrite", (s) => s.delete(sha)),
  putChart: (record) => run("charts", "readwrite", (s) => s.put(record)),
  getChart: (id) => run("charts", "readonly", (s) => s.get(id)).catch(() => null),
  listCharts: () => run("charts", "readonly", (s) => s.getAll()).catch(() => []),
  deleteChart: (id) => run("charts", "readwrite", (s) => s.delete(id)),
};

const decoded = new Map();
export async function importAudioFile(file) {
  if (!file) throw new Error("Choose an audio file.");
  if (file.size > 60 * 1024 * 1024) throw new Error("Audio files can be up to 60 MB.");
  const bytes = await file.arrayBuffer();
  const sha = await sha256(bytes);
  const buffer = await audioContext().decodeAudioData(bytes.slice(0));
  decoded.set(sha, buffer);
  const record = { sha256: sha, name: file.name.slice(0, 120), type: file.type || "audio/mpeg", duration: buffer.duration, blob: new Blob([bytes], { type: file.type || "audio/mpeg" }), addedAt: Date.now() };
  await library.putAudio(record).catch(() => {});
  return { sha256: sha, name: record.name, duration: buffer.duration, buffer };
}
export async function loadAudio(sha) {
  if (decoded.has(sha)) return decoded.get(sha);
  const record = await library.getAudio(sha);
  if (!record) return null;
  const buffer = await audioContext().decodeAudioData(await record.blob.arrayBuffer());
  decoded.set(sha, buffer);
  return buffer;
}

// Peak pairs for drawing waveforms in the beat map maker.
export function peaks(buffer, buckets) {
  const data = buffer.getChannelData(0);
  const size = Math.max(1, Math.floor(data.length / buckets));
  const out = new Float32Array(buckets * 2);
  for (let b = 0; b < buckets; b++) {
    let min = 0;
    let max = 0;
    for (let i = b * size, end = Math.min(data.length, i + size); i < end; i += 4) {
      const v = data[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    out[b * 2] = min;
    out[b * 2 + 1] = max;
  }
  return out;
}
export function monoSamples(buffer) {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
  const a = buffer.getChannelData(0);
  const b = buffer.getChannelData(1);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] + b[i]) / 2;
  return out;
}

// Built-in songs are synthesized from their score (rhythm-songs.js, or the
// demo's score below): a distorted lead guitar on its own stem plays exactly
// the chart's notes over power-chord rhythm guitar, bass, organ and drums.
// The mix is plain JavaScript DSP (band-limited saws, biquads, drive, echo,
// a look-ahead limiter) rather than thousands of Web Audio nodes, so a
// three-minute song renders in well under a second and identically every
// time. Renders are cached per song id.
const rendered = new Map();
export function renderSong(score) {
  const key = score.id || "song";
  if (!rendered.has(key)) {
    const job = (async () => {
      const mix = await mixSong(score);
      const pair = ([l, r]) => {
        const buffer = new AudioBuffer({ numberOfChannels: 2, length: mix.length, sampleRate: mix.rate });
        buffer.copyToChannel(l, 0);
        buffer.copyToChannel(r, 1);
        return buffer;
      };
      return { main: pair(mix.main), guitar: pair(mix.guitar) };
    })();
    rendered.set(key, job);
    job.catch(() => rendered.delete(key));
  }
  return rendered.get(key);
}

function secondsFor(score) {
  const res = score.res || 192;
  const tempos = score.tempos && score.tempos.length ? score.tempos : [{ tick: 0, bpm: score.bpm || 120 }];
  const segs = [];
  tempos.forEach((t, i) => {
    const sec = i ? segs[i - 1].sec + ((t.tick - segs[i - 1].tick) / res) * (60 / segs[i - 1].bpm) : 0;
    segs.push({ tick: t.tick, bpm: t.bpm, sec });
  });
  return (tick) => {
    let s = segs[0];
    for (let i = 1; i < segs.length && segs[i].tick <= tick; i++) s = segs[i];
    return s.sec + ((tick - s.tick) / res) * (60 / s.bpm);
  };
}
// Deterministic noise so every render of a song is identical.
function noiseSource(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  };
}
// RBJ biquads, run in place.
function biquad(data, type, freq, rate, Q = 0.707, gainDb = 0) {
  const w = (2 * Math.PI * Math.min(freq, rate * 0.45)) / rate;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * Q);
  const A = Math.pow(10, gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === "lowpass") [b0, b1, b2, a0, a1, a2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
  else if (type === "highpass") [b0, b1, b2, a0, a1, a2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
  else [b0, b1, b2, a0, a1, a2] = [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A];
  b0 /= a0;
  b1 /= a0;
  b2 /= a0;
  a1 /= a0;
  a2 /= a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    // Flush denormals: decaying tails would otherwise crawl.
    if (y < 1e-15 && y > -1e-15) y = 0;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    data[i] = y;
  }
  return data;
}
// Soft clipping amp: a fast tanh, run at twice the sample rate for the lead.
const soft = (x) => (x > 3 ? 1 : x < -3 ? -1 : (x * (27 + x * x)) / (27 + 9 * x * x));
function drive(data, amount, oversample) {
  const norm = 1 / soft(amount);
  let prev = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    data[i] = oversample ? (soft(((prev + x) / 2) * amount) + soft(x * amount)) * 0.5 * norm : soft(x * amount) * norm;
    prev = x;
  }
  return data;
}
// Adds a note: band-limited (PolyBLEP) sawtooths, or a wavetable, at every
// frequency in freqs under one attack/decay/sustain/release envelope, with
// optional delayed vibrato.
function voice(out, rate, { start, dur, freqs, level, sustain = 0.62, decay = 0.12, release = 0.05, vibrato = 0, table = null }) {
  const s0 = Math.max(0, Math.round(start * rate));
  const hold = Math.round(dur * rate);
  const s1 = Math.min(out.length, s0 + hold + Math.round(release * rate));
  const tail = Math.max(1, s0 + hold + Math.round(release * rate) - s0 - hold);
  const attack = Math.max(1, Math.round(0.004 * rate));
  const fall = Math.exp(-1 / (decay * rate));
  const vibStart = Math.round(0.22 * rate);
  const vibRamp = Math.max(1, Math.round(0.6 * rate));
  const vibStep = (2 * Math.PI * 5.6) / rate;
  const count = freqs.length;
  const base = Float64Array.from(freqs, (f) => f / rate);
  const phase = new Float64Array(count);
  const size = table ? table.length : 0;
  let over = 1 - sustain;
  let last = level;
  for (let i = s0; i < s1; i++) {
    const n = i - s0;
    let env;
    if (n < attack) env = (level * n) / attack;
    else if (n < hold) env = level * (sustain + (over > 1e-6 ? (over *= fall) : 0));
    else env = last * (1 - (n - hold) / tail);
    if (n < hold) last = env;
    const bend = vibrato && n > vibStart ? 1 + 0.000578 * vibrato * Math.min(1, (n - vibStart) / vibRamp) * Math.sin((n - vibStart) * vibStep) : 1;
    let sum = 0;
    for (let k = 0; k < count; k++) {
      const dt = base[k] * bend;
      let p = phase[k] + dt;
      if (p >= 1) p -= 1;
      phase[k] = p;
      if (size) sum += table[(p * size) | 0];
      else {
        let v = 2 * p - 1;
        if (p < dt) {
          const x = p / dt;
          v -= x + x - x * x - 1;
        } else if (p > 1 - dt) {
          const x = (p - 1) / dt;
          v -= x * x + x + x + 1;
        }
        sum += v;
      }
    }
    out[i] += sum * env;
  }
}
// One-shot drum samples, built once per sample rate.
const kits = new Map();
function drumKit(rate) {
  if (kits.has(rate)) return kits.get(rate);
  const rnd = noiseSource(7);
  const make = (dur, fn) => {
    const out = new Float32Array(Math.ceil(dur * rate));
    const state = {};
    for (let i = 0; i < out.length; i++) out[i] = fn(i / rate, state);
    return out;
  };
  const sweep = (from, to, speed, decay, level) =>
    make(decay * 6, (t, s) => {
      s.phase = (s.phase || 0) + (2 * Math.PI * (to + (from - to) * Math.exp(-t * speed))) / rate;
      return Math.tanh(1.6 * Math.sin(s.phase) * Math.exp(-t / decay)) * level;
    });
  const hiss = (dur, decay, level, hp = 0.85) =>
    make(dur, (t, s) => {
      const x = rnd();
      const y = x - (s.x || 0) + hp * (s.y || 0);
      s.x = x;
      s.y = y;
      return y * Math.exp(-t / decay) * level;
    });
  const kick = sweep(160, 46, 32, 0.07, 1);
  for (let i = 0; i < 300; i++) kick[i] += rnd() * 0.25 * Math.exp(-i / 60);
  const snare = make(0.3, (t, s) => {
    const x = rnd();
    s.lp = (s.lp || 0) + 0.55 * (x - (s.lp || 0));
    return (Math.sin(2 * Math.PI * 186 * t) * 0.55 * Math.exp(-t / 0.045) + (x - s.lp * 0.6) * 0.75 * Math.exp(-t / 0.07)) * 0.9;
  });
  const metal = [342, 487, 631, 817, 1043, 1361];
  const kit = {
    kick,
    snare,
    hat: hiss(0.09, 0.022, 0.42),
    ohat: hiss(0.45, 0.12, 0.34),
    ride: make(0.9, (t) => (metal.reduce((a, f) => a + Math.sign(Math.sin(2 * Math.PI * f * 3.1 * t)), 0) / 14 + rnd() * 0.25) * Math.exp(-t / 0.22) * 0.3),
    crash: make(2.2, (t, s) => {
      const x = rnd();
      const y = x - (s.x || 0) + 0.7 * (s.y || 0);
      s.x = x;
      s.y = y;
      return y * Math.min(1, t * 400) * Math.exp(-t / 0.55) * 0.5;
    }),
    tom: sweep(150, 108, 14, 0.09, 0.8),
    ftom: sweep(105, 74, 12, 0.11, 0.9),
    stick: make(0.05, (t) => (Math.sin(2 * Math.PI * 1900 * t) * 0.6 + rnd() * 0.3) * Math.exp(-t / 0.008) * 0.7),
  };
  kits.set(rate, kit);
  return kit;
}
const DRUM_PAN = { hat: 0.25, ohat: 0.25, ride: 0.3, crash: -0.35, tom: -0.2, ftom: 0.2 };
let organTable = null;

// Renders a score to two stereo stems as Float32Arrays: { rate, length,
// main: [l, r], guitar: [l, r], peak }. Pure JavaScript, so it also runs in
// Node for tests. Yields between instruments to keep the page responsive.
export async function mixSong(score, { rate = 32000 } = {}) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 0));
  const res = score.res || 192;
  const at = secondsFor(score);
  const span = (tick, len) => at(tick + len) - at(tick);
  const hz = (n) => 440 * Math.pow(2, (n - 69) / 12);
  const duration = Math.max(score.duration || 0, at(score.end || 0) + 2);
  const length = Math.ceil(duration * rate);
  const buf = () => new Float32Array(length);
  const mainL = buf();
  const mainR = buf();
  const gtrL = buf();
  const gtrR = buf();
  const addPan = (src, gain, pan, l = mainL, r = mainR) => {
    const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    for (let i = 0; i < length; i++) {
      l[i] += src[i] * gl;
      r[i] += src[i] * gr;
    }
  };

  // Lead guitar: two detuned saws per single note (one per chord tone),
  // vibrato on long notes, driven amp, cabinet voicing, dotted-eighth echo.
  const lead = buf();
  for (const note of score.lead || []) {
    const start = at(note.tick);
    const dur = Math.max(0.06, span(note.tick, note.len) * (note.len >= res ? 0.97 : 0.88));
    const pitches = [...new Set(note.pitches)].slice(0, 4);
    const single = pitches.length === 1;
    const freqs = single ? [-7, 7].map((cents) => hz(pitches[0]) * Math.pow(2, cents / 1200)) : pitches.map(hz);
    voice(lead, rate, { start, dur, freqs, level: single ? 0.3 : 0.34 / Math.sqrt(pitches.length), sustain: dur > 0.25 ? 0.62 : 0.8, vibrato: dur > 0.5 ? 18 : 0 });
  }
  biquad(lead, "highpass", 110, rate);
  drive(lead, 7, true);
  biquad(lead, "peaking", 2300, rate, 1, 3);
  biquad(lead, "lowpass", 4600, rate, 0.8);
  const firstBpm = (score.tempos && score.tempos[0] && score.tempos[0].bpm) || 120;
  const delay = Math.round(Math.min(1.2, (60 / firstBpm) * 0.75) * rate);
  const echo = buf();
  for (let i = delay; i < length; i++) {
    const v = 0.28 * lead[i - delay] + 0.22 * echo[i - delay];
    echo[i] = v < 1e-15 && v > -1e-15 ? 0 : v;
  }
  addPan(lead, 0.34, 0.1, gtrL, gtrR);
  addPan(echo, 0.34, -0.3, gtrL, gtrR);
  await pause();

  // Rhythm guitar: power chords spread hard left and right (the right side
  // a few milliseconds late); palm mutes are darker and short.
  if ((score.gtr || []).length) {
    const open = buf();
    const mute = buf();
    for (const hit of score.gtr) {
      const start = at(hit.tick);
      const dur = hit.mute ? Math.min(0.11, span(hit.tick, hit.len)) : Math.max(0.08, span(hit.tick, hit.len) * 0.96);
      voice(hit.mute ? mute : open, rate, { start, dur, freqs: (hit.mute ? hit.pitches.slice(0, 2) : hit.pitches).map(hz), level: hit.mute ? 0.5 : 0.4, sustain: hit.mute ? 0.4 : 0.72, decay: 0.08, release: 0.04 });
    }
    biquad(mute, "lowpass", 800, rate, 0.8);
    for (let i = 0; i < length; i++) open[i] += mute[i];
    biquad(open, "highpass", 90, rate);
    drive(open, 10, false);
    biquad(open, "lowpass", 3000, rate, 0.9);
    const late = Math.round(0.013 * rate);
    for (let i = 0; i < length; i++) {
      mainL[i] += 0.21 * open[i];
      if (i >= late) mainR[i] += 0.21 * open[i - late];
    }
  }
  await pause();

  // Bass: a filtered saw with a little grit.
  const bass = buf();
  for (const note of score.bass || []) voice(bass, rate, { start: at(note.tick), dur: Math.max(0.05, span(note.tick, note.len)), freqs: [hz(note.pitch)], level: 0.7, sustain: 0.64, decay: 0.15, release: 0.03 });
  biquad(bass, "lowpass", 950, rate, 1.1);
  drive(bass, 1.6, false);
  addPan(bass, 0.42, 0);

  // Organ: drawbar-style wavetable with a short stereo room.
  if (score.pad && score.pad.length) {
    if (!organTable) {
      organTable = new Float32Array(2048);
      const partials = [[1, 1], [2, 0.9], [3, 0.55], [4, 0.45], [6, 0.3], [8, 0.25]];
      for (let i = 0; i < organTable.length; i++) organTable[i] = partials.reduce((a, [h, g]) => a + g * Math.sin((2 * Math.PI * h * i) / organTable.length), 0) / 2.4;
    }
    const organ = buf();
    for (const chord of score.pad) {
      const level = 0.5 / Math.sqrt(chord.pitches.length);
      voice(organ, rate, { start: at(chord.tick), dur: span(chord.tick, chord.len), freqs: chord.pitches.map(hz), level, sustain: 1, release: 0.15, table: organTable });
    }
    const room = [Math.round(0.071 * rate), Math.round(0.113 * rate)];
    const wet = [buf(), buf()];
    for (let c = 0; c < 2; c++)
      for (let i = room[c]; i < length; i++) {
        const v = 0.3 * organ[i - room[c]] + 0.45 * wet[c][i - room[c]];
        wet[c][i] = v < 1e-15 && v > -1e-15 ? 0 : v;
      }
    addPan(organ, 0.22, 0);
    addPan(wet[0], 0.22, -0.8);
    addPan(wet[1], 0.22, 0.8);
  }
  await pause();

  // Drums: one-shot samples mixed straight in.
  const kit = drumKit(rate);
  for (const hit of score.drums || []) {
    const sample = kit[hit.kind];
    if (!sample) continue;
    const from = Math.round(at(hit.tick) * rate);
    const pan = DRUM_PAN[hit.kind] || 0;
    const gl = 0.62 * (hit.vel ?? 1) * Math.min(1, 1 - pan);
    const gr = 0.62 * (hit.vel ?? 1) * Math.min(1, 1 + pan);
    const end = Math.min(sample.length, length - from);
    for (let i = 0; i < end; i++) {
      mainL[from + i] += sample[i] * gl;
      mainR[from + i] += sample[i] * gr;
    }
  }
  await pause();

  // Master: bring the full mix to about -14 dBFS RMS, then a look-ahead
  // limiter (1.5 ms attack, 120 ms release) holds the summed stems under
  // -1 dBFS. Both stems get the same gain so they stay in balance.
  let energy = 0;
  for (let i = 0; i < length; i++) {
    const l = mainL[i] + gtrL[i];
    const r = mainR[i] + gtrR[i];
    energy += l * l + r * r;
  }
  const rms = Math.sqrt(energy / (2 * length)) || 1;
  const makeup = Math.min(8, 0.2 / rms);
  const ceiling = 0.89;
  const gain = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const peak = makeup * Math.max(Math.abs(mainL[i] + gtrL[i]), Math.abs(mainR[i] + gtrR[i]));
    gain[i] = peak > ceiling ? ceiling / peak : 1;
  }
  const rise = 1 / (0.12 * rate);
  const fall = 1 / (0.0015 * rate);
  for (let i = 1; i < length; i++) gain[i] = Math.min(gain[i], gain[i - 1] + rise);
  for (let i = length - 2; i >= 0; i--) gain[i] = Math.min(gain[i], gain[i + 1] + fall);
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const g = gain[i] * makeup;
    mainL[i] *= g;
    mainR[i] *= g;
    gtrL[i] *= g;
    gtrR[i] *= g;
    peak = Math.max(peak, Math.abs(mainL[i] + gtrL[i]), Math.abs(mainR[i] + gtrR[i]));
  }
  return { rate, length, main: [mainL, mainR], guitar: [gtrL, gtrR], peak };
}

// The demo track's score: pentatonic lead from its lanes, a root/octave bass
// line and a straight rock beat, rendered by renderSong like the setlist.
export function demoScore(song) {
  const res = song.res;
  const bar = res * 4;
  const pent = [0, 3, 5, 7, 10];
  const lead = song.lead.map((n) => ({ tick: n.tick, len: n.len || Math.round(res * 0.42), pitches: n.lanes.map((lane) => 64 + pent[lane] + (n.lanes.length > 1 ? -12 : 0)) }));
  const roots = [28, 36, 38, 28];
  const bass = [];
  const drums = [];
  for (let q = 0; q < 4; q++) drums.push({ tick: q * res, kind: "hat", vel: 1 });
  for (let b = 1; b < song.bars - 1; b++) {
    const solo = b >= 21 && b <= 28;
    for (let e = 0; e < 8; e++) {
      const tick = b * bar + (e * res) / 2;
      bass.push({ tick, len: res * 0.45, pitch: roots[(b - 1) % 4] + (e === 6 ? 12 : 0) });
      drums.push({ tick, kind: "hat", vel: e % 2 ? 0.7 : 1 });
      if (e === 0 || e === 4 || (solo && (e === 3 || e === 7)) || (b >= 13 && e === 5)) drums.push({ tick, kind: "kick", vel: 1 });
      if (e === 2 || e === 6) drums.push({ tick, kind: "snare", vel: 1 });
    }
  }
  drums.push({ tick: (song.bars - 1) * bar, kind: "kick", vel: 1 }, { tick: (song.bars - 1) * bar, kind: "crash", vel: 1 });
  return { id: "demo", res, tempos: [{ tick: 0, bpm: song.bpm }], end: song.bars * bar, duration: (song.bars * 4 * 60) / song.bpm + 2, lead, bass, gtr: [], pad: [], drums };
}
export function renderDemo(song) {
  return renderSong(demoScore(song));
}

// Short synthesized effects for hits, misses and star power.
export function sfx(kind, volume = 0.5) {
  if (!volume) return;
  const c = audioContext();
  const t = c.currentTime;
  const out = c.createGain();
  out.gain.value = volume;
  out.connect(c.destination);
  const tone = (type, from, to, dur, level = 0.3, at = 0) => {
    const osc = c.createOscillator();
    const env = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t + at);
    osc.frequency.exponentialRampToValueAtTime(to, t + at + dur);
    env.gain.setValueAtTime(level, t + at);
    env.gain.exponentialRampToValueAtTime(0.001, t + at + dur);
    osc.connect(env).connect(out);
    osc.start(t + at);
    osc.stop(t + at + dur + 0.02);
  };
  if (kind === "miss") tone("square", 160, 70, 0.14, 0.18);
  else if (kind === "spon") {
    tone("sawtooth", 220, 880, 0.45, 0.16);
    tone("sine", 440, 1760, 0.5, 0.2, 0.05);
  } else if (kind === "spready") [660, 880, 1320].forEach((f, i) => tone("triangle", f, f, 0.16, 0.2, i * 0.07));
  else if (kind === "click") tone("square", 1400, 900, 0.04, 0.12);
  else if (kind === "accent") tone("square", 2000, 1200, 0.05, 0.18);
  else if (kind === "clap") tone("triangle", 1800, 600, 0.05, 0.16);
  else if (kind === "star") [880, 1175, 1568].forEach((f, i) => tone("sine", f, f * 1.01, 0.22, 0.2, i * 0.05));
  else if (kind === "menu") tone("sine", 700, 980, 0.07, 0.12);
}

// A playing song tracks its own clock so pausing and seeking stay exact.
export class Player {
  constructor(buffer, guitar = null) {
    this.buffer = buffer;
    this.guitar = guitar;
    this.source = null;
    this.gain = null;
    this.guitarSource = null;
    this.guitarGain = null;
    this.startedAt = 0;
    this.offsetAt = 0;
    this.rate = 1;
    this.playing = false;
    this.volume = 0.9;
  }
  get duration() {
    return this.buffer ? this.buffer.duration : 0;
  }
  time() {
    if (!this.playing) return this.offsetAt;
    return this.offsetAt + (audioContext().currentTime - this.startedAt) * this.rate;
  }
  // Song position the player is hearing right now.
  heard() {
    if (!this.playing) return this.offsetAt;
    return this.offsetAt + (heardClock() - this.startedAt) * this.rate;
  }
  play(from = this.offsetAt, delay = 0) {
    this.stop(false);
    const c = audioContext();
    this.offsetAt = from;
    this.startedAt = c.currentTime + delay;
    this.playing = true;
    if (!this.buffer) return;
    this.gain = c.createGain();
    this.gain.gain.value = this.volume;
    this.gain.connect(c.destination);
    this.source = c.createBufferSource();
    this.source.buffer = this.buffer;
    this.source.playbackRate.value = this.rate;
    this.source.connect(this.gain);
    const begin = (source) => {
      if (from >= 0) source.start(this.startedAt, Math.min(from, source.buffer.duration));
      else source.start(this.startedAt - from / this.rate, 0);
    };
    begin(this.source);
    if (this.guitar) {
      this.guitarGain = c.createGain();
      this.guitarGain.gain.value = this.volume;
      this.guitarGain.connect(c.destination);
      this.guitarSource = c.createBufferSource();
      this.guitarSource.buffer = this.guitar;
      this.guitarSource.playbackRate.value = this.rate;
      this.guitarSource.connect(this.guitarGain);
      begin(this.guitarSource);
    }
  }
  pause() {
    if (!this.playing) return;
    this.offsetAt = this.time();
    this.stop(false);
  }
  stop(reset = true) {
    for (const source of [this.source, this.guitarSource]) {
      if (!source) continue;
      try {
        source.stop();
      } catch {}
      source.disconnect();
    }
    this.gain?.disconnect();
    this.guitarGain?.disconnect();
    this.source = null;
    this.gain = null;
    this.guitarSource = null;
    this.guitarGain = null;
    this.playing = false;
    if (reset) this.offsetAt = 0;
  }
  setVolume(value) {
    this.volume = value;
    if (this.gain) this.gain.gain.value = value;
    if (this.guitarGain) this.guitarGain.gain.value = value;
  }
  // Misses drop the guitar stem out until the next hit.
  guitarLevel(amount) {
    if (this.guitarGain) this.guitarGain.gain.setTargetAtTime(this.volume * amount, audioContext().currentTime, 0.015);
  }
}
