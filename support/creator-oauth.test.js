'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function providerBlock(name, nextName) {
  const direct = source.indexOf('const DIRECT_OAUTH_PROVIDERS');
  return source.slice(source.indexOf(`  ${name}: {`, direct), source.indexOf(`  ${nextName}: {`, direct));
}

function helper(name, next, context = {}) {
  const asyncStart = source.indexOf('async function ' + name + '(');
  const syncStart = source.indexOf('function ' + name + '(');
  const start = asyncStart >= 0 ? asyncStart : syncStart;
  if (start < 0) throw new Error(`Missing ${name}`);
  return vm.runInNewContext(
    source.slice(start, source.indexOf(next, start)) + ';' + name,
    {
      URL, URLSearchParams, Buffer, AbortSignal, AbortController, setTimeout, clearTimeout, console,
      crypto: {
        randomBytes: (...args) => require('crypto').randomBytes(...args),
        createHash: (...args) => require('crypto').createHash(...args)
      },
      ...context
    }
  );
}

test('DeviantArt and Fanvue are official delegated OAuth entries and Weasyl is absent', () => {
  const deviantart = providerBlock('deviantart', 'fanvue');
  const fanvue = source.slice(source.indexOf('  fanvue: {', source.indexOf('const DIRECT_OAUTH_PROVIDERS')), source.indexOf('\n};', source.indexOf('  fanvue: {', source.indexOf('const DIRECT_OAUTH_PROVIDERS'))));
  assert.match(deviantart, /authorizationUrl: 'https:\/\/www\.deviantart\.com\/oauth2\/authorize'/);
  assert.match(deviantart, /tokenUrl: 'https:\/\/www\.deviantart\.com\/oauth2\/token'/);
  assert.match(deviantart, /userInfoUrl: 'https:\/\/www\.deviantart\.com\/api\/v1\/oauth2\/user\/whoami'/);
  assert.match(deviantart, /scope: 'basic user'/);
  assert.match(deviantart, /pkce: true/);
  assert.match(deviantart, /pkceMethod: 'S256'/);
  assert.equal(deviantart.match(/scope: '([^']+)'/)[1], 'basic user');
  assert.match(fanvue, /authorizationUrl: 'https:\/\/auth\.fanvue\.com\/oauth2\/auth'/);
  assert.match(fanvue, /tokenUrl: 'https:\/\/auth\.fanvue\.com\/oauth2\/token'/);
  assert.match(fanvue, /userInfoUrl: 'https:\/\/api\.fanvue\.com\/v1\/users\/me'/);
  assert.match(fanvue, /scope: 'read:self'/);
  assert.match(fanvue, /pkceMethod: 'S256'/);
  assert.match(fanvue, /basicAuth: true/);
  assert.match(fanvue, /linkOnly: true/);
  assert.match(fanvue, /adultOnly: true/);
  assert.match(fanvue, /persistRefreshToken: false/);
  assert.match(fanvue, /'X-Fanvue-API-Version': '2025-06-26'/);
  assert.doesNotMatch(fanvue, /scope: '[^']*(offline_access|offline|openid|read:chat|read:media|write:)/);
  assert.doesNotMatch(source, /weasyl/i);
  assert.doesNotMatch(index, /weasyl/i);
  assert.match(source, /readOnly: false/);
  assert.match(source, /scope: 'read_write'/);
  assert.match(source, /merchant write grant, not a profile-only read/);
  assert.match(index, /ADULT_OAUTH_CONNECTION_PROVIDERS = \['chaster', 'fanvue'\]/);
  assert.match(index, /'deviantart'/);
});

