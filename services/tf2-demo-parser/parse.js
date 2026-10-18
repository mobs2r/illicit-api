'use strict';

const crypto = require('crypto');
const dns = require('dns').promises;
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');

const summaryPath = fs.existsSync(path.join(__dirname, 'vendor', 'summary.js'))
  ? path.join(__dirname, 'vendor', 'summary.js')
  : path.join(__dirname, '../../support/tf2/summary.js');
const { normalizeParserReport } = require(summaryPath);

const DEMO_MAGIC = Buffer.from('HL2DEMO\0', 'binary');
const DEMO_HOSTS = new Set(['freezer.demos.tf', 'static.demos.tf']);

function privateAddress(address) {
  const value = String(address || '').toLowerCase();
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

async function safeDemoUrl(value, lookup = dns.lookup) {
  let url;
  try { url = new URL(value); } catch (_) {
    throw Object.assign(new Error('The TF2 demo URL is invalid.'), { statusCode: 400 });
  }
  if (url.protocol !== 'https:' || !DEMO_HOSTS.has(url.hostname.toLowerCase()) || !url.pathname.toLowerCase().endsWith('.dem')) {
    throw Object.assign(new Error('Only demos.tf demo downloads can be parsed.'), { statusCode: 400 });
  }
  const addresses = await lookup(url.hostname, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some(item => privateAddress(item.address))) {
    throw Object.assign(new Error('The demo host did not resolve to a public address.'), { statusCode: 502 });
  }
  return url;
}

function runParser(bin, args, timeoutMs, spawnImpl = spawn) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const out = [];
    const err = [];
    let size = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(Object.assign(new Error('The TF2 demo parser timed out.'), { statusCode: 504 }));
    }, timeoutMs);
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) {
        child.kill('SIGKILL');
        finish(Object.assign(new Error('The TF2 parser summary is too large.'), { statusCode: 422 }));
        return;
      }
      out.push(chunk);
    });
    child.stderr.on('data', chunk => {
      if (Buffer.concat(err).length < 4000) err.push(chunk);
    });
    child.once('error', () => finish(Object.assign(new Error('The TF2 demo parser is not installed.'), { statusCode: 503 })));
    child.once('close', code => {
      if (code === 3) finish(Object.assign(new Error('The linked Steam account is not present in this TF2 demo.'), { statusCode: 422 }));
      else if (code !== 0) finish(Object.assign(new Error('The file could not be parsed as a TF2 demo.'), { statusCode: 422 }));
      else finish(null, Buffer.concat(out).toString('utf8'));
    });
  });
}

async function summarizeFile(filePath, steamId, options = {}) {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const magic = Buffer.alloc(DEMO_MAGIC.length);
    await handle.read(magic, 0, magic.length, 0);
    if (!magic.equals(DEMO_MAGIC)) throw Object.assign(new Error('The file is not a TF2 demo.'), { statusCode: 422 });
  } finally {
    await handle.close();
  }
  const bin = options.bin || process.env.TF2_DEMO_PARSER_BIN || 'peen-fortress-parse';
  const stdout = await runParser(bin, [filePath, steamId], options.timeoutMs || 180000, options.spawn);
  let report;
  try { report = JSON.parse(stdout); } catch (_) {
    throw Object.assign(new Error('The TF2 parser did not return JSON.'), { statusCode: 422 });
  }
  const summary = normalizeParserReport(report, steamId, options.source || 'upload');
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(filePath), hash);
  return { ...summary, sha256: hash.digest('hex') };
}

async function writeLimited(stream, outputPath, limit, timeoutMs = 0) {
  let total = 0;
  const output = fs.createWriteStream(outputPath, { flags: 'wx', mode: 0o600 });
  const iterator = stream[Symbol.asyncIterator]();
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
  let timer = null;
  const timedOut = () => Object.assign(new Error('The TF2 demo upload timed out.'), { statusCode: 408 });
  try {
    while (true) {
      const pending = iterator.next();
      pending.catch(() => {});
      let next;
      if (deadline) {
        const left = deadline - Date.now();
        if (left <= 0) throw timedOut();
        next = await Promise.race([
          pending,
          new Promise((_, reject) => { timer = setTimeout(() => reject(timedOut()), left); })
        ]);
        clearTimeout(timer);
        timer = null;
      } else {
        next = await pending;
      }
      if (next.done) break;
      const chunk = next.value;
      total += chunk.length;
      if (total > limit) {
        throw Object.assign(new Error('The TF2 demo exceeds the configured size limit.'), { statusCode: 413 });
      }
      if (!output.write(chunk)) await new Promise(resolve => output.once('drain', resolve));
    }
    await new Promise((resolve, reject) => {
      output.end(error => error ? reject(error) : resolve());
    });
  } catch (error) {
    output.destroy();
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function downloadDemo(demoUrl, outputPath, options = {}) {
  let url = await safeDemoUrl(demoUrl, options.lookup);
  const fetchImpl = options.fetchImpl || fetch;
  const limit = options.maxBytes || 80 * 1024 * 1024;
  let response;
  for (let redirects = 0; redirects <= 2; redirects += 1) {
    response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout ? AbortSignal.timeout(options.timeoutMs || 180000) : undefined });
    if (response.status < 300 || response.status >= 400) break;
    const location = response.headers.get('location');
    await response.body?.cancel?.();
    if (!location) throw Object.assign(new Error('The demo download redirected without a destination.'), { statusCode: 502 });
    url = await safeDemoUrl(new URL(location, url), options.lookup);
  }
  if (!response?.ok || !response.body) {
    await response?.body?.cancel?.();
    throw Object.assign(new Error(`The demo download returned HTTP ${response?.status || 502}.`), { statusCode: 502 });
  }
  const stated = Number(response.headers.get('content-length'));
  if (Number.isFinite(stated) && stated > limit) {
    await response.body.cancel?.();
    throw Object.assign(new Error('The TF2 demo exceeds the configured size limit.'), { statusCode: 413 });
  }
  await writeLimited(Readable.fromWeb ? Readable.fromWeb(response.body) : response.body, outputPath, limit);
}

async function withTemp(work) {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'peen-fortress-'));
  const filePath = path.join(directory, 'match.dem');
  try { return await work(filePath); }
  finally { await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => {}); }
}

async function parseDemoUrl(demoUrl, steamId, options = {}) {
  return withTemp(async filePath => {
    await downloadDemo(demoUrl, filePath, options);
    return summarizeFile(filePath, steamId, { ...options, source: options.source || 'demos_tf' });
  });
}

async function parseDemoBytes(bytes, steamId, options = {}) {
  const limit = options.maxBytes || 80 * 1024 * 1024;
  if (!Buffer.isBuffer(bytes) || bytes.length > limit) {
    throw Object.assign(new Error('The TF2 demo exceeds the configured size limit.'), { statusCode: 413 });
  }
  return withTemp(async filePath => {
    await fs.promises.writeFile(filePath, bytes, { mode: 0o600 });
    return summarizeFile(filePath, steamId, options);
  });
}

async function parseDemoStream(stream, steamId, options = {}) {
  const limit = options.maxBytes || 80 * 1024 * 1024;
  return withTemp(async filePath => {
    await writeLimited(stream, filePath, limit, options.uploadTimeoutMs || options.timeoutMs || 0);
    return summarizeFile(filePath, steamId, options);
  });
}

module.exports = {
  DEMO_HOSTS,
  downloadDemo,
  parseDemoBytes,
  parseDemoStream,
  parseDemoUrl,
  privateAddress,
  runParser,
  safeDemoUrl,
  summarizeFile
};
