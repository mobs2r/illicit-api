'use strict';

const crypto = require('crypto');
const dns = require('dns').promises;
const fs = require('fs');
const net = require('net');
const path = require('path');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { spawn } = require('child_process');

const CS2_DEMO_MAGIC = Buffer.from('PBDEMS2\0', 'binary');
const SHARE_CODE_PATTERN = /^CSGO(?:-[A-Za-z0-9]{5}){5}$/;
const MIN_DEMO_BYTES = 1024 * 1024;
const ABSOLUTE_MAX_DEMO_BYTES = 2048 * 1024 * 1024;
const DEFAULT_DEMO_BYTES = 512 * 1024 * 1024;

function demoByteCap(value, fallback = DEFAULT_DEMO_BYTES) {
  const numeric = Number(value);
  const chosen = Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
  return Math.min(ABSOLUTE_MAX_DEMO_BYTES, Math.max(MIN_DEMO_BYTES, chosen));
}

// A bz2 replay is smaller than the demo it expands into, so the download cap
// is the decompressed cap. The documented compressed cap used to be 80 MiB
// after decompressed demos were raised to 512 MiB. A normal long match was
// rejected with HTTP 413 before decompression. That status is not retried,
// and the extension shows Processing failed. The configured value is
// accepted so callers can pass the environment setting; it cannot lower
// this cap.
function compressedByteCap(_configured, decompressed) {
  return demoByteCap(decompressed, DEFAULT_DEMO_BYTES);
}

function normalizeShareCode(value) {
  const code = String(value || '').trim();
  if (!SHARE_CODE_PATTERN.test(code)) throw Object.assign(new Error('Enter a valid CS2 match sharing code.'), { statusCode: 400 });
  return code;
}

function timingSafeTokenMatches(header, expectedToken) {
  if (!expectedToken || !String(header || '').startsWith('Bearer ')) return false;
  const actual = crypto.createHash('sha256').update(String(header).slice(7)).digest();
  const expected = crypto.createHash('sha256').update(String(expectedToken)).digest();
  return crypto.timingSafeEqual(actual, expected);
}

function uint64Text(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'object' && typeof value.toString === 'function') return value.toString();
  return String(value);
}

function extractValveReplay(match) {
  const rows = Array.isArray(match?.roundstatsall) ? match.roundstatsall : [];
  const candidates = [...rows].reverse().map(row => String(row?.map || '').trim()).filter(Boolean);
  const legacyMap = String(match?.roundstats_legacy?.map || '').trim();
  if (legacyMap) candidates.push(legacyMap);
  const replayUrl = candidates.find(value => /\.dem\.bz2(?:\?|$)/i.test(value));
  if (!replayUrl) throw Object.assign(new Error('Valve did not return a replay for this match. It may still be processing or may have expired.'), { statusCode: 404 });
  return {
    replayUrl,
    matchId: uint64Text(match.matchid),
    matchTime: Number(match.matchtime) > 0 ? Number(match.matchtime) : null
  };
}

function privateAddress(address) {
  let value = String(address || '').toLowerCase();
  // dns.lookup can hand back an IPv4-mapped address. The dotted form has to
  // use the same ranges as IPv4; prefix checks missed 172.16/12, link-local,
  // and 0.0.0.0/8, so a replay host could resolve onto those networks.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (mapped) {
    if (!net.isIPv4(mapped[1])) return true;
    value = mapped[1];
  }
  if (net.isIPv4(value)) {
    const parts = value.split('.').map(Number);
    return parts[0] === 10 || parts[0] === 127 || parts[0] === 0
      || (parts[0] === 169 && parts[1] === 254)
      || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
      || (parts[0] === 192 && parts[1] === 168);
  }
  return value === '::1' || value === '::' || value.startsWith('fc') || value.startsWith('fd')
    || value.startsWith('fe80:') || value.startsWith('::ffff:10.') || value.startsWith('::ffff:127.')
    || value.startsWith('::ffff:192.168.');
}

