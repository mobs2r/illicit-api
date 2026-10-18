import test from 'node:test';
import assert from 'node:assert/strict';
import { CONSENT_SECRET, consentToken, appWith } from './helpers.js';

const ACCOUNT = '76561199041513241';
const OPERATOR = '22222222-2222-2222-2222-222222222222';
const ILLICIT = 'b306bd00-43e4-46a2-a6b2-919b192f6145';

function allowedDb(extra = {}) {
  return {
    consoleAdmin: () => ({ allowed: true, illicit_id: ILLICIT }),
    ...extra
  };
}

async function signIn(app, accountId = ACCOUNT) {
  const ticketRes = await app.inject({
    method: 'POST',
    url: '/v1/admin/session',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: accountId }
  });
  assert.equal(ticketRes.statusCode, 200);
  assert.equal(ticketRes.json().illicitId, undefined);
  const opened = await app.inject({
    method: 'POST',
    url: '/admin/session',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: `ticket=${encodeURIComponent(ticketRes.json().ticket)}`
  });
  assert.equal(opened.statusCode, 302);
  const header = opened.headers['set-cookie'];
  const raw = Array.isArray(header) ? header[0] : header;
  const value = decodeURIComponent(raw.split(';')[0].slice('mushrum_admin='.length));
  return { ticket: ticketRes.json().ticket, cookie: raw.split(';')[0], bearer: `ma_${value}` };
}

test('the console stays shut for other products, non-admins, and a reused ticket', async () => {
  const denied = await appWith();
  const access = await denied.app.inject({
    method: 'GET',
    url: `/v1/admin/access?productAccountId=${ACCOUNT}`,
    headers: { authorization: `Bearer ${consentToken()}` }
  });
  assert.equal(access.statusCode, 200);
  assert.deepEqual(access.json(), { allowed: false });

  const closed = await denied.app.inject({
    method: 'POST',
    url: '/v1/admin/session',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: ACCOUNT }
  });
  assert.equal(closed.statusCode, 403);
  assert.equal(closed.body.includes(ILLICIT), false);
  assert.equal(denied.db.calls.some(call => call[0] === 'issueKey'), false);

  const page = await denied.app.inject({ method: 'GET', url: '/admin' });
  assert.equal(page.statusCode, 401);
  assert.equal(page.body.includes('operator'), false);
  await denied.app.close();

  const sisterApp = await appWith(allowedDb(), {
    consentSecrets: { omerta: CONSENT_SECRET, atlantis: 'atlantis-consent-secret' }
  });
  const sister = await sisterApp.app.inject({
    method: 'POST',
    url: '/v1/admin/session',
    headers: { authorization: `Bearer ${consentToken('atlantis-consent-secret', 'atlantis')}` },
    payload: { productAccountId: ACCOUNT }
  });
  assert.equal(sister.statusCode, 403);
  assert.equal(sisterApp.db.calls.some(call => call[0] === 'consoleAdmin'), false);
  await sisterApp.app.close();

  const { app } = await appWith(allowedDb());
  const session = await signIn(app);
  const replay = await app.inject({
    method: 'POST',
    url: '/admin/session',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: `ticket=${encodeURIComponent(session.ticket)}`
  });
  assert.equal(replay.statusCode, 401);
  await app.close();
});

test('an Omerta admin can issue, rotate, revoke, and quota a key without the secret being stored', async () => {
  const { app, db } = await appWith(allowedDb());
  const session = await signIn(app);
  assert.equal(db.calls.some(call => call[0] === 'openAdminSession' && call[1] === ACCOUNT), true);

  const issued = await app.inject({
    method: 'POST',
    url: '/v1/admin/keys',
    headers: { authorization: `Bearer ${session.bearer}` },
    payload: { operatorId: OPERATOR, rateLimitPerMin: 60, quotaLimit: 1000, quotaPeriod: 'day' }
  });
  assert.equal(issued.statusCode, 200);
  const body = issued.json();
  assert.match(body.token, /^mc_[a-f0-9]{16}\.[A-Za-z0-9_-]+$/);
  assert.equal(body.advisory.includes('not an automatic ban'), true);
  const issueCall = db.calls.find(call => call[0] === 'issueKey')[1];
  assert.equal(issueCall.accountId, ACCOUNT);
  assert.equal(Buffer.isBuffer(issueCall.keyHash), true);
  assert.equal(issued.body.includes(issueCall.keyHash.toString('hex')), false);
  assert.equal(body.keyHash, undefined);
  assert.equal(body.secret, undefined);

  const html = await app.inject({
    method: 'POST',
    url: '/admin/keys',
    headers: { cookie: session.cookie, 'content-type': 'application/x-www-form-urlencoded' },
    payload: `csrf=${csrfOf(session)}&operatorId=${OPERATOR}&rateLimitPerMin=30&quotaLimit=10&quotaPeriod=month`
  });
  assert.equal(html.statusCode, 200);
  assert.match(html.body, /Copy this token now/);
  assert.match(html.body, /mc_[a-f0-9]{16}\./);
  assert.equal(html.body.includes('key_hash'), false);

  const missing = await app.inject({
    method: 'POST',
    url: '/admin/operators',
    headers: { cookie: session.cookie, 'content-type': 'application/x-www-form-urlencoded' },
    payload: `operatorId=${OPERATOR}&slug=example-host`
  });
  assert.equal(missing.statusCode, 403);

  const revoked = await app.inject({
    method: 'POST',
    url: '/v1/admin/keys/revoke',
    headers: { authorization: `Bearer ${session.bearer}` },
    payload: { keyId: issueCall.keyId }
  });
  assert.equal(revoked.statusCode, 200);
  const rotated = await app.inject({
    method: 'POST',
    url: '/v1/admin/keys/rotate',
    headers: { authorization: `Bearer ${session.bearer}` },
    payload: { keyId: issueCall.keyId }
  });
  assert.equal(rotated.statusCode, 200);
  assert.notEqual(rotated.json().token, body.token);
  const quota = await app.inject({
    method: 'POST',
    url: '/v1/admin/keys/quota',
    headers: { authorization: `Bearer ${session.bearer}` },
    payload: { keyId: issueCall.keyId, rateLimitPerMin: 15, quotaLimit: 4, quotaPeriod: 'day' }
  });
  assert.equal(quota.statusCode, 200);
  for (const name of ['revokeKey', 'rotateKey', 'setQuota']) {
    assert.equal(db.calls.find(call => call[0] === name)[1].accountId, ACCOUNT);
  }
  await app.close();
});

