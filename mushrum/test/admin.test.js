import test from 'node:test';
import assert from 'node:assert/strict';
import { signAdminToken } from '../src/crypto.js';
import { CONSENT_SECRET, OPERATOR_PUBLIC_KEY, TICKET_SECRET, consentToken, appWith } from './helpers.js';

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

  const publicKey = OPERATOR_PUBLIC_KEY.toString('base64url');
  const rejected = await app.inject({
    method: 'POST',
    url: '/v1/admin/keys',
    headers: { authorization: `Bearer ${session.bearer}` },
    payload: { operatorId: OPERATOR, publicKey, scopes: ['coins:read'], rateLimitPerMin: 60, quotaLimit: 1000, quotaPeriod: 'day' }
  });
  assert.equal(rejected.statusCode, 400);
  assert.equal(db.calls.some(call => call[0] === 'issueKey'), false);

  const issued = await app.inject({
    method: 'POST',
    url: '/v1/admin/keys',
    headers: { authorization: `Bearer ${session.bearer}` },
    payload: { operatorId: OPERATOR, publicKey, scopes: ['id:read', 'trust:read'], rateLimitPerMin: 60, quotaLimit: 1000, quotaPeriod: 'day' }
  });
  assert.equal(issued.statusCode, 200);
  const body = issued.json();
  assert.equal(body.token, undefined);
  assert.equal(body.secret, undefined);
  assert.equal(body.privateKey, undefined);
  assert.deepEqual(body.scopes, ['id:read', 'trust:read']);
  assert.equal(body.advisory.includes('not an automatic ban'), true);
  const issueCall = db.calls.find(call => call[0] === 'issueKey')[1];
  assert.equal(issueCall.accountId, ACCOUNT);
  assert.equal(issueCall.publicKey.equals(OPERATOR_PUBLIC_KEY), true);
  assert.equal(body.keyHash, undefined);

  const html = await app.inject({
    method: 'POST',
    url: '/admin/keys',
    headers: { cookie: session.cookie, 'content-type': 'application/x-www-form-urlencoded' },
    payload: `csrf=${csrfOf(session)}&operatorId=${OPERATOR}&publicKey=${encodeURIComponent(publicKey)}&scopes=id:read&scopes=trust:read&rateLimitPerMin=30&quotaLimit=10&quotaPeriod=month`
  });
  assert.equal(html.statusCode, 302);
  assert.match(html.headers.location, /notice=registered/);
  assert.equal(html.body.includes('Copy this token now'), false);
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
    payload: { keyId: issueCall.keyId, publicKey }
  });
  assert.equal(rotated.statusCode, 200);
  assert.notEqual(rotated.json().newKeyId, issueCall.keyId);
  assert.equal(rotated.json().token, undefined);
  assert.equal(db.calls.find(call => call[0] === 'rotateKey')[1].publicKey.equals(OPERATOR_PUBLIC_KEY), true);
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
      key_status: 'active',
      scopes: ['id:read', 'trust:read'],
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
  assert.equal(json.operators[0].keyStatus, 'active');
  assert.deepEqual(json.operators[0].scopes, ['id:read', 'trust:read']);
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

test('console tickets are single-use, account-bound, short-lived, and signed with their own secret', async () => {
  assert.notEqual(TICKET_SECRET, CONSENT_SECRET);
  const { app, db } = await appWith(allowedDb());
  const minted = await app.inject({
    method: 'POST',
    url: '/v1/admin/session',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: ACCOUNT }
  });
  assert.equal(minted.statusCode, 200);
  const issued = db.calls.find(call => call[0] === 'issueConsoleTicket')[1];
  assert.match(issued.jti, /^[a-f0-9]{32}$/);
  assert.equal(issued.accountId, ACCOUNT);
  assert.ok(issued.expiresAt <= Date.now() + 60_000);
  assert.equal(minted.json().ticket.split('.').length, 2);

  const consentSigned = signAdminToken({
    kind: 'ticket',
    exp: Date.now() + 30_000,
    accountId: ACCOUNT,
    jti: issued.jti
  }, CONSENT_SECRET);
  const wrongSecret = await app.inject({
    method: 'POST',
    url: '/admin/session',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: `ticket=${encodeURIComponent(consentSigned)}`
  });
  assert.equal(wrongSecret.statusCode, 401);

  const rebound = signAdminToken({
    kind: 'ticket',
    exp: Date.now() + 30_000,
    accountId: '76561198000000099',
    jti: issued.jti
  }, TICKET_SECRET);
  const otherAccount = await app.inject({
    method: 'POST',
    url: '/admin/session',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: `ticket=${encodeURIComponent(rebound)}`
  });
  assert.equal(otherAccount.statusCode, 401);
  assert.equal(db.calls.filter(call => call[0] === 'consumeConsoleTicket' && call[1].accountId === ACCOUNT).length, 0);

  const opened = await app.inject({
    method: 'POST',
    url: '/admin/session',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: `ticket=${encodeURIComponent(minted.json().ticket)}`
  });
  assert.equal(opened.statusCode, 302);
  const replay = await app.inject({
    method: 'POST',
    url: '/admin/session',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: `ticket=${encodeURIComponent(minted.json().ticket)}`
  });
  assert.equal(replay.statusCode, 401);
  await app.close();

  let clock = 1_700_000_000_000;
  const timed = await appWith(allowedDb(), {}, { now: () => clock });
  const fresh = await timed.app.inject({
    method: 'POST',
    url: '/v1/admin/session',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: ACCOUNT }
  });
  assert.equal(fresh.statusCode, 200);
  clock += 61_000;
  const expired = await timed.app.inject({
    method: 'POST',
    url: '/admin/session',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: `ticket=${encodeURIComponent(fresh.json().ticket)}`
  });
  assert.equal(expired.statusCode, 401);
  const longLived = signAdminToken({
    kind: 'ticket',
    exp: clock + 120_000,
    accountId: ACCOUNT,
    jti: 'ab'.repeat(16)
  }, TICKET_SECRET);
  const tooLong = await timed.app.inject({
    method: 'POST',
    url: '/admin/session',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: `ticket=${encodeURIComponent(longLived)}`
  });
  assert.equal(tooLong.statusCode, 401);
  assert.equal(timed.db.calls.some(call => call[0] === 'consumeConsoleTicket'), false);
  await timed.app.close();

  const unconfigured = await appWith(allowedDb(), { consoleTicketSecret: '' });
  const blocked = await unconfigured.app.inject({ method: 'GET', url: '/admin' });
  assert.equal(blocked.statusCode, 503);
  assert.equal(blocked.json().error, 'admin_unconfigured');
  await unconfigured.app.close();
});

