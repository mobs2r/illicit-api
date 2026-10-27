'use strict';

const fs = require('fs');
const path = require('path');
const { resolveInstall } = require('./platform');

const MODES = Object.freeze(['shock', 'vibrate', 'beep']);
const ABSOLUTE_MAX_INTENSITY = 100;
const ABSOLUTE_MAX_DURATION = 15;
const MIN_COOLDOWN_SECONDS = 1;
const MAX_COOLDOWN_SECONDS = 3600;
const MIN_CORRELATION_MS = 500;
const MAX_CORRELATION_MS = 15000;
const PLACEHOLDER_TOKEN = 'replace-with-a-long-random-token';

const ENV_KEYS = Object.freeze({
  PISHOCK_USERNAME: 'username',
  PISHOCK_APIKEY: 'apiKey',
  PISHOCK_CODE: 'code',
  CHASTERSTRIKE_MODE: 'mode',
  CHASTERSTRIKE_DRY_RUN: 'dryRun',
  CHASTERSTRIKE_INTENSITY: 'intensity',
  CHASTERSTRIKE_DURATION: 'duration',
  CHASTERSTRIKE_MAX_INTENSITY: 'maxIntensity',
  CHASTERSTRIKE_MAX_DURATION: 'maxDuration',
  CHASTERSTRIKE_COOLDOWN_SECONDS: 'cooldownSeconds',
  CHASTERSTRIKE_GSI_PORT: 'gsiPort',
  CHASTERSTRIKE_GSI_TOKEN: 'gsiToken',
  CHASTERSTRIKE_CONSOLE_LOG: 'consoleLogPath',
  CHASTERSTRIKE_LOCAL_NAME: 'localPlayerName',
  CHASTERSTRIKE_LOCAL_STEAMID: 'localSteamId',
  CHASTERSTRIKE_CORRELATION_MS: 'correlationWindowMs',
  CHASTERSTRIKE_AUDIO: 'audioEnabled',
  CHASTERSTRIKE_AUDIO_WINDOW_MS: 'audioWindowMs',
  CHASTERSTRIKE_AUDIO_THRESHOLD: 'audioThreshold',
  CHASTERSTRIKE_AUDIO_MAX_ILD: 'audioMaxIld',
  CHASTERSTRIKE_AUDIO_MAX_ITD_MS: 'audioMaxItdMs',
  CHASTERSTRIKE_AUDIO_LEVEL_MIN: 'audioLevelMin',
  CHASTERSTRIKE_AUDIO_LEVEL_MAX: 'audioLevelMax',
  CHASTERSTRIKE_AUDIO_FULL_RMS: 'audioFullLevelRms',
  CHASTERSTRIKE_AUDIO_BACKEND: 'audioBackend',
  CHASTERSTRIKE_CS2_DIR: 'cs2Dir',
  CHASTERSTRIKE_API_BASE_URL: 'apiBaseUrl',
  CHASTERSTRIKE_LOCK_ID: 'lockId',
  CHASTERSTRIKE_REFERENCE_DIR: 'referenceDir'
});

function parseEnvFile(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function applyKnownEnv(target, env) {
  if (!env) return target;
  for (const [envKey, field] of Object.entries(ENV_KEYS)) {
    if (env[envKey] == null || env[envKey] === '') continue;
    target[field] = env[envKey];
  }
  return target;
}

function parseBool(value, fallback, name, errors) {
  if (value == null || value === '') return fallback;
  if (value === true || value === false) return value;
  const text = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(text)) return true;
  if (['false', '0', 'no', 'off'].includes(text)) return false;
  errors.push(`${name} must be true or false`);
  return true;
}

function capFloat(value, { fallback, min, max, name, errors, warnings }) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) {
    errors.push(`${name} must be a number`);
    return fallback;
  }
  if (n > max) {
    warnings.push(`${name} capped at ${max}`);
    return max;
  }
  if (n < min) {
    warnings.push(`${name} raised to ${min}`);
    return min;
  }
  return n;
}

