'use strict';

// Spectral/chroma fingerprint of a short PCM clip, plus the placement gates
// that decide whether the clip is allowed to arm a shock.
//
// Identity is gain-invariant (each frame is normalized). Placement is not:
// the hit has to be centered and close to a calibrated full level. A loud
// off-center zap still scores as a taser and still fails closed.

const ANALYSIS_RATE = 16000;
const FRAME = 512;
const HOP = 256;
const BANDS = 16;
const CHROMA = 12;

const DEFAULT_THRESHOLDS = Object.freeze({
  audioThreshold: 0.82,
  audioNearMissRatio: 0.85,
  audioHitMargin: 0.08,
  audioMaxIld: 0.05,
  audioMaxItdMs: 0.03,
  audioMinCoherence: 0.9,
  audioLevelMin: 0.75,
  audioLevelMax: 1.25,
  audioMixOutsideRatio: 0.2,
  audioMonoIld: 0.02,
  audioMonoCoherence: 0.98
});

function asFloat(samples) {
  if (samples instanceof Float64Array) return samples;
  const out = new Float64Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) out[i] = Number(samples[i]) || 0;
  return out;
}

function rms(samples) {
  if (!samples || !samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

function resample(input, fromRate, toRate) {
  const source = asFloat(input);
  if (!source.length) return new Float64Array(0);
  if (fromRate === toRate) return source;
  const outLen = Math.max(1, Math.round(source.length * toRate / fromRate));
  const out = new Float64Array(outLen);
  const step = fromRate / toRate;
  const last = source.length - 1;
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * step;
    const i0 = Math.min(last, Math.floor(pos));
    const i1 = Math.min(last, i0 + 1);
    const frac = pos - i0;
    out[i] = source[i0] * (1 - frac) + source[i1] * frac;
  }
  return out;
}

function fftMag(frame) {
  const n = frame.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const denom = n - 1 || 1;
  for (let i = 0; i < n; i += 1) {
    const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
    re[i] = frame[i] * window;
  }
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k += 1) {
        const uRe = re[i + k];
        const uIm = im[i + k];
        const vRe = re[i + k + half] * wRe - im[i + k + half] * wIm;
        const vIm = re[i + k + half] * wIm + im[i + k + half] * wRe;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + half] = uRe - vRe;
        im[i + k + half] = uIm - vIm;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }
  const mag = new Float64Array(n / 2);
  for (let k = 0; k < mag.length; k += 1) mag[k] = Math.hypot(re[k], im[k]);
  return mag;
}

function bandEdges(sampleRate) {
  const minHz = 300;
  const maxHz = Math.min(7500, sampleRate / 2 - 50);
  const edges = [];
  for (let i = 0; i <= BANDS; i += 1) {
    const hz = minHz * Math.pow(maxHz / minHz, i / BANDS);
    const bin = Math.round((hz * FRAME) / sampleRate);
    edges.push(Math.max(1, Math.min(FRAME / 2 - 1, bin)));
  }
  for (let i = 1; i < edges.length; i += 1) {
    if (edges[i] <= edges[i - 1]) edges[i] = Math.min(FRAME / 2 - 1, edges[i - 1] + 1);
  }
  return edges;
}

const EDGES = bandEdges(ANALYSIS_RATE);

function l2(vec) {
  let sum = 0;
  for (let i = 0; i < vec.length; i += 1) sum += vec[i] * vec[i];
  const scale = Math.sqrt(sum);
  if (scale < 1e-12) return vec;
  for (let i = 0; i < vec.length; i += 1) vec[i] /= scale;
  return vec;
}

