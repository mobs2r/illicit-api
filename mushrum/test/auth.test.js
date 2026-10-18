import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256, verifyKeySecret } from '../src/crypto.js';
import { appWith, operatorKey, operatorToken, consentToken, OPERATOR_SECRET } from './helpers.js';

test('key secret compare is equal-length and rejects mismatches', () => {
  const hash = sha256(OPERATOR_SECRET);
  assert.equal(verifyKeySecret(OPERATOR_SECRET, hash), true);
  assert.equal(verifyKeySecret('super-secret-valuX', hash), false);
  assert.equal(verifyKeySecret(OPERATOR_SECRET, Buffer.from('short')), false);
  assert.equal(verifyKeySecret(OPERATOR_SECRET, null), false);
});

test('cloud lookup rejects missing, wrong, revoked, and unscope keys', async () => {
  const missing = await appWith({ operatorKey: () => null });
  const noHeader = await missing.app.inject({ method: 'POST', url: '/v1/cloud/lookup', payload: { steamId64: '76561198000000000' } });
  assert.equal(noHeader.statusCode, 401);
  assert.deepEqual(noHeader.json(), { error: 'unauthorized' });

  const wrong = await appWith();
  const badSecret = await wrong.app.inject({
    method: 'POST',
    url: '/v1/cloud/lookup',
    headers: { authorization: `Bearer ${operatorToken('wrong-secret-value')}` },
    payload: { steamId64: '76561198000000000' }
  });
  assert.equal(badSecret.statusCode, 401);
  assert.equal(wrong.db.calls.some(call => call[0] === 'consumeQuota'), false);
  assert.equal(wrong.db.calls.some(call => call[0] === 'cloudLookup'), false);

  const revoked = await appWith({ operatorKey: () => operatorKey({ revoked: true }) });
  const revokedRes = await revoked.app.inject({
    method: 'POST',
    url: '/v1/cloud/lookup',
    headers: { authorization: `Bearer ${operatorToken()}` },
    payload: { steamId64: '76561198000000000' }
  });
  assert.equal(revokedRes.statusCode, 401);

  const suspended = await appWith({ operatorKey: () => operatorKey({ operator_status: 'suspended' }) });
  const suspendedRes = await suspended.app.inject({
    method: 'POST',
    url: '/v1/cloud/lookup',
    headers: { authorization: `Bearer ${operatorToken()}` },
    payload: { steamId64: '76561198000000000' }
  });
  assert.equal(suspendedRes.statusCode, 401);
  assert.deepEqual(revokedRes.json(), suspendedRes.json());

  const narrow = await appWith({ operatorKey: () => operatorKey({ scopes: ['reports.read'] }) });
  const narrowRes = await narrow.app.inject({
    method: 'POST',
    url: '/v1/cloud/lookup',
    headers: { authorization: `Bearer ${operatorToken()}` },
    payload: { steamId64: '76561198000000000' }
  });
  assert.equal(narrowRes.statusCode, 403);
  assert.equal(narrow.db.calls.some(call => call[0] === 'cloudLookup'), false);

  await missing.app.close();
  await wrong.app.close();
  await revoked.app.close();
  await suspended.app.close();
  await narrow.app.close();
});

test('consent tokens and operator tokens are not interchangeable', async () => {
  const { app, db } = await appWith();
  const asOperator = await app.inject({
    method: 'GET',
    url: '/v1/sharing?productAccountId=omerta-user',
    headers: { authorization: `Bearer ${operatorToken()}` }
  });
  assert.equal(asOperator.statusCode, 401);
  const asConsent = await app.inject({
    method: 'POST',
    url: '/v1/cloud/lookup',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { steamId64: '76561198000000000' }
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
