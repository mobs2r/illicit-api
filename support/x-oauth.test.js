'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
test('Chaster start rejects missing, unverified and revoked linking grants', async () => {
  for (const context of [null, {accountId:'one', adultVerified:false}, {accountId:'one', adultVerified:true}]) {
    const begin = helper('beginDirectOAuth', 'async function exchangeDirectOAuthCode', {
      directOAuthConfig: () => ({ provider: 'chaster' }), getSafeReturnTo: value => value,
      FRONTEND_URL: 'https://example.com', consumeAuthLinkTicket: () => context,
      accountHasAdultAccess: async () => false,
      redirectWithParams: (_, params) => params.error
    });
    let result;
    await begin({ query: context ? {linkTicket:'ticket'} : {}, headers:{} }, { redirect: value => {result=value;} }, 'chaster');
    assert.equal(result, context ? 'adult_verification_required' : 'chaster_link_requires_account');
  }
});

test('Chaster callback rejects revoked age verification before exchanging code', async () => {
  let exchanged = false;
  const store = { state: {provider:'chaster', linkAccountId:'one', adultVerified:true, createdAt:Date.now(), returnTo:'https://example.com'} };
  const complete = helper('completeDirectOAuth', 'async function saveAuthenticatedUser', {
    directOAuthConfig: () => ({provider:'chaster'}), firstQueryValue:value=>value,
    oauthStateStore:()=>store, getSafeReturnTo:value=>value, dbConnected:true,
    accountHasAdultAccess:async()=>false, exchangeDirectOAuthCode:async()=>{exchanged=true;},
    authReturnCookieOptions:()=>({}), classifyAuthError:()=>null,
    redirectWithParams:(_,params)=>params.error, console:{error() {}}
  });
  let result;
  await complete({query:{state:'state',code:'code'}}, {clearCookie(){},redirect:value=>{result=value;}}, 'chaster');
  assert.equal(exchanged, false);
  assert.equal(result, 'auth_failed');
  assert.equal(store.state, undefined);
});
function helper(name, next, context = {}) {
  const start = source.indexOf('async function ' + name + '(');
  return vm.runInNewContext(source.slice(start, source.indexOf(next, start)) + ';' + name, {
    URL, URLSearchParams, Buffer, AbortSignal, AbortController, setTimeout, clearTimeout,
    deployedProduct: { signInProviders: ['chaster', 'x'] },
    productAllowsSignIn: () => true,
    PRODUCT_USER_AGENT: 'ProductWidget/1.0 (+https://example.test)',
    AUTH_RETURN_COOKIE: 'product_auth_return_to',
    ...context
  });
}
test('X confidential token exchange sends PKCE and Basic auth without leaking secret into body', async () => {
  const exchange = helper('exchangeDirectOAuthCode', 'let appleJwksCache', { fetch: async (url, request) => {
    assert.equal(url.hostname, 'api.x.com');
    assert.equal(request.body.get('code_verifier'), 'verifier');
    assert.equal(request.body.has('client_secret'), false);
    assert.equal(request.headers.Authorization, 'Basic ' + Buffer.from('client:secret').toString('base64'));
    return { ok: true, json: async () => ({ access_token: 'test' }) };
  } });
  await exchange({ provider: 'x', tokenUrl: 'https://api.x.com/2/oauth2/token', callbackUrl: 'https://example.com/auth/x/callback', clientId: 'client', clientSecret: 'secret', basicAuth: true }, 'code', 'verifier');
});
test('X profile failures are actionable without exposing provider body', async () => {
  for (const [status, code] of [[401, 'x_api_unauthorized'], [402, 'x_api_payment_required'], [403, 'x_api_forbidden'], [429, 'x_api_rate_limited'], [503, 'x_api_unavailable']]) {
    const profile = helper('fetchOAuthUserInfo', 'function providerDisplayName', { fetch: async () => ({ ok: false, status, json: async () => ({ detail: 'PRIVATE', error: 'PRIVATE' }) }) });
    await assert.rejects(profile({ provider: 'x', userInfoUrl: 'https://api.x.com/2/users/me' }, { access_token: 'PRIVATE' }), error => error.code === code && !error.message.includes('PRIVATE'));
  }
});
test('X profile sends the user token and preserves the nested identity', async () => {
  const profile = helper('fetchOAuthUserInfo', 'function providerDisplayName', { fetch: async (url, request) => {
    assert.equal(request.headers.Authorization, 'Bearer user-token');
    return { ok: true, json: async () => ({ data: { id: '123', username: 'artist' } }) };
  } });
  assert.equal((await profile({ provider: 'x', userInfoUrl: 'https://api.x.com/2/users/me' }, { access_token: 'user-token' })).data.id, '123');
});
