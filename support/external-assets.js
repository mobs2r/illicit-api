'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const CONFIG_PATH = path.join(__dirname, 'external-assets.json');

const KEYS = Object.freeze([
  'LIBRARY_MINECRAFT_IMAGE_URL',
  'LIBRARY_WEBFISHING_IMAGE_URL',
  'WEBFISHING_BRIDGE_DLL_URL',
  'WEBFISHING_CATALOG_URL',
  'OMERTA_SUPABASE_PROJECT_REF',
  'ATLANTIS_SUPABASE_PROJECT_REF'
]);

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

function fetchAssetSync(key, { maxBytes = 8 * 1024 * 1024, timeoutMs = 20000, env = process.env, fileConfig = readConfigFile() } = {}) {
  const url = assetUrl(key, env, fileConfig);
  if (!url) return null;
  const script = `
    const target = process.argv[1];
    const max = Number(process.argv[2]);
    fetch(target, { redirect: 'follow' }).then(async (res) => {
      if (!res.ok) {
        process.stderr.write('status ' + res.status);
        process.exit(2);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > max) {
        process.stderr.write('too large');
        process.exit(3);
      }
      process.stdout.write(buf);
    }).catch((err) => {
      process.stderr.write(err && err.message ? err.message : 'fetch failed');
      process.exit(1);
    });
  `;
  const result = spawnSync(process.execPath, ['-e', script, url, String(maxBytes)], {
    timeout: timeoutMs,
    maxBuffer: maxBytes + (64 * 1024),
    encoding: 'buffer'
  });
  if (result.error || result.status !== 0) {
    const detail = result.stderr ? result.stderr.toString('utf8').trim() : (result.error && result.error.message) || 'unavailable';
    const error = new Error(detail || 'unavailable');
    error.code = 'EXTERNAL_ASSET_UNAVAILABLE';
    throw error;
  }
  return result.stdout;
}

function loadJsonAssetSync(key, options) {
  if (!assetUrl(key, options?.env, options?.fileConfig)) return null;
  try {
    const body = fetchAssetSync(key, options);
    if (!body || !body.length) return null;
    return JSON.parse(body.toString('utf8'));
  } catch (err) {
    console.warn(`External asset ${key} unavailable: ${err.message || err}`);
    return null;
  }
}

module.exports = {
  KEYS,
  CONFIG_PATH,
  assetUrl,
  projectRef,
  configuredValue,
  fetchAssetSync,
  loadJsonAssetSync
};
