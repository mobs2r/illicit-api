'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const oauth = require('./companion-oauth');
const live = require('./companion-live');

const env = {
  CHASTER_CLIENT_ID: 'public-client',
  CHASTER_CLIENT_SECRET: 'super-secret-client',
  CHASTER_CALLBACK_URL: 'https://omerta.example/auth/chaster/callback'
};

test('companion sign-in stays off unless the existing confidential client is configured', () => {
  assert.equal(oauth.enabled({}), false);
  assert.equal(oauth.enabled({ ...env, CHASTERSTRIKE_COMPANION_OAUTH: '0' }), false);
  assert.equal(oauth.enabled(env), true);
  assert.equal(oauth.loopbackUrl('http://127.0.0.1:4312/callback'), 'http://127.0.0.1:4312/callback');
  assert.equal(oauth.loopbackUrl('https://evil.example/callback'), '');
  assert.equal(oauth.loopbackUrl('http://127.0.0.1/callback'), '');
});

test('the authorize URL reuses the registered callback and never carries the client secret', () => {
  const flow = oauth.createCompanionOauth({ env });
  const started = flow.begin('http://127.0.0.1:4312/callback');
  const url = new URL(started.location);
  assert.equal(url.origin + url.pathname, oauth.AUTHORIZE_URL);
  assert.equal(url.searchParams.get('redirect_uri'), env.CHASTER_CALLBACK_URL);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('client_id'), 'public-client');
  assert.equal(url.searchParams.has('client_secret'), false);
  assert.equal(started.location.includes('super-secret-client'), false);
  const sealed = oauth.unseal(started.cookie, env.CHASTER_CLIENT_SECRET);
  assert.equal(sealed.state, url.searchParams.get('state'));
  const challenge = require('crypto').createHash('sha256').update(sealed.verifier).digest('base64url');
  assert.equal(url.searchParams.get('code_challenge'), challenge);
});

test('the callback exchanges the code on the server and the app redeems a one-time handoff', async () => {
  const calls = [];
  const flow = oauth.createCompanionOauth({
    env,
    fetchImpl: async (url, options) => {
      calls.push({ url, body: options.body.toString() });
      return { ok: true, json: async () => ({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 300, client_secret: 'nope', account_id: 'do-not-create' }) };
    }
  });
  const started = flow.begin('http://127.0.0.1:4312/callback');
  const sealed = oauth.unseal(started.cookie, env.CHASTER_CLIENT_SECRET);
  const req = {
    headers: { cookie: `${oauth.COOKIE}=${encodeURIComponent(started.cookie)}` },
    query: { state: sealed.state, code: 'auth-code' }
  };
  assert.equal(flow.owns(req), true);
  const finished = await flow.finish(req);
  const back = new URL(finished.location);
  assert.equal(back.origin, 'http://127.0.0.1:4312');
  assert.equal(calls[0].url, oauth.TOKEN_URL);
  assert.match(calls[0].body, /client_secret=super-secret-client/);
  assert.match(calls[0].body, /code_verifier=/);
  assert.equal(back.searchParams.get('code').includes('super-secret-client'), false);
  const redeemed = flow.redeem(back.searchParams.get('code'));
  assert.equal(redeemed.status, 200);
  assert.equal(redeemed.body.accessToken, 'access-1');
  assert.equal(redeemed.body.refreshToken, 'refresh-1');
  assert.equal(redeemed.body.provider, 'chaster');
  assert.equal(redeemed.body.companionOnly, true);
  assert.equal(Object.hasOwn(redeemed.body, 'client_secret'), false);
  assert.equal(Object.hasOwn(redeemed.body, 'account_id'), false);
  assert.equal(Object.hasOwn(redeemed.body, 'accountId'), false);
  assert.equal(flow.redeem(back.searchParams.get('code')).status, 400);
});

test('a Zeus death is posted only for a lock on the signed-in account', async () => {
  const calls = [];
  const applied = [];
  const result = await live.reportZeusDeath({
    accessToken: 'user-token',
    lockId: 'lock-1',
    deathId: 'death-1',
    fetchImpl: async url => {
      calls.push(url);
      if (url.endsWith('/userinfo')) return { ok: true, json: async () => ({ sub: 'wearer' }) };
      return { ok: true, json: async () => ([{ _id: 'lock-1' }]) };
    },
    lookupSession: async () => ({ sessionId: 'session-1', config: { deathTax: 180 } }),
    applyAction: async action => applied.push(action)
  });
  assert.equal(result.body.applied, true);
  assert.equal(result.body.seconds, 180);
  assert.equal(applied[0].seconds, 180);
  const rejected = await live.reportZeusDeath({
    accessToken: 'user-token',
    lockId: 'other-lock',
    deathId: 'death-2',
    fetchImpl: async url => ({
      ok: true,
      json: async () => (url.endsWith('/userinfo') ? { sub: 'wearer' } : [{ _id: 'lock-1' }])
    })
  });
  assert.equal(rejected.status, 403);
});
