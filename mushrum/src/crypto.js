import crypto from 'node:crypto';

const DUMMY_SECRET = 'mushrum-cloud-dummy-secret';
export const DUMMY_KEY_HASH = crypto.createHash('sha256').update(DUMMY_SECRET).digest();

const dummyPair = crypto.generateKeyPairSync('ed25519');
const dummySpki = dummyPair.publicKey.export({ format: 'der', type: 'spki' });
export const DUMMY_PUBLIC_KEY = Buffer.from(dummySpki.subarray(-32));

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

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export function canonicalQuery(search) {
  const raw = String(search || '').replace(/^\?/, '');
  if (!raw) return '';
  const pairs = [];
  for (const part of raw.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const key = decodeURIComponent(eq === -1 ? part : part.slice(0, eq));
    const value = decodeURIComponent(eq === -1 ? '' : part.slice(eq + 1));
    pairs.push([key, value]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return pairs.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
}

export function operatorSigningString({ method, path, query, ts, nonce, body, keyId } = {}) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''));
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  const lines = [
    String(method || '').toUpperCase(),
    String(path ?? ''),
    canonicalQuery(query),
    String(ts),
    String(nonce),
    digest
  ];
  if (keyId !== undefined && keyId !== null && String(keyId) !== '') lines.push(String(keyId));
  return lines.join('\n');
}

function ed25519PublicKey(raw) {
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki'
  });
}

export function signEd25519(privateKey, message) {
  const raw = Buffer.isBuffer(privateKey) ? privateKey : Buffer.from(privateKey);
  const seed = raw.length === 32 ? raw : raw.subarray(raw.length - 32);
  const key = crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8'
  });
  return crypto.sign(null, Buffer.from(message), key).toString('base64url');
}

export function parseEd25519PublicKey(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  let buf = null;
  if (/^(?:\\x)?[a-f0-9]{64}$/i.test(raw)) buf = Buffer.from(raw.replace(/^\\x/i, ''), 'hex');
  else {
    try {
      const decoded = Buffer.from(raw, 'base64url');
      buf = decoded.length === 32 ? decoded : Buffer.from(raw, 'base64');
    } catch {
      return null;
    }
  }
  if (!buf || buf.length !== 32) return null;
  try {
    ed25519PublicKey(buf);
    return buf;
  } catch {
    return null;
  }
}

export function verifyEd25519(publicKey, message, signature) {
  const raw = decodeBytea(publicKey);
  let sig = null;
  if (typeof signature === 'string' && signature) {
    try {
      sig = Buffer.from(signature, 'base64url');
    } catch {
      sig = null;
    }
  } else if (Buffer.isBuffer(signature)) sig = signature;
  if (!raw || raw.length !== 32 || !sig || sig.length !== 64) return false;
  try {
    return crypto.verify(null, Buffer.from(message), ed25519PublicKey(raw), sig);
  } catch {
    return false;
  }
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
