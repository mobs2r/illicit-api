import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { hash as argonHash } from '@node-rs/argon2';
import { appWith, consentToken } from './helpers.js';
import { ADVISORY } from '../src/responses.js';

test('sharing get, put, operator view, and appeal stay on the product account', async () => {
  let stored = false;
  const { app, db } = await appWith({
    sharingState: ({ defaultShare }) => ({
      linked: true,
      explicit: stored,
      effective_share: stored,
      default_share: defaultShare,
      source_product: stored ? 'omerta' : null,
      updated_at: stored ? '2026-10-17T12:00:00.000Z' : null,
      outcome: stored ? 'data' : 'no_data',
      band: stored ? 'normal' : null,
      score_bucket: stored ? '60-79' : null,
      review_status: stored ? 'none' : null,
      has_active_global_ban: stored ? false : null,
      last_updated: stored ? '2026-10-01T00:00:00.000Z' : null,
      score: 70,
      name: 'Player Name'
    }),
    setSharing(args) {
      assert.equal(args.product, 'omerta');
      assert.equal(args.productAccountId, 'local:account-1');
      assert.equal(args.mushrumCloud, true);
      stored = true;
    },
    appeal(args) {
      assert.equal(args.note, 'Please review this flag.');
      assert.equal(args.productAccountId.includes(' '), false);
    }
  });

  const before = await app.inject({
    method: 'GET',
    url: '/v1/sharing?productAccountId=local:account-1',
    headers: { authorization: `Bearer ${consentToken()}` }
  });
  assert.equal(before.statusCode, 200);
  assert.equal(before.json().sharing.mushrumCloud, false);
  assert.equal(before.json().sharing.explicit, false);
  assert.deepEqual(before.json().operatorView, { advisory: ADVISORY, result: 'no_data' });
  assert.equal(before.body.includes('Player Name'), false);
  assert.equal(before.body.includes('70'), false);

  const view = await app.inject({
    method: 'GET',
    url: '/v1/sharing/operator-view?productAccountId=local:account-1',
    headers: { authorization: `Bearer ${consentToken()}` }
  });
  assert.deepEqual(view.json(), before.json().operatorView);

  const put = await app.inject({
    method: 'PUT',
    url: '/v1/sharing',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: 'local:account-1', mushrumCloud: true }
  });
  assert.equal(put.statusCode, 200);
  assert.equal(put.json().sharing.mushrumCloud, true);
  assert.deepEqual(put.json().operatorView.trust, {
    band: 'normal',
    scoreBucket: '60-79',
    reviewStatus: 'none',
    hasActiveGlobalBan: false
  });
  assert.equal(put.body.includes('2026-10-01'), false);

  const off = await app.inject({
    method: 'PUT',
    url: '/v1/sharing',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: 'local:account-1', mushrumCloud: 'false' }
  });
  assert.equal(off.statusCode, 400);

  const appeal = await app.inject({
    method: 'POST',
    url: '/v1/sharing/appeal',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: 'local:account-1', note: 'Please review this flag.' }
  });
  assert.equal(appeal.statusCode, 200);
  assert.equal(appeal.json().ok, true);
  assert.equal(db.calls.some(call => call[0] === 'appeal'), true);
  await app.close();
});

test('consent limits are per account, and opt-out has its own bucket', async () => {
  const { app } = await appWith();
  const headers = { authorization: `Bearer ${consentToken()}` };
  for (let i = 0; i < 30; i += 1) {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/sharing?productAccountId=local:account-1',
      headers
    });
    assert.equal(res.statusCode, 200);
  }
  const blocked = await app.inject({
    method: 'GET',
    url: '/v1/sharing?productAccountId=local:account-1',
    headers
  });
  assert.equal(blocked.statusCode, 429);
  const other = await app.inject({
    method: 'GET',
    url: '/v1/sharing?productAccountId=local:account-2',
    headers
  });
  assert.equal(other.statusCode, 200);
  const optOut = await app.inject({
    method: 'PUT',
    url: '/v1/sharing',
    headers,
    payload: { productAccountId: 'local:account-1', mushrumCloud: false }
  });
  assert.equal(optOut.statusCode, 200);
  await app.close();
});

test('opt-out and an unlinked account do not create a core account', async () => {
  const { app, db } = await appWith({
    setSharing() {
      throw Object.assign(new Error('not_linked'), { code: 'not_linked', statusCode: 409 });
    },
    sharingState: () => ({ linked: false, explicit: false, effective_share: false, default_share: false, outcome: 'no_data' })
  });
  const put = await app.inject({
    method: 'PUT',
    url: '/v1/sharing',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: 'local:missing', mushrumCloud: false }
  });
  assert.equal(put.statusCode, 409);
  assert.deepEqual(put.json(), { error: 'not_linked' });
  const view = await app.inject({
    method: 'GET',
    url: '/v1/sharing/operator-view?productAccountId=local:missing',
    headers: { authorization: `Bearer ${consentToken()}` }
  });
  assert.deepEqual(view.json(), { advisory: ADVISORY, result: 'no_data' });
  assert.equal(JSON.stringify(db.calls).includes('resolve_account'), false);
  await app.close();
});

test('dash password accepts an argon2id hash', async () => {
  const hash = await argonHash('argon-dash-secret');
  const { app } = await appWith({}, { dashAdminHash: hash });
  const ok = await app.inject({
    method: 'POST',
    url: '/dash/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'password=argon-dash-secret'
  });
  assert.equal(ok.statusCode, 302);
  const bad = await app.inject({
    method: 'POST',
    url: '/dash/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'password=argon-dash-secret-nope'
  });
  assert.equal(bad.statusCode, 401);
  await app.close();
});

test('dash password accepts bcrypt and shows counts without names', async () => {
  const hash = bcrypt.hashSync('correct horse battery', 4);
  const { app } = await appWith({
    trustCounts: () => ([
      { product: 'omerta', day: '2026-10-16', flagged_accounts: 2, pending_review: 1, cleared: 0, confirmed: 1 }
    ])
  }, { dashAdminHash: hash });
  const denied = await app.inject({
    method: 'POST',
    url: '/dash/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'password=nope-nope-nope'
  });
  assert.equal(denied.statusCode, 401);
  assert.equal(denied.body.includes('did not match'), true);

  const ok = await app.inject({
    method: 'POST',
    url: '/dash/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'password=correct%20horse%20battery'
  });
  assert.equal(ok.statusCode, 302);
  const cookie = ok.headers['set-cookie'];
  const page = await app.inject({ method: 'GET', url: '/dash', headers: { cookie } });
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /omerta/);
  assert.match(page.body, /Flagged/);
  assert.doesNotMatch(page.body, /steam|illicit_id|@|203\.0\.113/i);
  await app.close();
});
