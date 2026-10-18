import crypto from 'node:crypto';

const DUMMY_SECRET = 'mushrum-cloud-dummy-secret';
export const DUMMY_KEY_HASH = crypto.createHash('sha256').update(DUMMY_SECRET).digest();

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

export function subjectHash(steamId, pepper) {
  return crypto.createHmac('sha256', String(pepper)).update(String(steamId)).digest('hex');
}

export function verifyKeySecret(secret, stored) {
  const digest = sha256(secret);
  const given = decodeBytea(stored);
  if (!given || given.length !== digest.length) {
    crypto.timingSafeEqual(digest, digest);
    return false;
  }
  return crypto.timingSafeEqual(digest, given);
}

export function verifyBearerSecret(presented, expected) {
  const left = Buffer.from(String(presented));
  const right = Buffer.from(String(expected || ''));
  if (!expected || left.length !== right.length) {
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

export function decodeBytea(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === 'string') {
    const hex = value.replace(/^\\x/i, '');
    if (/^[a-f0-9]+$/i.test(hex) && hex.length % 2 === 0) return Buffer.from(hex, 'hex');
  }
  return null;
}

export async function verifyPassword(password, hash) {
  if (typeof password !== 'string' || !password || typeof hash !== 'string' || !hash) return false;
  if (hash.startsWith('$argon2')) {
    const { verify } = await import('@node-rs/argon2');
    return verify(hash, password);
  }
  if (hash.startsWith('$2a$') || hash.startsWith('$2b$') || hash.startsWith('$2y$')) {
    const bcrypt = await import('bcryptjs');
    return bcrypt.default.compare(password, hash);
  }
  return false;
}

export function signAdminToken(fields, secret) {
  const payload = Buffer.from(JSON.stringify(fields)).toString('base64url');
  const sig = crypto.createHmac('sha256', String(secret)).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function readAdminToken(token, secret, now = Date.now()) {
  if (!token || !secret || !String(token).includes('.')) return null;
  const [payload, sig] = String(token).split('.');
  if (!payload || !sig || String(token).split('.').length !== 2) return null;
  const expected = crypto.createHmac('sha256', String(secret)).update(payload).digest('base64url');
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < now) return null;
    if (typeof parsed.accountId !== 'string' || typeof parsed.kind !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function signSession(expiresAt, adminHash) {
  const payload = Buffer.from(JSON.stringify({ exp: expiresAt })).toString('base64url');
  const sig = crypto.createHmac('sha256', adminHash).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function readSession(token, adminHash, now = Date.now()) {
  if (!token || !adminHash || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', adminHash).update(payload).digest('base64url');
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < now) return null;
    return parsed;
  } catch {
    return null;
  }
}