test('callback state expires, is single-use, and is provider-bound', async () => {
  const store = {
    once: { provider: 'deviantart', createdAt: Date.now(), returnTo: 'https://example.com', codeVerifier: 'verifier' },
    stale: { provider: 'deviantart', createdAt: Date.now() - 11 * 60 * 1000, returnTo: 'https://example.com', codeVerifier: 'verifier' },
    other: { provider: 'fanvue', createdAt: Date.now(), returnTo: 'https://example.com', codeVerifier: 'verifier' }
  };
  let exchanged = 0;
  const complete = helper('completeDirectOAuth', 'async function saveAuthenticatedUser', {
    directOAuthConfig: () => ({ provider: 'deviantart' }),
    firstQueryValue: value => Array.isArray(value) ? value[0] : value,
    oauthStateStore: () => store,
    getSafeReturnTo: value => value || 'https://example.com',
    dbConnected: true,
    accountHasAdultAccess: async () => false,
    exchangeDirectOAuthCode: async () => { exchanged += 1; return { access_token: 'token' }; },
    fetchOAuthUserInfo: async () => ({ userid: '1', username: 'artist' }),
    normalizeDirectOAuthProfile: profile => profile,
    saveAuthenticatedUser: async () => ({ accountId: 'local:one', token: 'session' }),
    authReturnCookieOptions: () => ({}),
    classifyAuthError: error => error.code || null,
    redirectWithParams: (_base, params) => params,
    readCookie: () => '',
    FRONTEND_URL: 'https://example.com',
    setAuthSessionCookie() {},
    console: { error() {} }
  });
  const response = () => {
    const out = { location: null };
    out.clearCookie = () => {};
    out.redirect = value => { out.location = value; };
    return out;
  };
  const expired = response();
  await complete({ query: { state: 'stale', code: 'code' } }, expired, 'deviantart');
  assert.equal(expired.location.detail, 'oauth_state_invalid');
  assert.equal(store.stale, undefined);
  assert.equal(exchanged, 0);

  const mismatch = response();
  await complete({ query: { state: 'other', code: 'code' } }, mismatch, 'deviantart');
  assert.equal(mismatch.location.detail, 'oauth_state_invalid');
  assert.equal(store.other, undefined);
  assert.equal(exchanged, 0);

  const denied = response();
  await complete({ query: { state: 'once', code: 'code', error: 'access_denied' } }, denied, 'deviantart');
  assert.equal(denied.location.detail, 'access_denied');
  assert.equal(store.once, undefined);
  assert.equal(exchanged, 0);

  const replay = response();
  await complete({ query: { state: 'once', code: 'code' } }, replay, 'deviantart');
  assert.equal(replay.location.detail, 'oauth_state_invalid');
  assert.equal(exchanged, 0);
});

