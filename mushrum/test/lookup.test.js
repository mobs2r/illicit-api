import test from 'node:test';
import assert from 'node:assert/strict';
import { appWith, operatorKey, signedLookup, AUDIT_PEPPER } from './helpers.js';
import { subjectHash } from '../src/crypto.js';
import { runTrustRollup } from '../src/jobs.js';

const STEAM = '76561198000000000';

function authed(payload) {
  return signedLookup({ payload });
}

test('unknown and opted-out lookups return the same no-data body', async () => {
  const { app, db } = await appWith({
    cloudLookup(args) {
      if (args.steamId64.endsWith('1')) {
        return { outcome: 'no_data', illicit_id: 'secret-id', opt_out: true, score: 11, name: 'Hidden' };
      }
      return { outcome: 'no_data', score: 90, ip: '203.0.113.10', products: ['omerta'], evidence: 'vac' };
    }
  });
  await app.inject(authed({ steamId64: STEAM }));
  const unknownStarted = performance.now();
  const unknown = await app.inject(authed({ steamId64: `${STEAM.slice(0, -1)}2` }));
  const unknownMs = performance.now() - unknownStarted;
  const hiddenStarted = performance.now();
  const hidden = await app.inject(authed({ steamId64: `${STEAM.slice(0, -1)}1` }));
  const hiddenMs = performance.now() - hiddenStarted;
  assert.equal(unknown.statusCode, hidden.statusCode);
  assert.equal(unknown.statusCode, 200);
  assert.equal(unknown.body, hidden.body);
  assert.ok(Math.abs(unknownMs - hiddenMs) < 250, `timing gap ${unknownMs} vs ${hiddenMs}`);
  assert.deepEqual(unknown.json(), {
    advisory: 'Trust shown here is advisory. Use it for human review. It is not an automatic ban.',
    result: 'no_data'
  });
  assert.equal(JSON.stringify(unknown.json()).includes('opt_out'), false);
  assert.equal(db.calls.filter(call => call[0] === 'cloudLookup').length, 3);
  const writers = db.calls.map(call => call[0]).filter(name => !['operatorKey', 'consumeNonce', 'consumeQuota', 'cloudLookup'].includes(name));
  assert.deepEqual(writers, []);
  await app.close();
});

test('a shared player returns only the advisory projection', async () => {
  const { app, db } = await appWith({
    cloudLookup: () => ({
      outcome: 'data',
      band: 'watch',
      score_bucket: '20-39',
      review_status: 'pending',
      has_active_global_ban: true,
      last_updated: '2026-10-01T00:00:00.000Z',
      score: 37.25,
      illicit_id: '11111111-1111-1111-1111-111111111111',
      name: 'Not A Name',
      ip: '198.51.100.20',
      products: ['omerta', 'cs2'],
      evidence: 'sourcebans reason text',
      components: { external: 10 }
    })
  });
  const res = await app.inject(authed({ steamId64: STEAM }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    advisory: 'Trust shown here is advisory. Use it for human review. It is not an automatic ban.',
    result: 'data',
    trust: {
      band: 'watch',
      scoreBucket: '20-39',
      reviewStatus: 'pending',
      hasActiveGlobalBan: true
    }
  });
  assert.equal(res.body.includes('2026-10-01'), false);
  const raw = res.body.toLowerCase();
  for (const leak of ['37.25', 'not a name', '198.51.100', 'sourcebans', 'illicit', 'omerta', 'components']) {
    assert.equal(raw.includes(leak), false, leak);
  }
  const lookup = db.calls.find(call => call[0] === 'cloudLookup')[1];
  assert.equal(lookup.defaultShare, false);
  assert.equal(lookup.subjectHash, subjectHash(STEAM, AUDIT_PEPPER));
  assert.equal(Object.hasOwn(lookup, 'resolve_account'), false);
  await app.close();
});

