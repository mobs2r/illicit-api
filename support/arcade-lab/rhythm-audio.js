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

// The demo track is synthesized from the same score as its chart.
let demoBuffer = null;
export async function renderDemo(song) {
  if (demoBuffer) return demoBuffer;
  const rate = 44100;
  const beat = 60 / song.bpm;
  const length = Math.ceil((song.bars * 4 * beat + 2) * rate);
  // Four channels: backing stereo pair, then the guitar stem, so misses can
  // mute the guitar the way the classics do.
  const off = new OfflineAudioContext(4, length, rate);
  off.destination.channelCount = 4;
  off.destination.channelInterpretation = "discrete";
  const merger = off.createChannelMerger(4);
  merger.connect(off.destination);
  const master = off.createDynamicsCompressor();
  master.threshold.value = -14;
  master.ratio.value = 4;
  const backSplit = off.createChannelSplitter(2);
  master.connect(backSplit);
  backSplit.connect(merger, 0, 0);
  backSplit.connect(merger, 1, 1);
  const guitarOut = off.createGain();
  const guitarSplit = off.createChannelSplitter(2);
  guitarOut.connect(guitarSplit);
  guitarSplit.connect(merger, 0, 2);
  guitarSplit.connect(merger, 1, 3);
  const noise = off.createBuffer(1, rate, rate);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

  const leadBus = off.createGain();
  leadBus.gain.value = 0.32;
  const drive = off.createWaveShaper();
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / 511.5) - 1;
    curve[i] = Math.tanh(x * 6) * 0.8;
  }
  drive.curve = curve;
  drive.oversample = "2x";
  const tone = off.createBiquadFilter();
  tone.type = "lowpass";
  tone.frequency.value = 3400;
  tone.Q.value = 0.8;
  const delay = off.createDelay(1);
  delay.delayTime.value = beat * 0.75;
  const feedback = off.createGain();
  feedback.gain.value = 0.22;
  const pan = off.createStereoPanner();
  pan.pan.value = 0.15;
  leadBus.connect(drive).connect(tone).connect(pan).connect(guitarOut);
  tone.connect(delay).connect(feedback).connect(delay);
  feedback.connect(guitarOut);

  const pent = [0, 3, 5, 7, 10];
  const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);
  const tickSec = (tick) => (tick / song.res) * beat;
  for (const note of song.lead) {
    const start = tickSec(note.tick);
    const dur = note.len ? tickSec(note.len) : beat * 0.42;
    for (const lane of note.lanes) {
      const freq = midi(64 + pent[lane] + (note.lanes.length > 1 ? -12 : 0));
      for (const detune of [-7, 7]) {
        const osc = off.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.value = freq;
        osc.detune.value = detune;
        const env = off.createGain();
        env.gain.setValueAtTime(0, start);
        env.gain.linearRampToValueAtTime(0.5, start + 0.006);
        env.gain.exponentialRampToValueAtTime(0.28, start + Math.min(dur, 0.25));
        env.gain.setValueAtTime(0.28, start + dur);
        env.gain.exponentialRampToValueAtTime(0.0008, start + dur + 0.09);
        if (note.len) {
          const vib = off.createOscillator();
          const depth = off.createGain();
          vib.frequency.value = 5.5;
          depth.gain.setValueAtTime(0, start);
          depth.gain.linearRampToValueAtTime(14, start + dur);
          vib.connect(depth).connect(osc.detune);
          vib.start(start);
          vib.stop(start + dur + 0.1);
        }
        osc.connect(env).connect(leadBus);
        osc.start(start);
        osc.stop(start + dur + 0.1);
      }
    }
  }

  const bassRoots = [40, 48, 50, 40].map((n) => n - 12);
  const bass = off.createBiquadFilter();
  bass.type = "lowpass";
  bass.frequency.value = 520;
  const bassGain = off.createGain();
  bassGain.gain.value = 0.42;
  bass.connect(bassGain).connect(master);
  for (let bar = 1; bar < song.bars - 1; bar++) {
    const root = bassRoots[(bar - 1) % 4];
    for (let e = 0; e < 8; e++) {
      const t = (bar * 4 + e / 2) * beat;
      const osc = off.createOscillator();
      osc.type = "square";
      osc.frequency.value = midi(root + (e === 6 ? 12 : 0));
      const env = off.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.6, t + 0.005);
      env.gain.exponentialRampToValueAtTime(0.001, t + beat * 0.45);
      osc.connect(env).connect(bass);
      osc.start(t);
      osc.stop(t + beat * 0.5);
    }
  }

  const drum = (t, kind, level = 1) => {
    if (kind === "kick") {
      const osc = off.createOscillator();
      const env = off.createGain();
      osc.frequency.setValueAtTime(140, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.12);
      env.gain.setValueAtTime(level, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
      osc.connect(env).connect(master);
      osc.start(t);
      osc.stop(t + 0.32);
      return;
    }
    const src = off.createBufferSource();
    src.buffer = noise;
    const filter = off.createBiquadFilter();
    const env = off.createGain();
    filter.type = kind === "hat" ? "highpass" : "bandpass";
    filter.frequency.value = kind === "hat" ? 7500 : 1900;
    const tail = kind === "hat" ? 0.045 : 0.18;
    env.gain.setValueAtTime(level * (kind === "hat" ? 0.22 : 0.7), t);
    env.gain.exponentialRampToValueAtTime(0.001, t + tail);
    src.connect(filter).connect(env).connect(master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + tail + 0.02);
    if (kind === "snare") {
      const body = off.createOscillator();
      const benv = off.createGain();
      body.type = "triangle";
      body.frequency.value = 190;
      benv.gain.setValueAtTime(0.35 * level, t);
      benv.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      body.connect(benv).connect(master);
      body.start(t);
      body.stop(t + 0.12);
    }
  };
  for (let q = 0; q < 4; q++) drum(q * beat, "hat", 1.6);
  for (let bar = 1; bar < song.bars - 1; bar++) {
    const solo = bar >= 21 && bar <= 28;
    for (let e = 0; e < 8; e++) {
      const t = (bar * 4 + e / 2) * beat;
      drum(t, "hat", e % 2 ? 0.7 : 1);
      if (e === 0 || e === 4 || (solo && (e === 3 || e === 7)) || (bar >= 13 && e === 5)) drum(t, "kick");
      if (e === 2 || e === 6) drum(t, "snare");
    }
  }
  drum((song.bars - 1) * 4 * beat, "kick");
  const rendered = await off.startRendering();
  const split = (a, b) => {
    const buffer = new AudioBuffer({ numberOfChannels: 2, length: rendered.length, sampleRate: rate });
    buffer.copyToChannel(rendered.getChannelData(a), 0);
    buffer.copyToChannel(rendered.getChannelData(b), 1);
    return buffer;
  };
  demoBuffer = { main: split(0, 1), guitar: split(2, 3) };
  return demoBuffer;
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