test('Fanvue linking requires the signed-in adult account, PKCE, and Basic auth', async () => {
  const states = {};
  const begin = helper('beginDirectOAuth', 'async function exchangeDirectOAuthCode', {
    directOAuthConfig: () => ({
      provider: 'fanvue',
      clientId: 'client',
      clientSecret: 'secret',
      authorizationUrl: 'https://auth.fanvue.com/oauth2/auth',
      callbackUrl: 'https://example.com/auth/fanvue/callback',
      scope: 'read:self',
      pkce: true,
      pkceMethod: 'S256',
      linkOnly: true,
      adultOnly: true
    }),
    getSafeReturnTo: value => value || 'https://example.com',
    FRONTEND_URL: 'https://example.com',
    consumeAuthLinkTicket: (_ticket, provider) => provider === 'fanvue' ? { accountId: 'local:owner', adultVerified: true } : null,
    accountHasAdultAccess: async accountId => accountId === 'local:owner',
    redirectWithParams: (_base, params) => params.error,
    oauthStateStore: () => states,
    authReturnCookieOptions: () => ({})
  });
  let missing;
  await begin({ query: {}, headers: {} }, { cookie() {}, redirect(value) { missing = value; } }, 'fanvue');
  assert.equal(missing, 'fanvue_link_requires_account');

  let blocked;
  const blockedBegin = helper('beginDirectOAuth', 'async function exchangeDirectOAuthCode', {
    directOAuthConfig: () => ({ provider: 'fanvue', authorizationUrl: 'https://auth.fanvue.com/oauth2/auth', clientId: 'client', callbackUrl: 'https://example.com/cb', scope: 'read:self', pkce: true, linkOnly: true, adultOnly: true }),
    getSafeReturnTo: value => value || 'https://example.com',
    FRONTEND_URL: 'https://example.com',
    consumeAuthLinkTicket: () => ({ accountId: 'local:owner', adultVerified: false }),
    accountHasAdultAccess: async () => false,
    redirectWithParams: (_base, params) => params.error,
    oauthStateStore: () => ({})
  });
  await blockedBegin({ query: { linkTicket: 'ticket' }, headers: {} }, { cookie() {}, redirect(value) { blocked = value; } }, 'fanvue');
  assert.equal(blocked, 'adult_verification_required');

  let location;
  await begin({ query: { linkTicket: 'ticket', returnTo: 'https://example.com/settings' }, headers: {} }, {
    cookie() {},
    redirect(value) { location = value; }
  }, 'fanvue');
  const url = new URL(location);
  assert.equal(url.origin + url.pathname, 'https://auth.fanvue.com/oauth2/auth');
  assert.equal(url.searchParams.get('scope'), 'read:self');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.match(url.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]+$/);
  const state = url.searchParams.get('state');
  assert.equal(states[state].linkAccountId, 'local:owner');
  assert.ok(states[state].codeVerifier);

  const exchange = helper('exchangeDirectOAuthCode', 'let appleJwksCache', {
    fetch: async (target, request) => {
      assert.equal(target.hostname, 'auth.fanvue.com');
      assert.equal(request.body.get('code_verifier'), 'verifier');
      assert.equal(request.body.has('client_secret'), false);
      assert.equal(request.body.has('client_id'), false);
      assert.equal(request.headers.Authorization, 'Basic ' + Buffer.from('client:secret').toString('base64'));
      return { ok: true, json: async () => ({ access_token: 'access', refresh_token: 'rotating', scope: 'read:self' }) };
    }
  });
  const token = await exchange({
    provider: 'fanvue', tokenUrl: 'https://auth.fanvue.com/oauth2/token', callbackUrl: 'https://example.com/auth/fanvue/callback',
    clientId: 'client', clientSecret: 'secret', basicAuth: true
  }, 'code', 'verifier');
  assert.equal(token.access_token, 'access');

  const profile = helper('fetchOAuthUserInfo', 'function providerDisplayName', {
    fetch: async (target, request) => {
      assert.equal(target, 'https://api.fanvue.com/v1/users/me');
      assert.equal(request.headers.Authorization, 'Bearer access');
      assert.equal(request.headers['X-Fanvue-API-Version'], '2025-06-26');
      return { ok: true, json: async () => ({ uuid: 'user-1', handle: 'artist', displayName: 'Artist', email: 'hidden@example.com', avatarUrl: 'https://media.fanvue.com/a.png' }) };
    }
  });
  const body = await profile({
    provider: 'fanvue',
    userInfoUrl: 'https://api.fanvue.com/v1/users/me',
    userInfoHeaders: { 'X-Fanvue-API-Version': '2025-06-26' }
  }, { access_token: 'access' });
  const normalized = helper('normalizeDirectOAuthProfile', 'async function completeDirectOAuth', {
    cleanAccountId: (provider, id) => `${provider}:${id}`
  })('fanvue', body);
  assert.equal(normalized.providerUserId, 'user-1');
  assert.equal(normalized.username, 'artist');
  assert.equal(normalized.avatar, 'https://media.fanvue.com/a.png');
  assert.equal(normalized.email, null);
  const deviantart = helper('normalizeDirectOAuthProfile', 'async function completeDirectOAuth', {
    cleanAccountId: (provider, id) => `${provider}:${id}`
  })('deviantart', { userid: '42', username: 'artist', usericon: 'https://a.deviantart.net/icon.png', email: 'hidden@example.com' });
  assert.equal(deviantart.providerUserId, '42');
  assert.equal(deviantart.username, 'artist');
  assert.equal(deviantart.avatar, 'https://a.deviantart.net/icon.png');
  assert.equal(deviantart.email, null);
  assert.equal(deviantart.accountId, 'deviantart:42');
});

