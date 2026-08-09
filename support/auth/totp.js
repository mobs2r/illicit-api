const crypto = require('crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function encodeBase32(value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
  let bits = 0;
  let buffer = 0;
  let output = '';
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return output;
}

function decodeBase32(value) {
  const normalized = String(value || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let buffer = 0;
  const bytes = [];
  for (const character of normalized) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index < 0) throw new Error('Invalid Base32 secret');
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpSecret(byteLength = 20) {
  return encodeBase32(crypto.randomBytes(Math.max(16, Number(byteLength) || 20)));
}

function hotpForCounter(secret, counter, options = {}) {
  const digits = Math.max(6, Math.min(8, Number(options.digits) || 6));
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto
    .createHmac(String(options.algorithm || 'sha1').toLowerCase(), decodeBase32(secret))
    .update(counterBuffer)
    .digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = (
    ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff)
  ) >>> 0;
  return String(binary % (10 ** digits)).padStart(digits, '0');
}

function timingSafeCodeMatch(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function verifyTotpCode(secret, value, options = {}) {
  const code = String(value || '').replace(/\s/g, '');
  const digits = Math.max(6, Math.min(8, Number(options.digits) || 6));
  if (!new RegExp(`^\\d{${digits}}$`).test(code)) return null;
  const period = Math.max(15, Number(options.period) || 30);
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const currentCounter = Math.floor(now / 1000 / period);
  const window = Math.max(0, Math.min(2, Number(options.window) || 0));
  const lastCounter = options.lastCounter === null || options.lastCounter === undefined
    ? null
    : Number(options.lastCounter);
  for (let offset = -window; offset <= window; offset += 1) {
    const counter = currentCounter + offset;
    if (counter < 0 || (lastCounter !== null && counter <= lastCounter)) continue;
    if (timingSafeCodeMatch(hotpForCounter(secret, counter, { digits, algorithm: options.algorithm }), code)) {
      return counter;
    }
  }
  return null;
}

function buildOtpAuthUri(secret, accountName, options = {}) {
  const issuer = String(options.issuer || 'OMERTA').trim() || 'OMERTA';
  const label = `${issuer}:${String(accountName || 'account').trim() || 'account'}`;
  const params = new URLSearchParams({
    secret: String(secret || ''),
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30'
  });
  return `otpauth://totp/${encodeURIComponent(label)}?${params.toString()}`;
}

module.exports = {
  buildOtpAuthUri,
  decodeBase32,
  encodeBase32,
  generateTotpSecret,
  hotpForCounter,
  verifyTotpCode
};