async function safeValveReplayUrl(value) {
  let url;
  try { url = new URL(value); } catch (_) {
    throw Object.assign(new Error('Valve returned an invalid replay URL.'), { statusCode: 502 });
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw Object.assign(new Error('Valve returned an unsupported replay protocol.'), { statusCode: 502 });
  if (!/^replay[a-z0-9-]*\.(?:valve\.net|csgo\.com\.cn)$/i.test(url.hostname) || !/\.dem\.bz2$/i.test(url.pathname)) {
    throw Object.assign(new Error('The replay URL was not on an approved Valve replay host.'), { statusCode: 502 });
  }
  const addresses = await dns.lookup(url.hostname, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some(item => privateAddress(item.address))) {
    throw Object.assign(new Error('The Valve replay host did not resolve to a public address.'), { statusCode: 502 });
  }
  return url;
}

function byteLimiter(limit, label) {
  let total = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      total += chunk.length;
      callback(total > limit ? Object.assign(new Error(`${label} exceeds the configured size limit.`), { statusCode: 413 }) : null, chunk);
    }
  });
}

async function fetchValveReplay(initialUrl, options = {}) {
  let url = await safeValveReplayUrl(initialUrl);
  const compressedLimit = options.compressedLimit || 512 * 1024 * 1024;
  const decompressedLimit = options.decompressedLimit || 2048 * 1024 * 1024;
  const outputPath = options.outputPath;
  if (!outputPath) throw new Error('outputPath is required');

  let response;
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(options.timeoutMs || 180000) });
    if (response.status < 300 || response.status >= 400) break;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) throw Object.assign(new Error('Valve returned a redirect without a destination.'), { statusCode: 502 });
    url = await safeValveReplayUrl(new URL(location, url));
  }
  if (!response?.ok) {
    await response?.body?.cancel();
    throw Object.assign(new Error(`Valve replay download returned HTTP ${response?.status || 502}.`), { statusCode: response?.status === 404 ? 404 : 502 });
  }
  const statedSize = Number(response.headers.get('content-length'));
  if (Number.isFinite(statedSize) && statedSize > compressedLimit) {
    await response.body?.cancel();
    throw Object.assign(new Error('Compressed Valve replay exceeds the configured size limit.'), { statusCode: 413 });
  }
  if (!response.body) throw Object.assign(new Error('Valve replay download returned no data.'), { statusCode: 502 });

  await decompressReplay(Readable.fromWeb(response.body), outputPath, { ...options, compressedLimit, decompressedLimit });
  const handle = await fs.promises.open(outputPath, 'r');
  try {
    const magic = Buffer.alloc(CS2_DEMO_MAGIC.length);
    await handle.read(magic, 0, magic.length, 0);
    if (!magic.equals(CS2_DEMO_MAGIC)) throw Object.assign(new Error('The decompressed replay is not a CS2 demo.'), { statusCode: 422 });
  } finally {
    await handle.close();
  }
  return { sourceUrl: url.toString(), outputPath: path.resolve(outputPath) };
}

async function decompressReplay(input, outputPath, options) {
  const output = fs.createWriteStream(outputPath, { flags: 'wx', mode: 0o600 });
  const compressed = byteLimiter(options.compressedLimit, 'Compressed Valve replay');
  const decompressed = byteLimiter(options.decompressedLimit, 'Decompressed CS2 demo');
  const signal = AbortSignal.timeout(options.timeoutMs || 180000);
  if ((options.native ?? process.platform !== 'win32') === false) {
    return pipeline(input, compressed, require('unbzip2-stream')(), decompressed, output, { signal });
  }
  const child = (options.spawn || spawn)('bzip2', ['-dc'], { stdio: ['pipe','pipe','ignore'], windowsHide: true });
  const exited = new Promise((resolve,reject) => {
    child.once('error', () => reject(Object.assign(new Error('Native replay decompressor unavailable.'), { statusCode: 503 })));
    child.once('close', code => code === 0 ? resolve() : reject(Object.assign(new Error('Valve replay decompression failed.'), { statusCode: 422 })));
  });
  const tasks = [exited, pipeline(input, compressed, child.stdin, { signal }), pipeline(child.stdout, decompressed, output, { signal })];
  try { await Promise.all(tasks); }
  catch (error) {
    input.destroy(); child.stdin.destroy(); child.stdout.destroy(); output.destroy(); child.kill('SIGKILL');
    await Promise.allSettled(tasks);
    throw error;
  }
}

module.exports = {
  ABSOLUTE_MAX_DEMO_BYTES,
  CS2_DEMO_MAGIC,
  DEFAULT_DEMO_BYTES,
  byteLimiter,
  compressedByteCap,
  demoByteCap,
  decompressReplay,
  extractValveReplay,
  fetchValveReplay,
  normalizeShareCode,
  privateAddress,
  safeValveReplayUrl,
  timingSafeTokenMatches,
  uint64Text
};