function features(frame) {
  const mag = fftMag(frame);
  const bands = new Float64Array(BANDS);
  for (let b = 0; b < BANDS; b += 1) {
    const a = EDGES[b];
    const c = Math.max(a + 1, EDGES[b + 1]);
    let energy = 0;
    for (let k = a; k < c && k < mag.length; k += 1) energy += mag[k] * mag[k];
    bands[b] = energy;
  }
  const chroma = new Float64Array(CHROMA);
  for (let k = 1; k < mag.length; k += 1) {
    const freq = (k * ANALYSIS_RATE) / FRAME;
    if (freq < 80 || freq > 8000) continue;
    const midi = Math.round(12 * Math.log2(freq / 440) + 69);
    const bin = ((midi % 12) + 12) % 12;
    chroma[bin] += mag[k] * mag[k];
  }
  let energy = 0;
  let weighted = 0;
  let logSum = 0;
  for (let i = 0; i < BANDS; i += 1) {
    energy += bands[i];
    weighted += bands[i] * ((i + 0.5) / BANDS);
    logSum += Math.log(bands[i] + 1e-12);
  }
  const centroid = energy > 0 ? weighted / energy : 0;
  const geo = Math.exp(logSum / BANDS);
  const flatness = energy > 0 ? (geo * BANDS) / (energy + 1e-12) : 0;
  let low = 0;
  let high = 0;
  const mid = BANDS >> 1;
  for (let i = 0; i < mid; i += 1) low += bands[i];
  for (let i = mid; i < BANDS; i += 1) high += bands[i];
  const tilt = high / (low + high + 1e-12);
  const vec = new Float64Array(BANDS + CHROMA + 3);
  let bandSum = 0;
  for (let i = 0; i < BANDS; i += 1) bandSum += bands[i] * bands[i];
  const bandScale = Math.sqrt(bandSum) || 1;
  for (let i = 0; i < BANDS; i += 1) vec[i] = bands[i] / bandScale;
  let chromaSum = 0;
  for (let i = 0; i < CHROMA; i += 1) chromaSum += chroma[i] * chroma[i];
  const chromaScale = Math.sqrt(chromaSum) || 1;
  for (let i = 0; i < CHROMA; i += 1) vec[BANDS + i] = chroma[i] / chromaScale;
  vec[BANDS + CHROMA] = centroid;
  vec[BANDS + CHROMA + 1] = flatness;
  vec[BANDS + CHROMA + 2] = tilt;
  return l2(vec);
}

function frameRms(frame) {
  return rms(frame);
}

function fingerprint(samples, sampleRate) {
  const data = resample(samples, sampleRate, ANALYSIS_RATE);
  const frames = [];
  const energies = [];
  for (let pos = 0; pos + FRAME <= data.length; pos += HOP) {
    const slice = data.subarray(pos, pos + FRAME);
    energies.push(frameRms(slice));
    frames.push(features(slice));
  }
  if (!frames.length) return { frames: [], hop: HOP, rate: ANALYSIS_RATE, startFrame: 0 };
  let peak = 0;
  for (const energy of energies) if (energy > peak) peak = energy;
  const floor = peak * 0.08;
  let start = 0;
  let end = frames.length - 1;
  while (start < end && energies[start] < floor) start += 1;
  while (end > start && energies[end] < floor) end -= 1;
  return { frames: frames.slice(start, end + 1), hop: HOP, rate: ANALYSIS_RATE, startFrame: start };
}

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
  return sum;
}

function scoreAt(referenceFrames, liveFrames, lag) {
  const width = referenceFrames.length;
  if (lag < 0 || lag + width > liveFrames.length) return 0;
  let sum = 0;
  for (let i = 0; i < width; i += 1) sum += dot(referenceFrames[i], liveFrames[lag + i]);
  return sum / width;
}

function bestAlignment(hitRefs, otherRefs, liveFrames) {
  let best = { score: 0, otherScore: 0, lag: 0, name: '', otherName: '' };
  for (const ref of hitRefs) {
    if (!ref.frames.length || liveFrames.length < ref.frames.length) continue;
    const last = liveFrames.length - ref.frames.length;
    for (let lag = 0; lag <= last; lag += 1) {
      const hitScore = scoreAt(ref.frames, liveFrames, lag);
      if (hitScore <= best.score) continue;
      let otherScore = 0;
      let otherName = '';
      for (const other of otherRefs) {
        if (!other.frames.length || lag + other.frames.length > liveFrames.length) continue;
        const score = scoreAt(other.frames, liveFrames, lag);
        if (score > otherScore) {
          otherScore = score;
          otherName = other.name;
        }
      }
      best = { score: hitScore, otherScore, lag, name: ref.name, otherName };
    }
  }
  return best;
}

function sliceChannel(samples, start, length) {
  const from = Math.max(0, start);
  const to = Math.min(samples.length, from + length);
  return samples.subarray(from, Math.max(from, to));
}

