import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { canonicalQuery, operatorSigningString, signEd25519, verifyEd25519 } from '../src/crypto.js';
import { signOperatorRequest } from '../client/cloud.js';
import { appWith, consentToken, operatorKey, signedLookup, OPERATOR_PRIVATE_KEY, OPERATOR_PUBLIC_KEY } from './helpers.js';

const STEAM = '76561198000000000';

test('ed25519 signatures match the canonical signing string', () => {
  const message = operatorSigningString({
    method: 'post',
    path: '/v1/cloud/lookup',
    query: 'b=2&a=1',
    ts: '1700000000',
    nonce: 'nonce-value',
    body: '{"steamId64":"76561198000000000"}'
  });
  assert.equal(canonicalQuery('b=2&a=1'), 'a=1&b=2');
  assert.match(message, /^POST\n\/v1\/cloud\/lookup\na=1&b=2\n1700000000\nnonce-value\n[a-f0-9]{64}$/);
  const signature = signEd25519(OPERATOR_PRIVATE_KEY, message);
  assert.equal(verifyEd25519(OPERATOR_PUBLIC_KEY, message, signature), true);
  assert.equal(verifyEd25519(OPERATOR_PUBLIC_KEY, `${message}x`, signature), false);
  const other = crypto.generateKeyPairSync('ed25519');
  const otherPkcs8 = other.privateKey.export({ format: 'der', type: 'pkcs8' });
  const forged = signEd25519(otherPkcs8.subarray(-32), message);
  assert.equal(verifyEd25519(OPERATOR_PUBLIC_KEY, message, forged), false);
});

test('cloud lookup rejects a bad signature, skew, replay, revocation, and a missing scope', async () => {
  const missing = await appWith({ operatorKey: () => null });
  const noHeader = await missing.app.inject({ method: 'POST', url: '/v1/cloud/lookup', payload: { steamId64: STEAM } });
  assert.equal(noHeader.statusCode, 401);
  assert.deepEqual(noHeader.json(), { error: 'unauthorized' });
  assert.equal(missing.db.calls.some(call => call[0] === 'consumeNonce'), false);

  const wrong = await appWith();
  const other = crypto.generateKeyPairSync('ed25519');
  const otherSeed = other.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const badSecret = await wrong.app.inject(signedLookup({ payload: { steamId64: STEAM }, privateKey: otherSeed }));
  assert.equal(badSecret.statusCode, 401);
  assert.equal(wrong.db.calls.some(call => call[0] === 'consumeNonce'), false);
  assert.equal(wrong.db.calls.some(call => call[0] === 'consumeQuota'), false);
  assert.equal(wrong.db.calls.some(call => call[0] === 'cloudLookup'), false);

  let clock = 1_700_000_000_000;
  const skewed = await appWith({}, {}, { now: () => clock });
  const late = await skewed.app.inject(signedLookup({
    payload: { steamId64: STEAM },
    ts: Math.floor((clock - 61_000) / 1000)
  }));
  assert.equal(late.statusCode, 401);
  assert.equal(skewed.db.calls.some(call => call[0] === 'operatorKey'), false);
  await skewed.app.close();

  const replayApp = await appWith();
  const nonce = 'replay-nonce-1';
  const first = await replayApp.app.inject(signedLookup({ payload: { steamId64: STEAM }, nonce }));
  const second = await replayApp.app.inject(signedLookup({ payload: { steamId64: STEAM }, nonce }));
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 401);
  assert.equal(replayApp.db.calls.filter(call => call[0] === 'cloudLookup').length, 1);
  await replayApp.app.close();

  const revoked = await appWith({ operatorKey: () => operatorKey({ status: 'revoked' }) });
  const revokedRes = await revoked.app.inject(signedLookup({ payload: { steamId64: STEAM } }));
  assert.equal(revokedRes.statusCode, 401);
  assert.equal(revoked.db.calls.some(call => call[0] === 'consumeNonce'), false);

  const suspended = await appWith({ operatorKey: () => operatorKey({ operator_status: 'suspended' }) });
  const suspendedRes = await suspended.app.inject(signedLookup({ payload: { steamId64: STEAM } }));
  assert.equal(suspendedRes.statusCode, 401);
  assert.deepEqual(revokedRes.json(), suspendedRes.json());

  const narrow = await appWith({ operatorKey: () => operatorKey({ scopes: ['id:read'] }) });
  const narrowRes = await narrow.app.inject(signedLookup({ payload: { steamId64: STEAM } }));
  assert.equal(narrowRes.statusCode, 403);
  assert.deepEqual(narrowRes.json(), { error: 'missing_scope' });
  assert.equal(narrow.db.calls.some(call => call[0] === 'consumeNonce'), false);
  assert.equal(narrow.db.calls.some(call => call[0] === 'cloudLookup'), false);

  const coins = await appWith({ operatorKey: () => operatorKey({ scopes: ['coins:read'] }) });
  const coinsRes = await coins.app.inject(signedLookup({ payload: { steamId64: STEAM } }));
  assert.equal(coinsRes.statusCode, 403);
  assert.deepEqual(coinsRes.json(), { error: 'missing_scope' });

  const clientSigned = signOperatorRequest({
    method: 'POST',
    path: '/v1/cloud/lookup',
    body: JSON.stringify({ steamId64: STEAM }),
    keyId: 'abcd1234',
    privateKey: OPERATOR_PRIVATE_KEY
  });
  const viaClient = await wrong.app.inject({
    method: 'POST',
    url: '/v1/cloud/lookup',
    headers: { ...clientSigned.headers, 'content-type': 'application/json' },
    payload: JSON.stringify({ steamId64: STEAM })
  });
  assert.equal(viaClient.statusCode, 200);

  await missing.app.close();
  await wrong.app.close();
  await revoked.app.close();
  await suspended.app.close();
  await narrow.app.close();
  await coins.app.close();
});

test('consent tokens are not operator signatures', async () => {
  const { app, db } = await appWith();
  const asOperator = await app.inject({
    method: 'GET',
    url: '/v1/sharing?productAccountId=omerta-user',
    headers: signedLookup().headers
  });
  assert.equal(asOperator.statusCode, 401);
  const asConsent = await app.inject({
    method: 'POST',
    url: '/v1/cloud/lookup',
    headers: { authorization: `Bearer ${consentToken()}`, 'content-type': 'application/json' },
    payload: JSON.stringify({ steamId64: STEAM })
  });
  assert.equal(asConsent.statusCode, 401);
  assert.equal(db.calls.some(call => call[0] === 'cloudLookup'), false);
  await app.close();
});

test('a sister service with the wrong secret cannot read sharing', async () => {
  const { app } = await appWith();
  const res = await app.inject({
    method: 'GET',
    url: '/v1/sharing?productAccountId=omerta-user',
    headers: { authorization: `Bearer ${consentToken('not-the-omerta-secret')}` }
  });
  assert.equal(res.statusCode, 401);
  await app.close();
});