function capInt(value, { fallback, min, max, name, errors, warnings, raiseToMin }) {
  if (value == null || value === '') return Math.min(Math.max(fallback, min), max);
  const n = Number(value);
  if (!Number.isInteger(n)) {
    errors.push(`${name} must be a whole number`);
    return Math.min(Math.max(fallback, min), max);
  }
  if (n > max) {
    warnings.push(`${name} capped at ${max}`);
    return max;
  }
  if (n < min) {
    if (raiseToMin) {
      warnings.push(`${name} raised to ${min}`);
      return min;
    }
    errors.push(`${name} must be at least ${min}`);
    return min;
  }
  return n;
}

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const errors = [];
  const warnings = [];
  let mode;
  let dryRun = parseBool(input.dryRun, true, 'dryRun', errors);
  const modeMissing = !Object.prototype.hasOwnProperty.call(input, 'mode') || input.mode === '';
  if (modeMissing) {
    mode = 'shock';
  } else {
    mode = input.mode == null ? '' : String(input.mode).trim().toLowerCase();
    if (!MODES.includes(mode)) {
      errors.push('mode must be shock, vibrate, or beep');
      mode = null;
      dryRun = true;
    }
  }
  const maxIntensity = capInt(input.maxIntensity, {
    fallback: 25, min: 1, max: ABSOLUTE_MAX_INTENSITY, name: 'maxIntensity', errors, warnings
  });
  const maxDuration = capInt(input.maxDuration, {
    fallback: 2, min: 1, max: ABSOLUTE_MAX_DURATION, name: 'maxDuration', errors, warnings
  });
  const intensity = capInt(input.intensity, {
    fallback: Math.min(10, maxIntensity), min: 1, max: maxIntensity, name: 'intensity', errors, warnings
  });
  const duration = capInt(input.duration, {
    fallback: Math.min(1, maxDuration), min: 1, max: maxDuration, name: 'duration', errors, warnings
  });
  const cooldownSeconds = capInt(input.cooldownSeconds, {
    fallback: 10, min: MIN_COOLDOWN_SECONDS, max: MAX_COOLDOWN_SECONDS, name: 'cooldownSeconds', errors, warnings, raiseToMin: true
  });
  const correlationWindowMs = capInt(input.correlationWindowMs, {
    fallback: 5000, min: MIN_CORRELATION_MS, max: MAX_CORRELATION_MS, name: 'correlationWindowMs', errors, warnings, raiseToMin: true
  });
  const audioEnabled = parseBool(input.audioEnabled, true, 'audioEnabled', errors);
  let audioWindowMs = capInt(input.audioWindowMs, {
    fallback: 300, min: 50, max: 500, name: 'audioWindowMs', errors, warnings, raiseToMin: true
  });
  if (audioWindowMs > 300) warnings.push('audioWindowMs is wider than 300; a wider window can pair a nearby Zeus with your death');
  const audioThreshold = capFloat(input.audioThreshold, {
    fallback: 0.82, min: 0.6, max: 0.99, name: 'audioThreshold', errors, warnings
  });
  const audioMaxIld = capFloat(input.audioMaxIld, {
    fallback: 0.05, min: 0.005, max: 0.12, name: 'audioMaxIld', errors, warnings
  });
  const audioMaxItdMs = capFloat(input.audioMaxItdMs, {
    fallback: 0.03, min: 0.005, max: 0.08, name: 'audioMaxItdMs', errors, warnings
  });
  const audioLevelMin = capFloat(input.audioLevelMin, {
    fallback: 0.75, min: 0.5, max: 0.95, name: 'audioLevelMin', errors, warnings
  });
  const audioLevelMax = capFloat(input.audioLevelMax, {
    fallback: 1.25, min: 1.05, max: 1.5, name: 'audioLevelMax', errors, warnings
  });
  let audioFullLevelRms = null;
  if (input.audioFullLevelRms != null && input.audioFullLevelRms !== '') {
    const rms = Number(input.audioFullLevelRms);
    if (!Number.isFinite(rms) || rms <= 0) errors.push('audioFullLevelRms must be a positive number');
    else audioFullLevelRms = rms;
  }
  const referenceDir = String(input.referenceDir || 'references').trim() || 'references';
  let audioBackend = String(input.audioBackend == null ? 'auto' : input.audioBackend).trim().toLowerCase();
  if (!audioBackend) audioBackend = 'auto';
  if (!['auto', 'wasapi', 'pipewire', 'pulse'].includes(audioBackend)) {
    warnings.push('audioBackend must be auto, wasapi, pipewire, or pulse');
    audioBackend = 'auto';
  }
  const cs2Dir = String(input.cs2Dir || '').trim();
  const apiBaseUrl = String(input.apiBaseUrl || '').trim().replace(/\/+$/, '');
  const lockId = String(input.lockId || '').trim();
  const gsiPort = capInt(input.gsiPort, {
    fallback: 3199, min: 1, max: 65535, name: 'gsiPort', errors, warnings
  });
  const gsiToken = String(input.gsiToken || '').trim();
  if (gsiToken && gsiToken === PLACEHOLDER_TOKEN) {
    warnings.push('gsiToken is still the example placeholder; generate a private token');
  } else if (gsiToken && gsiToken.length < 16) {
    warnings.push('gsiToken is shorter than 16 characters');
  }
  const config = {
    mode,
    dryRun,
    intensity,
    duration,
    maxIntensity,
    maxDuration,
    cooldownSeconds,
    cooldownMs: cooldownSeconds * 1000,
    correlationWindowMs,
    audioEnabled,
    audioWindowMs,
    audioThreshold,
    audioNearMissRatio: 0.85,
    audioHitMargin: 0.08,
    audioMaxIld,
    audioMaxItdMs,
    audioMinCoherence: 0.9,
    audioLevelMin,
    audioLevelMax,
    audioFullLevelRms,
    audioBackend,
    cs2Dir,
    apiBaseUrl,
    lockId,
    referenceDir,
    gsiPort,
    gsiToken,
    consoleLogPath: String(input.consoleLogPath || '').trim(),
    localPlayerName: String(input.localPlayerName || '').trim(),
    localSteamId: String(input.localSteamId || '').trim(),
    username: String(input.username || '').trim(),
    apiKey: String(input.apiKey || '').trim(),
    code: String(input.code || '').trim()
  };
  return { config, errors, warnings };
}