function stereoCues(left, right, sampleRate) {
  const n = Math.min(left.length, right.length);
  if (n < 8) return { ild: 1, itdMs: 1, coherence: 0, rms: 0 };
  let sumL = 0;
  let sumR = 0;
  for (let i = 0; i < n; i += 1) {
    sumL += left[i] * left[i];
    sumR += right[i] * right[i];
  }
  const rmsL = Math.sqrt(sumL / n);
  const rmsR = Math.sqrt(sumR / n);
  const ild = Math.abs(rmsL - rmsR) / Math.max(rmsL + rmsR, 1e-12);
  const maxLag = Math.max(1, Math.round(sampleRate * 0.002));
  let bestLag = 0;
  let bestCoherence = -1;
  for (let lag = -maxLag; lag <= maxLag; lag += 1) {
    let num = 0;
    let energyL = 0;
    let energyR = 0;
    const start = Math.max(0, -lag);
    const end = Math.min(n, n - lag);
    for (let i = start; i < end; i += 1) {
      const l = left[i];
      const r = right[i + lag];
      num += l * r;
      energyL += l * l;
      energyR += r * r;
    }
    const coherence = num / (Math.sqrt(energyL * energyR) || 1);
    if (coherence > bestCoherence) {
      bestCoherence = coherence;
      bestLag = lag;
    }
  }
  const mid = new Float64Array(n);
  for (let i = 0; i < n; i += 1) mid[i] = 0.5 * (left[i] + right[i]);
  return {
    ild,
    itdMs: (bestLag / sampleRate) * 1000,
    coherence: bestCoherence < 0 ? 0 : bestCoherence,
    rms: rms(mid)
  };
}

function check(id, pass, detail) {
  return { id, pass: Boolean(pass), detail };
}

function ensureFingerprint(ref, fallbackRate) {
  if (ref.fingerprint && ref.fingerprint.frames) return ref.fingerprint;
  const fp = fingerprint(ref.samples, ref.sampleRate || fallbackRate);
  ref.fingerprint = fp;
  return fp;
}

function judgeStereo({
  left,
  right,
  sampleRate,
  references,
  fullLevelRms,
  thresholds
}) {
  const limits = { ...DEFAULT_THRESHOLDS, ...(thresholds || {}) };
  const liveLeft = asFloat(left);
  const liveRight = asFloat(right || left);
  const n = Math.min(liveLeft.length, liveRight.length);
  const mid = new Float64Array(n);
  for (let i = 0; i < n; i += 1) mid[i] = 0.5 * (liveLeft[i] + liveRight[i]);
  const liveFp = fingerprint(mid, sampleRate);
  const hitRefs = [];
  const otherRefs = [];
  for (const ref of references || []) {
    const fp = ensureFingerprint(ref, ref.sampleRate || sampleRate);
    const entry = { name: ref.name || ref.role || 'clip', frames: fp.frames, arms: Boolean(ref.arms) };
    if (ref.arms) hitRefs.push(entry);
    else otherRefs.push(entry);
  }
  const aligned = bestAlignment(hitRefs, otherRefs, liveFp.frames);
  const hopSeconds = HOP / ANALYSIS_RATE;
  const offsetSeconds = ((liveFp.startFrame || 0) + aligned.lag) * hopSeconds;
  const matchedRef = (references || []).find((ref) => ref.arms && (ref.name || ref.role || 'clip') === aligned.name);
  const refFrames = matchedRef ? ensureFingerprint(matchedRef, matchedRef.sampleRate || sampleRate).frames.length : 0;
  const spanSeconds = Math.max(hopSeconds, (refFrames * HOP + FRAME) / ANALYSIS_RATE);
  const span = Math.max(1, Math.round(spanSeconds * sampleRate));
  const start = Math.max(0, Math.round(offsetSeconds * sampleRate));
  const winL = sliceChannel(liveLeft, start, span);
  const winR = sliceChannel(liveRight, start, span);
  const placement = stereoCues(winL, winR, sampleRate);
  const liveRms = placement.rms;
  const levelRatio = fullLevelRms ? liveRms / fullLevelRms : null;

  const identityPass = hitRefs.length > 0
    && aligned.score >= limits.audioThreshold
    && aligned.score >= aligned.otherScore + limits.audioHitMargin;
  const centerNumbersPass = placement.ild <= limits.audioMaxIld
    && Math.abs(placement.itdMs) <= limits.audioMaxItdMs
    && placement.coherence >= limits.audioMinCoherence
    && liveRms >= 1e-4;
  const levelPass = levelRatio != null
    && levelRatio >= limits.audioLevelMin
    && levelRatio <= limits.audioLevelMax;

  const pad = Math.round(sampleRate * 0.2);
  const prefixEnd = Math.max(0, start - pad);
  const suffixStart = Math.min(n, start + span + pad);
  const outside = [];
  if (prefixEnd >= Math.round(sampleRate * 0.1)) {
    outside.push(stereoCues(liveLeft.subarray(0, prefixEnd), liveRight.subarray(0, prefixEnd), sampleRate));
  }
  if (n - suffixStart >= Math.round(sampleRate * 0.1)) {
    outside.push(stereoCues(liveLeft.subarray(suffixStart), liveRight.subarray(suffixStart), sampleRate));
  }
  const monoLike = outside.some((region) => region.rms >= liveRms * limits.audioMixOutsideRatio
    && region.ild <= limits.audioMonoIld
    && Math.abs(region.itdMs) <= limits.audioMaxItdMs
    && region.coherence >= limits.audioMonoCoherence);
  const mixPass = !monoLike;

  const checks = [
    check(
      'identity',
      identityPass,
      hitRefs.length
        ? `hit ${aligned.score.toFixed(3)} (${aligned.name || 'none'}) vs other ${aligned.otherScore.toFixed(3)} (${aligned.otherName || 'none'}), need >= ${limits.audioThreshold} and margin ${limits.audioHitMargin}`
        : 'no victim-side reference loaded'
    ),
    check(
      'center',
      centerNumbersPass,
      `ILD ${placement.ild.toFixed(3)} (max ${limits.audioMaxIld}), ITD ${placement.itdMs.toFixed(3)} ms (max ${limits.audioMaxItdMs}), coherence ${placement.coherence.toFixed(3)} (min ${limits.audioMinCoherence})`
    ),
    check(
      'level',
      levelPass,
      levelRatio == null
        ? 'full level is not calibrated'
        : `ratio ${levelRatio.toFixed(3)} (need ${limits.audioLevelMin}–${limits.audioLevelMax})`
    ),
    check(
      'mix',
      mixPass,
      monoLike
        ? 'other audio in the buffer is also centered at full coherence; the center check cannot tell a local hit from a mono mix'
        : 'surrounding audio is quiet or spatially different, so a centered hit is meaningful'
    )
  ];
  const qualified = checks.every((item) => item.pass);
  return {
    name: aligned.name,
    score: aligned.score,
    otherScore: aligned.otherScore,
    otherName: aligned.otherName,
    offsetSeconds,
    ild: placement.ild,
    itdMs: placement.itdMs,
    coherence: placement.coherence,
    levelRatio,
    liveRms,
    fullLevelRms: fullLevelRms || null,
    checks,
    qualified,
    nearMiss: !qualified && aligned.score >= limits.audioThreshold * limits.audioNearMissRatio,
    at: null
  };
}

