'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'external-assets.json');
const DEFAULT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_CACHE_DIR = path.join(os.tmpdir(), 'illicit-external-assets');

const KEYS = Object.freeze([
  'LIBRARY_MINECRAFT_IMAGE_URL',
  'LIBRARY_WEBFISHING_IMAGE_URL',
  'WEBFISHING_BRIDGE_DLL_URL',
  'WEBFISHING_CATALOG_URL',
  'OMERTA_SUPABASE_PROJECT_REF',
  'ATLANTIS_SUPABASE_PROJECT_REF'
]);

const defaultCache = createAssetCache();

function createAssetCache() {
  return { memory: new Map(), inflight: new Map() };
}

function readConfigFile() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function configuredValue(key, env = process.env, fileConfig = readConfigFile()) {
  const fromEnv = String(env?.[key] ?? '').trim();
  if (fromEnv) return fromEnv;
  return String(fileConfig?.[key] ?? '').trim();
}

function assetUrl(key, env = process.env, fileConfig = readConfigFile()) {
  const value = configuredValue(key, env, fileConfig);
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    if (url.username || url.password) return '';
    return url.href;
  } catch {
    return '';
  }
}

function projectRef(key, env = process.env, fileConfig = readConfigFile()) {
  const value = configuredValue(key, env, fileConfig);
  if (!/^[a-z0-9]{8,40}$/i.test(value)) return '';
  return value;
}

function nowMs(options) {
  return typeof options.now === 'function' ? options.now() : Date.now();
}

function cachePaths(url, cacheDir) {
  const hash = crypto.createHash('sha256').update(url).digest('hex');
  return {
    dir: cacheDir,
    file: path.join(cacheDir, hash),
    meta: path.join(cacheDir, `${hash}.json`)
  };
}

function readDiskCache(url, options, maxBytes) {
  try {
    const { file, meta } = cachePaths(url, options.cacheDir || DEFAULT_CACHE_DIR);
    const info = JSON.parse(fs.readFileSync(meta, 'utf8'));
    if (!info || info.url !== url || nowMs(options) >= info.expiresAt) return null;
    const body = fs.readFileSync(file);
    if (!body.length || body.length > maxBytes) return null;
    return body;
  } catch {
    return null;
  }
}

function writeDiskCache(url, body, expiresAt, cacheDir) {
  try {
    const { dir, file, meta } = cachePaths(url, cacheDir);
    fs.mkdirSync(dir, { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, body);
    fs.renameSync(temporary, file);
    fs.writeFileSync(meta, JSON.stringify({ url, expiresAt }));
  } catch (err) {
    console.warn(`External asset disk cache skipped: ${err.message || err}`);
  }
}

function remember(cache, url, body, expiresAt) {
  cache.memory.set(url, { body, expiresAt });
}

function remembered(cache, url, options, maxBytes) {
  const hit = cache.memory.get(url);
  if (!hit || nowMs(options) >= hit.expiresAt || hit.body.length > maxBytes) return null;
  return hit.body;
}

function assetError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isTimeoutError(err) {
  return err?.name === 'TimeoutError' || err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
}

async function readLimitedBody(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > maxBytes) throw assetError('External asset is too large', 'EXTERNAL_ASSET_TOO_LARGE');
    return body;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel();
        throw assetError('External asset is too large', 'EXTERNAL_ASSET_TOO_LARGE');
      }
      chunks.push(chunk);
    }
  } catch (err) {
    try { await reader.cancel(); } catch { /* already closed */ }
    throw err;
  }
  return Buffer.concat(chunks, total);
}

async function downloadAsset(url, options) {
  const timeoutMs = options.timeoutMs ?? 20000;
  const maxBytes = options.maxBytes ?? (8 * 1024 * 1024);
  const fetchImpl = options.fetchImpl || fetch;
  let timedOut = false;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetchImpl(url, {
      redirect: 'follow',
      signal: options.signal || controller.signal,
      headers: { 'user-agent': 'illicit-external-asset/1' }
    });
    if (!response.ok) throw assetError(`Upstream responded ${response.status}`, 'EXTERNAL_ASSET_UPSTREAM');
    const body = await readLimitedBody(response, maxBytes);
    if (!body.length) throw assetError('External asset was empty', 'EXTERNAL_ASSET_EMPTY');
    return body;
  } catch (err) {
    if (err?.code === 'EXTERNAL_ASSET_TOO_LARGE' || err?.code === 'EXTERNAL_ASSET_UPSTREAM' || err?.code === 'EXTERNAL_ASSET_EMPTY') throw err;
    if (timedOut || isTimeoutError(err)) throw assetError(`External asset timed out after ${timeoutMs}ms`, 'EXTERNAL_ASSET_TIMEOUT');
    throw assetError('External asset could not be downloaded', 'EXTERNAL_ASSET_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAsset(key, options = {}) {
  const env = options.env || process.env;
  const fileConfig = options.fileConfig || readConfigFile();
  const url = assetUrl(key, env, fileConfig);
  if (!url) return null;
  const maxBytes = options.maxBytes ?? (8 * 1024 * 1024);
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const cache = options.cache || defaultCache;
  const cacheDir = options.cacheDir || DEFAULT_CACHE_DIR;
  const fresh = remembered(cache, url, options, maxBytes);
  if (fresh) return fresh;
  const disk = readDiskCache(url, { ...options, cacheDir }, maxBytes);
  if (disk) {
    remember(cache, url, disk, nowMs(options) + ttlMs);
    return disk;
  }
  const flightKey = `${maxBytes}\n${url}`;
  const existing = cache.inflight.get(flightKey);
  if (existing) return existing;
  const promise = downloadAsset(url, { ...options, maxBytes }).then(body => {
    const expiresAt = nowMs(options) + ttlMs;
    remember(cache, url, body, expiresAt);
    writeDiskCache(url, body, expiresAt, cacheDir);
    return body;
  }).finally(() => {
    cache.inflight.delete(flightKey);
  });
  cache.inflight.set(flightKey, promise);
  return promise;
}

async function loadJsonAsset(key, options) {
  const body = await fetchAsset(key, options);
  if (!body) return null;
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw assetError('External asset was not valid JSON', 'EXTERNAL_ASSET_INVALID');
  }
}

module.exports = {
  KEYS,
  CONFIG_PATH,
  DEFAULT_TTL_MS,
  assetUrl,
  projectRef,
  configuredValue,
  createAssetCache,
  fetchAsset,
  loadJsonAsset
};
