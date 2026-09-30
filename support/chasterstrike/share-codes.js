'use strict';

const crypto = require('crypto');

const CS2_SHARE_CODE_PATTERN = /^CSGO(?:-[A-Za-z0-9]{5}){5}$/;
const STEAM_GAME_AUTH_CODE_PATTERN = /^[A-Za-z0-9]{4}-[A-Za-z0-9]{5}-[A-Za-z0-9]{4}$/;

function normalizeCs2ShareCode(value) {
  const raw = String(value || '').trim();
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch (_) { /* validation below returns the normal user-facing error */ }
  // CS2 copies a steam://rungame URI to the clipboard. Pull the share code
  // out of that URI so users do not have to delete the launch prefix.
  const copied = decoded.match(/CSGO(?:-[A-Za-z0-9]{5}){5}/);
  const normalized = copied ? copied[0] : decoded;
  if (!CS2_SHARE_CODE_PATTERN.test(normalized)) {
    const error = new Error('Enter a complete CS2 sharing code (CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx).');
    error.code = 'INVALID_CS2_SHARE_CODE';
    throw error;
  }
  return `CSGO-${normalized.slice(5).split('-').map(group => group).join('-')}`;
}

function normalizeSteamGameAuthCode(value) {
  const normalized = String(value || '').trim().toUpperCase();
  if (!STEAM_GAME_AUTH_CODE_PATTERN.test(normalized)) {
    const error = new Error('Enter the Steam game authentication code in AAAA-AAAAA-AAAA format.');
    error.code = 'INVALID_STEAM_GAME_AUTH_CODE';
    throw error;
  }
  return normalized;
}

function maskCs2ShareCode(value) {
  const normalized = normalizeCs2ShareCode(value);
  const groups = normalized.split('-');
  return `CSGO-${groups.slice(1, -1).map(() => '•••••').join('-')}-${groups.at(-1)}`;
}

function secretFingerprint(value, key) {
  const normalizedKey = Buffer.isBuffer(key) ? key : Buffer.from(String(key || ''), 'utf8');
  if (!normalizedKey.length) throw new Error('A fingerprint key is required.');
  return crypto.createHmac('sha256', normalizedKey).update(String(value || ''), 'utf8').digest('hex');
}

function parseRetryAfterMs(value, now = Date.now()) {
  const raw = String(value || '').trim();
  if (!raw) return 0;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 24 * 60 * 60 * 1000);
  const date = new Date(raw).getTime();
  if (!Number.isFinite(date)) return 0;
  return Math.max(0, Math.min(date - now, 24 * 60 * 60 * 1000));
}

module.exports = {
  CS2_SHARE_CODE_PATTERN,
  STEAM_GAME_AUTH_CODE_PATTERN,
  maskCs2ShareCode,
  normalizeCs2ShareCode,
  normalizeSteamGameAuthCode,
  parseRetryAfterMs,
  secretFingerprint
};