function formatDecision(decision) {
  const lines = [
    `audio ${decision.name || 'none'} score=${(decision.score || 0).toFixed(3)}`
  ];
  for (const item of decision.checks || []) {
    lines.push(`  ${item.pass ? 'PASS' : 'FAIL'} ${item.id}: ${item.detail}`);
  }
  lines.push(`  ${decision.qualified ? 'PASS' : 'FAIL'} audio-gates`);
  return lines.join('\n');
}

function createMonitor({
  references,
  thresholds,
  fullLevelRms,
  onReport,
  minIntervalMs,
  maxSeconds
}) {
  const limit = maxSeconds || 2;
  let left = new Float64Array(0);
  let right = new Float64Array(0);
  let lastRun = -1e12;
  let rate = 48000;
  const interval = minIntervalMs == null ? 80 : minIntervalMs;
  const report = onReport || (() => {});

  function append(current, extra) {
    const next = new Float64Array(current.length + extra.length);
    next.set(current, 0);
    next.set(extra, current.length);
    return next;
  }

  function trim(samples) {
    const max = Math.round(rate * limit);
    if (samples.length <= max) return samples;
    return samples.subarray(samples.length - max);
  }

  return {
    setFullLevelRms(value) { fullLevelRms = value; },
    push(nextLeft, nextRight, sampleRate, receivedAt) {
      rate = sampleRate;
      left = trim(append(left, asFloat(nextLeft)));
      right = trim(append(right, asFloat(nextRight)));
      const at = receivedAt == null ? Date.now() : receivedAt;
      if (at - lastRun < interval) return null;
      lastRun = at;
      const decision = judgeStereo({
        left,
        right,
        sampleRate,
        references,
        fullLevelRms,
        thresholds
      });
      const bufferSeconds = left.length / sampleRate;
      decision.at = at - (bufferSeconds - decision.offsetSeconds) * 1000;
      report(decision);
      return decision;
    },
    pushS16le(buffer, receivedAt) {
      const frames = Math.floor(buffer.length / 4);
      const nextLeft = new Float64Array(frames);
      const nextRight = new Float64Array(frames);
      for (let i = 0; i < frames; i += 1) {
        nextLeft[i] = buffer.readInt16LE(i * 4) / 32768;
        nextRight[i] = buffer.readInt16LE(i * 4 + 2) / 32768;
      }
      return this.push(nextLeft, nextRight, 48000, receivedAt);
    }
  };
}

