'use strict';

const crypto = require('crypto');

const TELEGRAM_AUTH_ORIGIN = 'https://oauth.telegram.org/auth';
const MAX_SKEW_SECONDS = 30;
const DEFAULT_MAX_AGE_SECONDS = 24 * 60 * 60;

function botIdFromToken(token) {
  const match = String(token || '').match(/^(\d{5,}):[A-Za-z0-9_-]{20,}$/);
  return match ? match[1] : '';
}

function telegramAuthorizationUrl({ botId, origin, callbackUrl }) {
  const url = new URL(TELEGRAM_AUTH_ORIGIN);
  url.searchParams.set('bot_id', String(botId || ''));
  url.searchParams.set('origin', String(origin || ''));
  url.searchParams.set('return_to', String(callbackUrl || ''));
  url.searchParams.set('request_access', 'write');
  return url.toString();
}

function dataCheckString(payload) {
  return Object.keys(payload)
    .filter(key => key !== 'hash' && payload[key] !== undefined && payload[key] !== null)
    .sort()
    .map(key => `${key}=${payload[key]}`)
    .join('\n');
}

function verifyTelegramLogin(payload, botToken, options = {}) {
  const data = payload && typeof payload === 'object' ? payload : {};
  const id = String(data.id || '');
  const hash = String(data.hash || '');
  if (!/^\d{5,}$/.test(id)) throw Object.assign(new Error('Invalid Telegram id'), { code: 'TELEGRAM_INVALID' });
  if (!/^[a-f0-9]{64}$/i.test(hash)) throw Object.assign(new Error('Invalid Telegram hash'), { code: 'TELEGRAM_INVALID' });
  if (!botIdFromToken(botToken)) throw Object.assign(new Error('Telegram bot token is not configured'), { code: 'TELEGRAM_NOT_CONFIGURED' });
  const authDate = Number(data.auth_date);
  if (!Number.isFinite(authDate)) throw Object.assign(new Error('Invalid Telegram auth date'), { code: 'TELEGRAM_INVALID' });
  const nowSeconds = Math.floor((options.now ? options.now() : Date.now()) / 1000);
  const maxAge = Number(options.maxAgeSeconds) > 0 ? Number(options.maxAgeSeconds) : DEFAULT_MAX_AGE_SECONDS;
  if (authDate > nowSeconds + MAX_SKEW_SECONDS) throw Object.assign(new Error('Telegram auth date is in the future'), { code: 'TELEGRAM_EXPIRED' });
  if (nowSeconds - authDate > maxAge) throw Object.assign(new Error('Telegram login expired'), { code: 'TELEGRAM_EXPIRED' });
  const secret = crypto.createHash('sha256').update(String(botToken)).digest();
  const hmac = crypto.createHmac('sha256', secret).update(dataCheckString(data)).digest('hex');
  const left = Buffer.from(hmac, 'hex');
  const right = Buffer.from(hash, 'hex');
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
    throw Object.assign(new Error('Telegram login hash mismatch'), { code: 'TELEGRAM_INVALID' });
  }
  return {
    id,
    username: String(data.username || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32),
    firstName: String(data.first_name || '').slice(0, 64),
    lastName: String(data.last_name || '').slice(0, 64),
    photoUrl: safeTelegramPhoto(data.photo_url),
    authDate
  };
}

function safeTelegramPhoto(value) {
  try {
    const url = new URL(String(value || ''));
    const host = url.hostname.toLowerCase();
    const allowed = host === 't.me' || host.endsWith('.t.me') || host.endsWith('.telegram.org') || host.endsWith('.telesco.pe');
    if (url.protocol === 'https:' && allowed) return url.toString();
  } catch (err) {
    return '';
  }
  return '';
}

function decodeTgAuthResult(value) {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const json = Buffer.from(normalized, 'base64').toString('utf8');
  const parsed = JSON.parse(json);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('Invalid Telegram result'), { code: 'TELEGRAM_INVALID' });
  }
  return parsed;
}

function loginFieldsFromQuery(query) {
  const read = key => {
    const value = query?.[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const fields = {};
  for (const key of ['id', 'first_name', 'last_name', 'username', 'photo_url', 'auth_date', 'hash']) {
    const value = read(key);
    if (value !== undefined && value !== null && value !== '') fields[key] = String(value);
  }
  return fields;
}

module.exports = {
  botIdFromToken,
  telegramAuthorizationUrl,
  verifyTelegramLogin,
  decodeTgAuthResult,
  loginFieldsFromQuery,
  safeTelegramPhoto
};