test('the default share flag is the only switch and fails closed', async () => {
  const off = await appWith();
  await off.app.inject(authed({ steamId64: STEAM }));
  assert.equal(off.db.calls.find(call => call[0] === 'cloudLookup')[1].defaultShare, false);

  const on = await appWith({}, { defaultShare: true });
  await on.app.inject(authed({ steamId64: STEAM }));
  assert.equal(on.db.calls.find(call => call[0] === 'cloudLookup')[1].defaultShare, true);
  await off.app.close();
  await on.app.close();
});

test('invalid steam ids, rate limits, and quotas stop before lookup', async () => {
  const { app, db } = await appWith();
  const bad = await app.inject(authed({ steamId64: 'not-a-steam-id' }));
  assert.equal(bad.statusCode, 400);
  assert.equal(db.calls.some(call => call[0] === 'cloudLookup' || call[0] === 'consumeQuota'), false);

  const limited = await appWith({
    operatorKey: () => operatorKey({ rate_limit_per_min: 1 })
  });
  const first = await limited.app.inject(authed({ steamId64: STEAM }));
  const second = await limited.app.inject(authed({ steamId64: STEAM }));
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 429);
  assert.equal(second.json().error, 'rate_limited');
  assert.equal(limited.db.calls.filter(call => call[0] === 'cloudLookup').length, 1);

  const capped = await appWith({
    consumeQuota: () => ({ allowed: false, used: 100, quota_limit: 100 })
  });
  const quota = await capped.app.inject(authed({ steamId64: STEAM }));
  assert.equal(quota.statusCode, 429);
  assert.equal(quota.json().error, 'quota_exceeded');
  assert.equal(capped.db.calls.some(call => call[0] === 'cloudLookup'), false);

  const unconfigured = await appWith({}, { auditPepper: '' });
  const blocked = await unconfigured.app.inject(authed({ steamId64: STEAM }));
  assert.equal(blocked.statusCode, 503);
  assert.equal(unconfigured.db.calls.some(call => call[0] === 'cloudLookup'), false);

  await app.close();
  await limited.app.close();
  await capped.app.close();
  await unconfigured.app.close();
});

test('nightly rollup refreshes trust counts and does not ingest events', async () => {
  const { db } = await appWith();
  const days = await runTrustRollup(db, new Date('2026-10-17T03:00:00.000Z'));
  assert.deepEqual(days, ['2026-10-16', '2026-10-17']);
  assert.deepEqual(db.calls.map(call => call[0]), ['rollupDay', 'rollupDay', 'purgeExpired']);
});

test('a failed purge does not fail the rollup', async () => {
  const { db } = await appWith({
    purgeExpired() {
      throw new Error('purge down');
    }
  });
  const logged = [];
  const days = await runTrustRollup(db, new Date('2026-10-17T03:00:00.000Z'), {
    error(payload, message) {
      logged.push([message, payload.err]);
    }
  });
  assert.deepEqual(days, ['2026-10-16', '2026-10-17']);
  assert.deepEqual(db.calls.map(call => call[0]), ['rollupDay', 'rollupDay', 'purgeExpired']);
  assert.deepEqual(logged, [['nonce purge failed', 'purge down']]);
});

test('lookup rejects a body that is not json before checking the signature', async () => {
  const { app, db } = await appWith();
  const res = await app.inject({
    method: 'POST',
    url: '/v1/cloud/lookup',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-mushrum-key-id': 'abcd1234' },
    payload: 'steamId64=76561198000000000'
  });
  assert.equal(res.statusCode, 415);
  assert.equal(res.json().error, 'unsupported_media_type');
  assert.equal(db.calls.some(call => call[0] === 'operatorKey'), false);
  const encoded = await app.inject({
    method: 'POST',
    url: '/v1/cloud/%6Cookup',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-mushrum-key-id': 'abcd1234' },
    payload: 'steamId64=76561198000000000'
  });
  assert.equal(encoded.statusCode, 415);
  assert.equal(encoded.json().error, 'unsupported_media_type');
  assert.equal(db.calls.some(call => call[0] === 'operatorKey'), false);
  await app.close();
});

test('generic event ingest is not part of this service', async () => {
  const { app } = await appWith();
  const res = await app.inject({ method: 'POST', url: '/v1/events', payload: { events: [] } });
  assert.equal(res.statusCode, 404);
  await app.close();
});
