'use strict';

const crypto = require('node:crypto');

// AES-256-GCM for user-supplied model keys and webhook secrets.
// BOT_SECRETS_KEY is one base64 key (id "primary" unless BOT_SECRETS_KEY_ID is set).
// BOT_SECRETS_KEYS is "id:base64,id:base64" so an old id can still decrypt after rotation.
function fail(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

function decodeKey(value) {
  const raw = Buffer.from(String(value || '').trim(), 'base64');
  if (raw.length !== 32) throw fail(503, 'BOT_SECRETS_KEY must be 32 bytes, base64-encoded.');
  return raw;
}

function loadKeyRing(env = process.env) {
  const ring = new Map();
  const packed = String(env.BOT_SECRETS_KEYS || '').trim();
  if (packed) {
    for (const part of packed.split(',')) {
      const piece = part.trim();
      if (!piece) continue;
      const split = piece.indexOf(':');
      if (split <= 0) throw fail(503, 'BOT_SECRETS_KEYS entries look like id:base64.');
      const id = piece.slice(0, split).trim();
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) throw fail(503, 'BOT_SECRETS_KEYS ids are short labels.');
      ring.set(id, decodeKey(piece.slice(split + 1)));
    }
  }
  if (env.BOT_SECRETS_KEY) {
    const id = String(env.BOT_SECRETS_KEY_ID || 'primary').trim() || 'primary';
    if (!ring.has(id)) ring.set(id, decodeKey(env.BOT_SECRETS_KEY));
  }
  const activeId = String(env.BOT_SECRETS_KEY_ID || '').trim() || (ring.has('primary') ? 'primary' : [...ring.keys()][0] || '');
  return { ring, activeId };
}

function createSecretBox(env = process.env) {
  const { ring, activeId } = loadKeyRing(env);
  function requireActive() {
    const bytes = ring.get(activeId);
    if (!bytes) throw fail(503, 'Bot secret storage is not configured.');
    return { id: activeId, bytes };
  }
  function encrypt(plain, aad) {
    if (!aad) throw fail(400, 'Secret purpose is required.');
    const key = requireActive();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key.bytes, iv);
    cipher.setAAD(Buffer.from(String(aad), 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      keyId: key.id,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64')
    };
  }
  function decrypt(row, aad) {
    const bytes = ring.get(String(row?.keyId || row?.key_id || ''));
    if (!bytes) throw fail(503, 'Bot secret key id is not available.');
    if (!aad) throw fail(503, 'Bot secret could not be read.');
    const iv = Buffer.from(String(row.iv || ''), 'base64');
    const tag = Buffer.from(String(row.tag || ''), 'base64');
    const data = Buffer.from(String(row.ciphertext || ''), 'base64');
    if (iv.length !== 12 || tag.length !== 16 || !data.length) throw fail(503, 'Bot secret could not be read.');
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', bytes, iv);
      decipher.setAAD(Buffer.from(String(aad), 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch {
      throw fail(503, 'Bot secret could not be read.');
    }
  }
  return {
    encrypt,
    decrypt,
    activeId: () => activeId,
    configured: () => Boolean(ring.get(activeId))
  };
}

function last4(secret) {
  const text = String(secret || '');
  return text.length >= 4 ? text.slice(-4) : '';
}

function redact(text, secret) {
  const value = String(text || '');
  const hidden = String(secret || '');
  if (!hidden || hidden.length < 8) return value;
  return value.split(hidden).join('[redacted]');
}

function secretAad(botId, purpose) {
  return `${botId}:${purpose}`;
}

module.exports = { createSecretBox, last4, redact, loadKeyRing, secretAad };