test('a link ticket is one-use, expires, and cannot authorize a different provider', () => {
  const sandbox = {
    crypto: { randomBytes: (...args) => require('crypto').randomBytes(...args) },
    Date,
    AUTH_LINK_TICKET_TTL_MS: 2000,
    authLinkTickets: new Map()
  };
  const start = source.indexOf('function issueAuthLinkTicket');
  const end = source.indexOf('function setAuthSessionCookie');
  vm.runInNewContext(`
    function normalizeProvider(provider) {
      const value = String(provider || '').toLowerCase();
      return ['deviantart', 'fanvue'].includes(value) ? value : null;
    }
    ${source.slice(start, end)}
    this.issue = issueAuthLinkTicket;
    this.consume = consumeAuthLinkTicket;
  `, sandbox);
  const ticket = sandbox.issue('local:owner', 'deviantart', false);
  assert.equal(sandbox.consume(ticket, 'fanvue'), null);
  const again = sandbox.issue('local:owner', 'deviantart', false);
  assert.equal(sandbox.consume(again, 'deviantart').accountId, 'local:owner');
  assert.equal(sandbox.consume(again, 'deviantart'), null);
  const expiring = sandbox.issue('local:other', 'fanvue', true);
  sandbox.authLinkTickets.get(expiring).expiresAt = Date.now() - 1;
  assert.equal(sandbox.consume(expiring, 'fanvue'), null);
});

test('an external identity already linked to another account is refused', async () => {
  const save = helper('saveIdentity', 'async function clearProviderTokensWhenUnlinked', {
    normalizeProvider: value => value,
    cleanEmail: () => null,
    normalizeEmail: () => null
  });
  await assert.rejects(
    save({ query: async () => ({ rowCount: 0, rows: [] }) }, 'local:attacker', {
      provider: 'deviantart', providerUserId: '99', username: 'artist'
    }),
    error => error.code === 'IDENTITY_ALREADY_LINKED'
  );
});

test('Fanvue does not store a rotating refresh token, and disconnect deletes provider tokens', async () => {
  const save = helper('saveOAuthTokenSet', 'const providerTokenRefreshes', {
    normalizeProvider: value => value,
    encryptOAuthToken: value => value ? `enc:${value}` : null
  });
  let saved;
  await save({ query: async (sql, params) => { saved = { sql, params }; } }, 'local:owner', 'fanvue', {
    access_token: 'access', refresh_token: 'rotating', discardRefreshToken: true, scope: 'read:self'
  });
  assert.match(saved.sql, /CASE WHEN \$7::boolean THEN NULL/);
  assert.equal(saved.params[3], null);
  assert.equal(saved.params[6], true);
  assert.equal(saved.params[5], 'read:self');

  const queries = [];
  const clear = helper('clearProviderTokensWhenUnlinked', 'async function saveOAuthTokenSet', {});
  assert.equal(await clear({ query: async (sql, params) => { queries.push({ sql, params }); return { rows: [{ exists: 1 }] }; } }, 'local:owner', 'fanvue'), false);
  assert.equal(queries.length, 1);
  queries.length = 0;
  assert.equal(await clear({
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    }
  }, 'local:owner', 'deviantart'), true);
  assert.match(queries[1].sql, /^DELETE FROM oauth_tokens/);
  assert.equal(queries[1].params[0], 'local:owner');
  assert.equal(queries[1].params[1], 'deviantart');
});

test('an expired Fanvue access token is not refreshed', async () => {
  let fetched = false;
  const getToken = helper('getProviderAccessToken', 'async function loadChatProviderIdentities', {
    normalizeProvider: value => value,
    providerDisplayName: () => 'Fanvue',
    decryptOAuthToken: value => value,
    DIRECT_OAUTH_PROVIDERS: { fanvue: { persistRefreshToken: false, tokenUrl: 'https://auth.fanvue.com/oauth2/token' } },
    pool: { query: async () => ({ rows: [{ access_token_cipher: 'old', refresh_token_cipher: 'rotating', expires_at: new Date(Date.now() - 1000) }] }) },
    fetch: async () => { fetched = true; return { ok: true, json: async () => ({}) }; }
  });
  await assert.rejects(getToken('local:owner', 'fanvue'), /link it again/);
  assert.equal(fetched, false);
});
