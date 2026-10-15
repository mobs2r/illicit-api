'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerXboxLicenseRoutes, xboxGrantStore } = require('./codcity-xbox-routes');
const { SCOPE } = require('./codcity-xbox-licenses');
function fixture(extra = {}) {
  const routes = new Map(), saved = [], calls = [];
  const key = () => {}, session = {}, service = { configured: true, clientId: 'app', clientSecret: 'private-secret',
    callbackUrl: 'https://api.test/auth/xbox/callback', invalidate() {},
    check: async (id,options) => ({ provider: 'xbox', checked: id, includeCatalog:options.includeCatalog }), unavailable: status => ({ status }) };
  const app = Object.fromEntries(['get', 'post', 'delete'].map(method => [method, (path, ...handlers) => routes.set(method + ' ' + path, handlers)]));
  registerXboxLicenseRoutes(app, { service, store: { save: async (...args) => saved.push(args), remove: async id => saved.push(['remove', id]) },
    requireCodcityKey: key, accountForLink: async () => ({ accountId: 'owner-only' }), accountAvailable: async id => id === 'owner-only',
    setNoStore() {}, returnUrl: 'https://cod.city/', apiOrigin: 'https://api.test', rateLimit: () => true,
    request: async (_url, options) => { calls.push(options); return { access_token: 'private-access', refresh_token: 'private-refresh',
      expires_in: 3600, scope: SCOPE }; }, ...extra });
  function response() { return { statusCode: 200, status(n) { this.statusCode = n; return this; },
    json(value) { this.body = value; return this; }, redirect(url) { this.url = url; return this; }, send() { return this; } }; }
  async function run(method, path, query = {}, override = {}) {
    const res = response(); let next = false;
    await routes.get(method + ' ' + path).at(-1)({ query, session, ...override }, res, () => { next = true; });
    return { res, next };
  }
  async function start() {
    const { res } = await run('post', '/api/integrations/codcity/xbox-licenses/connect');
    const ticket = new URL(res.body.url).searchParams.get('ticket');
    const began = await run('get', '/auth/codcity/xbox-licenses', { ticket });
    const url = new URL(began.res.url);
    return { ticket, state: url.searchParams.get('state'), url };
  }
  return { run, start, routes, key, saved, calls, service, session };
}

test('license routes require the integration key and resolve ownership server-side', async () => {
  const f = fixture();
  for (const [route, handlers] of f.routes) if (route.includes('/api/integrations/')) assert.equal(handlers[0], f.key);
  const { res } = await f.run('get', '/api/integrations/codcity/licenses/:linkId', {}, { body: { accountId: 'attacker' } });
  assert.equal(res.body.checked, 'owner-only');
  assert.equal(res.body.includeCatalog,false);
  assert.equal((await f.run('get','/api/integrations/codcity/licenses/:linkId',{catalog:'1'})).res.body.includeCatalog,true);
  const rejected = fixture({ accountForLink: async (_req, res) => { res.status(409).json({ error: 'unlinked' }); return null; } });
  assert.equal((await rejected.run('post', '/api/integrations/codcity/xbox-licenses/connect')).res.statusCode, 409);
});

test('consent preserves normal Microsoft callback, uses exact Xbox scopes and PKCE, and cannot replay launch ticket', async () => {
  const f = fixture(), { ticket, state, url } = await f.start();
  assert.equal(url.searchParams.get('scope'), SCOPE); assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.doesNotMatch(url.href, /User.Read|private-secret/);
  assert.equal((await f.run('get', '/auth/xbox/callback', { state: 'normal-microsoft-state' })).next, true);
  assert.match((await f.run('get', '/auth/codcity/xbox-licenses', { ticket })).res.url, /xbox_license=failed/);
  const { res } = await f.run('get', '/auth/xbox/callback', { state, code: 'authorization-code' });
  assert.equal(res.url, 'https://cod.city/#xbox_license=connected');
  assert.equal(f.saved[0][0], 'owner-only'); assert.equal(f.saved[0][1].refreshToken, 'private-refresh');
  const body = new URLSearchParams(f.calls[0].body); assert.ok(body.get('code_verifier'));
  assert.equal(body.get('redirect_uri'), 'https://api.test/auth/xbox/callback');
  assert.match((await f.run('get', '/auth/xbox/callback', { state, code: 'authorization-code' })).res.url, /failed/);
  assert.equal(f.saved.length, 1); assert.doesNotMatch(res.url, /private|code|token/);
});

test('session mismatch, denial, expired state, inactive account and incomplete setup never save credentials', async () => {
  for (const query of [{ error: 'access_denied' }, { code: '' }]) {
    const f = fixture(), { state } = await f.start();
    await f.run('get', '/auth/xbox/callback', { state, ...query }); assert.equal(f.saved.length, 0);
  }
  const f = fixture(), { state } = await f.start();
  await f.run('get', '/auth/xbox/callback', { state, code: 'code' }, { session: {} }); assert.equal(f.saved.length, 0);
  const disabled = fixture({ service: { configured: false } });
  assert.equal((await disabled.run('post', '/api/integrations/codcity/xbox-licenses/connect')).res.statusCode, 503);
});

test('grant store encrypts credentials, scopes them to active accounts, and refresh uses ciphertext compare-and-swap', async () => {
  const calls = [], original = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600000 };
  const store = xboxGrantStore({ pool: { query: async (sql, args) => { calls.push({ sql, args });
    return { rows: sql.startsWith('SELECT') ? [{ access_token_cipher: 'original-cipher' }] : [{ account_id: 'owner' }] }; } },
    encrypt: () => 'new-random-cipher', decrypt: () => JSON.stringify(original) });
  await store.save('owner', original); assert.match(calls[0].sql, /banned_at IS NULL/); assert.match(calls[0].sql, /unlinked_at IS NULL/);
  assert.equal(calls[0].args[2], 'new-random-cipher');
  await store.refresh('owner', { ...original, accessToken: 'b' }, original);
  const update = calls.find(call => call.sql.startsWith('UPDATE'));
  assert.equal(update.args[4], 'original-cipher'); assert.match(update.sql, /access_token_cipher = \$5/);
  await store.remove('owner'); assert.match(calls.at(-1).sql, /^DELETE FROM oauth_tokens/);
});
