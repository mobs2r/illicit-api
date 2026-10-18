// Drop-in helpers for sister services and Mushrum Cloud operators.
// No dependencies beyond node:crypto. Do not log steam ids, notes, or private keys.
// The operator holds the Ed25519 seed. This file never generates one.

import crypto from 'node:crypto';
import { operatorSigningString, signEd25519 } from '../src/crypto.js';

const ADVISORY = 'Trust shown here is advisory. Use it for human review. It is not an automatic ban.';
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function privateSeed(value) {
  if (Buffer.isBuffer(value)) {
    if (value.length === 32) return value;
    if (value.length === ED25519_PKCS8_PREFIX.length + 32 && value.subarray(0, ED25519_PKCS8_PREFIX.length).equals(ED25519_PKCS8_PREFIX)) {
      return value.subarray(-32);
    }
  }
  const text = String(value || '').trim();
  if (/^[a-f0-9]{64}$/i.test(text)) return Buffer.from(text, 'hex');
  const decoded = Buffer.from(text, 'base64url');
  if (decoded.length !== 32) throw new Error('bad_private_key');
  return decoded;
}

export function signOperatorRequest({ method, path, query = '', body = '', keyId, privateKey, ts, nonce } = {}) {
  const stamp = String(ts ?? Math.floor(Date.now() / 1000));
  const nonceValue = nonce || crypto.randomBytes(16).toString('base64url');
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''));
  const signature = signEd25519(privateSeed(privateKey), operatorSigningString({
    method,
    path,
    query,
    ts: stamp,
    nonce: nonceValue,
    body: payload,
    keyId
  }));
  return {
    body: payload,
    headers: {
      'x-mushrum-key-id': String(keyId),
      'x-mushrum-ts': stamp,
      'x-mushrum-nonce': nonceValue,
      'x-mushrum-signature': signature
    }
  };
}

async function send(url, options) {
  const response = await fetch(url, { ...options, signal: options.signal || AbortSignal.timeout(5000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error || 'mushrum_request_failed');
    error.status = response.status;
    error.code = body.error || 'error';
    throw error;
  }
  return body;
}

export function createCloudClient({ baseUrl, keyId, privateKey }) {
  const root = String(baseUrl || '').replace(/\/$/, '');
  return {
    advisory: ADVISORY,
    lookup(steamId64) {
      const body = JSON.stringify({ steamId64: String(steamId64) });
      const signed = signOperatorRequest({
        method: 'POST',
        path: '/v1/cloud/lookup',
        body,
        keyId,
        privateKey
      });
      return send(`${root}/v1/cloud/lookup`, {
        method: 'POST',
        headers: { ...signed.headers, 'content-type': 'application/json' },
        body
      });
    }
  };
}

export function createConsentClient({ baseUrl, product, secret }) {
  const root = String(baseUrl || '').replace(/\/$/, '');
  const headers = {
    authorization: `Bearer cs_${product}.${secret}`,
    'content-type': 'application/json'
  };
  const accountQuery = (productAccountId) => `productAccountId=${encodeURIComponent(productAccountId)}`;
  return {
    getSharing(productAccountId) {
      return send(`${root}/v1/sharing?${accountQuery(productAccountId)}`, { headers });
    },
    operatorView(productAccountId) {
      return send(`${root}/v1/sharing/operator-view?${accountQuery(productAccountId)}`, { headers });
    },
    setSharing(productAccountId, mushrumCloud) {
      return send(`${root}/v1/sharing`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ productAccountId, mushrumCloud: mushrumCloud === true })
      });
    },
    appeal(productAccountId, note) {
      return send(`${root}/v1/sharing/appeal`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ productAccountId, note: String(note || '') })
      });
    }
  };
}
