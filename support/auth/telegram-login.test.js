'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  botIdFromToken, telegramAuthorizationUrl, verifyTelegramLogin, decodeTgAuthResult, safeTelegramPhoto
} = require('./telegram-login');

const token = '123456789:AAFakeTokenForTestsOnly';

function signed(fields, secretToken = token) {
  const payload = { ...fields };
  const check = Object.keys(payload).filter(key => key !== 'hash').sort().map(key => `${key}=${payload[key]}`).join('\n');
  const secret = crypto.createHash('sha256').update(secretToken).digest();
  payload.hash = crypto.createHmac('sha256', secret).update(check).digest('hex');
  return payload;
}

test('telegram authorization URL uses the bot id and exact callback', () => {
  assert.equal(botIdFromToken(token), '123456789');
  assert.equal(botIdFromToken('not-a-token'), '');
  const url = new URL(telegramAuthorizationUrl({
    botId: '123456789',
    origin: 'https://vandambash.com',
    callbackUrl: 'https://vandambash.com/auth/telegram/callback'
  }));
  assert.equal(url.origin + url.pathname, 'https://oauth.telegram.org/auth');
  assert.equal(url.searchParams.get('bot_id'), '123456789');
  assert.equal(url.searchParams.get('origin'), 'https://vandambash.com');
  assert.equal(url.searchParams.get('return_to'), 'https://vandambash.com/auth/telegram/callback');
  assert.equal(url.searchParams.get('request_access'), 'write');
});

test('a signed Telegram login verifies and a tampered or expired payload does not', () => {
  const now = 1_800_000_000_000;
  const payload = signed({
    id: '424242',
    first_name: 'Ира',
    username: 'ira_test',
    photo_url: 'https://t.me/i/userpic/320/ira.jpg',
    auth_date: String(Math.floor(now / 1000) - 30)
  });
  const user = verifyTelegramLogin(payload, token, { now: () => now });
  assert.equal(user.id, '424242');
  assert.equal(user.username, 'ira_test');
  assert.match(user.photoUrl, /^https:\/\/t\.me\//);
  assert.throws(() => verifyTelegramLogin({ ...payload, username: 'someone-else' }, token, { now: () => now }), { code: 'TELEGRAM_INVALID' });
  assert.throws(() => verifyTelegramLogin(payload, token, { now: () => now + (2 * 24 * 60 * 60 * 1000) }), { code: 'TELEGRAM_EXPIRED' });
  assert.throws(() => verifyTelegramLogin(payload, '123456789:BBBBBBBBBBBBBBBBBBBBBB', { now: () => now }), { code: 'TELEGRAM_INVALID' });
});

test('telegram photo URLs stay on Telegram hosts and the widget result decodes', () => {
  assert.equal(safeTelegramPhoto('https://evil.example/t.me/a.jpg'), '');
  assert.equal(safeTelegramPhoto('http://t.me/a.jpg'), '');
  assert.match(safeTelegramPhoto('https://cdn4.telesco.pe/file/a.jpg'), /^https:\/\/cdn4\.telesco\.pe\//);
  const encoded = Buffer.from(JSON.stringify({ id: '7', hash: 'ab' }), 'utf8').toString('base64url');
  assert.equal(decodeTgAuthResult(encoded).id, '7');
  assert.throws(() => decodeTgAuthResult('@@not-json@@'));
});