function publicConfig(config) {
  return {
    dryRun: config.dryRun,
    mode: config.mode,
    intensity: config.intensity,
    duration: config.duration,
    maxIntensity: config.maxIntensity,
    maxDuration: config.maxDuration,
    cooldownSeconds: config.cooldownSeconds,
    correlationWindowMs: config.correlationWindowMs,
    audioEnabled: config.audioEnabled,
    audioWindowMs: config.audioWindowMs,
    audioThreshold: config.audioThreshold,
    audioMaxIld: config.audioMaxIld,
    audioMaxItdMs: config.audioMaxItdMs,
    audioLevelMin: config.audioLevelMin,
    audioLevelMax: config.audioLevelMax,
    audioFullLevelSet: Boolean(config.audioFullLevelRms),
    audioBackend: config.audioBackend || 'auto',
    referenceDir: config.referenceDir,
    platform: config.platform || '',
    cs2Dir: config.cs2Dir || null,
    gsiCfgPath: config.gsiCfgPath || null,
    apiBaseUrl: config.apiBaseUrl || null,
    lockIdSet: Boolean(config.lockId),
    gsiHost: '127.0.0.1',
    gsiPort: config.gsiPort,
    gsiTokenSet: Boolean(config.gsiToken),
    consoleLogPath: config.consoleLogPath || null,
    localPlayerName: config.localPlayerName || null,
    localSteamIdSet: Boolean(config.localSteamId),
    credentialsSet: Boolean(config.username && config.apiKey && config.code)
  };
}

function secretsFrom(config) {
  return {
    username: config.username,
    apiKey: config.apiKey,
    code: config.code,
    complete: Boolean(config.username && config.apiKey && config.code)
  };
}

function applyInstallDefaults(config, install, warnings) {
  config.platform = install.platform || '';
  config.gsiCfgPath = install.gsiCfgPath || '';
  if (!config.cs2Dir && install.cs2Dir) config.cs2Dir = install.cs2Dir;
  if (!config.consoleLogPath && install.consoleLogPath) config.consoleLogPath = install.consoleLogPath;
  if (config.cs2Dir && !install.found) warnings.push('cs2Dir does not exist');
  else if (!install.found && install.platform) {
    warnings.push('CS2 install was not found. Set cs2Dir to the Counter-Strike Global Offensive folder. Linux looks in ~/.steam/steam, ~/.local/share/Steam, and the Steam Flatpak folder. A Proton prefix is not searched.');
  }
  return config;
}

function loadConfigFiles(dir, env = process.env, deps = {}) {
  const configPath = env.CHASTERSTRIKE_CONFIG || path.join(dir, 'config.json');
  const errors = [];
  let fileConfig = {};
  if (fs.existsSync(configPath)) {
    let text = '';
    try {
      text = fs.readFileSync(configPath, 'utf8');
      fileConfig = JSON.parse(text);
    } catch (_) {
      errors.push('config.json is not valid JSON.');
      fileConfig = {};
    }
    if (!fileConfig || typeof fileConfig !== 'object' || Array.isArray(fileConfig)) {
      errors.push('config.json must be a JSON object.');
      fileConfig = {};
    }
  }
  const envPath = path.join(path.dirname(configPath), '.env');
  let envFile = {};
  if (fs.existsSync(envPath)) envFile = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
  const merged = { ...fileConfig };
  applyKnownEnv(merged, envFile);
  applyKnownEnv(merged, env);
  const normalized = normalizeConfig(merged);
  const install = resolveInstall({
    platform: deps.platform || process.platform,
    env,
    home: deps.home != null ? deps.home : (env.HOME || env.USERPROFILE || ''),
    cs2Dir: normalized.config.cs2Dir,
    existsSync: deps.existsSync || fs.existsSync,
    readFileSync: deps.readFileSync || fs.readFileSync
  });
  applyInstallDefaults(normalized.config, install, normalized.warnings);
  normalized.errors = errors.concat(normalized.errors);
  normalized.configPath = configPath;
  normalized.install = install;
  return normalized;
}

module.exports = {
  ABSOLUTE_MAX_DURATION,
  ABSOLUTE_MAX_INTENSITY,
  ENV_KEYS,
  MIN_COOLDOWN_SECONDS,
  PLACEHOLDER_TOKEN,
  applyKnownEnv,
  loadConfigFiles,
  normalizeConfig,
  parseEnvFile,
  publicConfig,
  secretsFrom
};