function writeWav(filePath, samples, sampleRate) {
  const fs = require('fs');
  const data = asFloat(samples);
  const header = Buffer.alloc(44);
  const pcm = Buffer.alloc(data.length * 2);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  for (let i = 0; i < data.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, data[i]));
    pcm.writeInt16LE(clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), i * 2);
  }
  fs.writeFileSync(filePath, Buffer.concat([header, pcm]));
}

function readWav(filePath) {
  const fs = require('fs');
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`not a wav file: ${filePath}`);
  }
  let offset = 12;
  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let dataStart = -1;
  let dataBytes = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataStart = body;
      dataBytes = size;
      break;
    }
    offset = body + size + (size % 2);
  }
  if (dataStart < 0) throw new Error(`wav has no data chunk: ${filePath}`);
  if (![1, 3].includes(format) || ![16, 32].includes(bits) || channels < 1 || channels > 2) {
    throw new Error(`unsupported wav layout in ${filePath} (format ${format}, ${bits}-bit, ${channels} ch)`);
  }
  const frames = Math.floor(dataBytes / (channels * (bits / 8)));
  const left = new Float64Array(frames);
  const right = new Float64Array(frames);
  for (let i = 0; i < frames; i += 1) {
    for (let ch = 0; ch < channels; ch += 1) {
      const pos = dataStart + (i * channels + ch) * (bits / 8);
      let value = 0;
      if (format === 1 && bits === 16) value = buf.readInt16LE(pos) / 32768;
      else if (format === 3 && bits === 32) value = buf.readFloatLE(pos);
      else throw new Error(`unsupported wav samples in ${filePath}`);
      if (ch === 0) left[i] = value;
      else right[i] = value;
    }
    if (channels === 1) right[i] = left[i];
  }
  return { sampleRate, left, right };
}

function loadReferenceDir(dir) {
  const fs = require('fs');
  const path = require('path');
  const calibrationPath = path.join(dir, 'calibration.json');
  let fullLevelRms = null;
  if (fs.existsSync(calibrationPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(calibrationPath, 'utf8'));
      const value = Number(data.fullLevelRms);
      if (Number.isFinite(value) && value > 0) fullLevelRms = value;
    } catch (_) { /* ignore a broken calibration file */ }
  }
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return { files: [], arming: [], fullLevelRms };
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (_) {
    return { files: [], arming: [], fullLevelRms, error: 'manifest.json is not valid JSON' };
  }
  const files = [];
  for (const item of manifest.files || []) {
    const wavPath = path.join(dir, item.file || '');
    if (!item.file || !fs.existsSync(wavPath)) continue;
    const wav = readWav(wavPath);
    const samples = new Float64Array(wav.left.length);
    for (let i = 0; i < wav.left.length; i += 1) samples[i] = 0.5 * (wav.left[i] + wav.right[i]);
    const role = item.role || 'review';
    files.push({
      name: item.name || role,
      role,
      arms: role === 'hit' && item.arms !== false,
      sampleRate: wav.sampleRate,
      samples
    });
  }
  return { files, arming: files.filter((item) => item.arms), fullLevelRms };
}

function saveCalibration(dir, fullLevelRms) {
  const fs = require('fs');
  const path = require('path');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'calibration.json');
  fs.writeFileSync(file, `${JSON.stringify({
    fullLevelRms,
    savedAt: new Date().toISOString()
  }, null, 2)}\n`);
  return file;
}

module.exports = {
  ANALYSIS_RATE,
  DEFAULT_THRESHOLDS,
  createMonitor,
  fingerprint,
  formatDecision,
  judgeStereo,
  loadReferenceDir,
  readWav,
  resample,
  rms,
  saveCalibration,
  stereoCues,
  writeWav
};