test('a missing or throwing role check is logged and denies, and a normal denial is quiet', async () => {
  const seen = [];
  const missing = await appWith({
    consoleAdmin: () => ({ allowed: false, illicit_id: null, fallback: 'roles_missing' })
  }, {}, { onAdminFallback: (row) => seen.push(row) });
  const closed = await missing.app.inject({
    method: 'POST',
    url: '/v1/admin/session',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: ACCOUNT }
  });
  assert.equal(closed.statusCode, 403);
  assert.deepEqual(seen, [{ fallback: 'roles_missing', allowed: false }]);
  await missing.app.close();

  const deniedSeen = [];
  const denied = await appWith({
    consoleAdmin: () => ({ allowed: false, illicit_id: null, fallback: null })
  }, {}, { onAdminFallback: (row) => deniedSeen.push(row) });
  const quiet = await denied.app.inject({
    method: 'POST',
    url: '/v1/admin/session',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: ACCOUNT }
  });
  assert.equal(quiet.statusCode, 403);
  assert.deepEqual(deniedSeen, []);
  await denied.app.close();

  const fallbackDenied = [];
  const errored = await appWith({
    consoleAdmin: () => ({ allowed: false, illicit_id: null, fallback: 'roles_error' })
  }, {}, { onAdminFallback: (row) => fallbackDenied.push(row) });
  const stillClosed = await errored.app.inject({
    method: 'POST',
    url: '/v1/admin/session',
    headers: { authorization: `Bearer ${consentToken()}` },
    payload: { productAccountId: ACCOUNT }
  });
  assert.equal(stillClosed.statusCode, 403);
  assert.deepEqual(fallbackDenied, [{ fallback: 'roles_error', allowed: false }]);
  await errored.app.close();
});

test('unauthenticated admin calls share an IP bucket and ignore productAccountId', async () => {
  const { app } = await appWith(allowedDb());
  for (let i = 0; i < 60; i += 1) {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/admin/access?productAccountId=${ACCOUNT}`,
      remoteAddress: '203.0.113.9'
    });
    assert.equal(res.statusCode, 401);
  }
  const sameHint = await app.inject({
    method: 'GET',
    url: '/v1/admin/access?productAccountId=76561198000000099',
    remoteAddress: '203.0.113.9'
  });
  assert.equal(sameHint.statusCode, 429);
  const otherIp = await app.inject({
    method: 'GET',
    url: `/v1/admin/access?productAccountId=${ACCOUNT}`,
    remoteAddress: '203.0.113.10',
    headers: { authorization: `Bearer ${consentToken()}` }
  });
  assert.equal(otherIp.statusCode, 200);
  assert.deepEqual(otherIp.json(), { allowed: true });
  await app.close();
});

test('anonymous admin traffic is rate limited without locking a signed-in admin', async () => {
  const { app } = await appWith(allowedDb());
  const session = await signIn(app);
  let limitedAt = -1;
  for (let i = 0; i < 70; i += 1) {
    const res = await app.inject({ method: 'GET', url: '/admin' });
    if (res.statusCode === 429) {
      limitedAt = i;
      break;
    }
    assert.equal(res.statusCode, 401);
  }
  assert.equal(limitedAt, 59);
  const api = await app.inject({ method: 'GET', url: '/v1/admin/overview' });
  assert.equal(api.statusCode, 429);
  const page = await app.inject({ method: 'GET', url: '/admin', headers: { cookie: session.cookie } });
  assert.equal(page.statusCode, 200);
  await app.close();
});