test('the console shows appeals and disputes without ban evidence, and upholds an opt-out', async () => {
  const { app, db } = await appWith(allowedDb({
    listOperators: () => [{
      operator_id: OPERATOR,
      slug: 'example-host',
      status: 'active',
      key_id: 'abcd1234',
      key_hash: Buffer.from('secret-hash'),
      scopes: ['cloud.lookup'],
      rate_limit_per_min: 60,
      quota_limit: 1000,
      quota_period: 'day'
    }],
    lookupAudit: () => [{
      at: '2026-10-18T00:00:00.000Z',
      action: 'cloud_lookup',
      target_id: null,
      detail: { key_id: 'abcd1234', outcome: 'no_data', subject: 'a'.repeat(64), steamId64: '76561198000000000', ip: '203.0.113.4' }
    }],
    listAppeals: () => [{
      illicit_id: ILLICIT,
      appeal_at: '2026-10-18T00:00:00.000Z',
      appeal_note: '<script>alert(1)</script>',
      review_status: 'pending',
      band: 'watch',
      score_bucket: '20-39',
      score: 22,
      components: { evidence: 'raw' },
      name: 'Ada',
      ip: '203.0.113.5',
      products: ['omerta']
    }],
    listDisputes: () => [{
      dispute_id: '55555555-5555-5555-5555-555555555555',
      illicit_id: ILLICIT,
      note: 'I opted out',
      status: 'open',
      created_at: '2026-10-18T00:00:00.000Z',
      steam_id: '76561198000000000'
    }]
  }));
  const session = await signIn(app);
  const overview = await app.inject({
    method: 'GET',
    url: '/v1/admin/overview',
    headers: { authorization: `Bearer ${session.bearer}` }
  });
  assert.equal(overview.statusCode, 200);
  const json = overview.json();
  assert.equal(json.advisory.includes('not an automatic ban'), true);
  assert.equal(json.operators[0].keyHash, undefined);
  assert.equal(json.audit[0].subject, 'a'.repeat(64));
  assert.equal(json.audit[0].steamId64, undefined);
  assert.equal(json.appeals[0].score, undefined);
  assert.equal(json.appeals[0].components, undefined);
  assert.equal(json.appeals[0].name, undefined);
  assert.equal(json.appeals[0].products, undefined);
  assert.equal(json.disputes[0].steam_id, undefined);
  assert.equal(overview.body.includes('203.0.113'), false);
  assert.equal(overview.body.includes('secret-hash'), false);

  const html = await app.inject({ method: 'GET', url: '/admin', headers: { cookie: session.cookie } });
  assert.equal(html.statusCode, 200);
  assert.equal(html.body.includes('<script>alert(1)</script>'), false);
  assert.match(html.body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html.body, /example-host/);
  assert.match(html.body, /Uphold opt-out/);

  const resolved = await app.inject({
    method: 'POST',
    url: '/v1/admin/disputes',
    headers: { authorization: `Bearer ${session.bearer}` },
    payload: { disputeId: '55555555-5555-5555-5555-555555555555', decision: 'upheld', note: 'opt out now' }
  });
  assert.equal(resolved.statusCode, 200);
  assert.equal(db.calls.find(call => call[0] === 'resolveDispute')[1].decision, 'upheld');
  const appeal = await app.inject({
    method: 'POST',
    url: '/v1/admin/appeals',
    headers: { authorization: `Bearer ${session.bearer}` },
    payload: { illicitId: ILLICIT, decision: 'accepted', note: 'cleared for review' }
  });
  assert.equal(appeal.statusCode, 200);
  assert.equal(db.calls.find(call => call[0] === 'resolveAppeal')[1].accountId, ACCOUNT);
  await app.close();
});

test('a player can open an opt-out dispute without creating an account', async () => {
  const { app, db } = await appWith();
  const res = await app.inject({
    method: 'POST',
    url: '/v1/sharing/dispute',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: ACCOUNT, note: 'Please stop sharing me' }
  });
  assert.equal(res.statusCode, 200);
  assert.equal(db.calls.find(call => call[0] === 'openDispute')[1].product, 'omerta');
  assert.equal(db.calls.some(call => call[0] === 'consoleAdmin'), false);
  await app.close();
});

function csrfOf(session) {
  const payload = session.bearer.slice(3).split('.')[0];
  return JSON.parse(Buffer.from(payload, 'base64url').toString()).csrf;
}
