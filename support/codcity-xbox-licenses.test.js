'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createXboxLicenseService, productMap, summarize, xboxSignature, ENDPOINTS, TITLES } = require('./codcity-xbox-licenses');
const time = Date.parse('2026-10-15T12:00:00Z');
const products = Object.fromEntries(TITLES.map((title, n) => [title, [{ productId: '9TEST000000' + n, skuId: '0010', platform: 'Xbox', visibilityConfirmed: true }]]));
const valid = (n = 0, extra = {}) => ({ productId: '9TEST000000' + n, skuId: '0010', status: 'Active', productKind: 'Game',
  startDate: '2026-01-01T00:00:00Z', endDate: '2027-01-01T00:00:00Z',
  trialData: { isTrial: false, isInTrialPeriod: false }, ...extra });
const env = { CODCITY_XBOX_LICENSE_ENABLED: 'true', CODCITY_XBOX_LICENSE_SANDBOX: 'RETAIL', CODCITY_XBOX_PFX_BASE64: 'dGVzdA==',
  CODCITY_XBOX_PFX_PASSWORD: 'private', CODCITY_XBOX_LICENSE_PRODUCTS: JSON.stringify(products) };
function fixture(extra = {}) {
  let grant = { accessToken: 'private-access', refreshToken: 'private-refresh', expiresAt: time + 3600000 };
  const calls = [], response = (Token, other = {}) => ({ Token, NotAfter: new Date(time + 3600000).toISOString(), ...other });
  const service = createXboxLicenseService({ env, clientId: 'app', clientSecret: 'secret', callbackUrl: 'https://api.test/auth/xbox/callback',
    getGrant: async () => grant, saveGrant: async (_id, value) => { grant = value; }, validateCertificate: false, now: () => time,
    request: async (url, options) => {
      calls.push({ url, options });
      if (url === ENDPOINTS.service) return response('service-token');
      if (url === ENDPOINTS.user) return response('user-token');
      if (url === ENDPOINTS.xsts) return response('x-token', { DisplayClaims: { xui: [{ uhs: '123', xid: 'must-not-persist' }] } });
      if (url === ENDPOINTS.oauth) return { access_token: 'refreshed', refresh_token: 'rotated', expires_in: 3600 };
      return { items: TITLES.map((_t, n) => valid(n, { acquisitionType: 'Recurring' })) };
    }, ...extra });
  return { service, calls, setGrant: value => { grant = value; } };
}

test('configuration requires certificate, retail and exact game SKUs; catalog visibility is not self-attested', () => {
  assert.equal(createXboxLicenseService({}).configured, false);
  for (const changed of [{ CODCITY_XBOX_PFX_PASSWORD: '' }, { CODCITY_XBOX_LICENSE_PRODUCTS: '{}' }, { CODCITY_XBOX_LICENSE_SANDBOX: 'CERT' }]) {
    assert.equal(fixture({ env: { ...env, ...changed } }).service.configured, false);
  }
  for (const entry of [{ ...products.cod3[0], visibilityConfirmed: 'yes' }, { ...products.cod3[0], platform: 'PC' }, { ...products.cod3[0], skuId: '' }]) {
    assert.throws(() => productMap({ cod3: [entry] }));
  }
  assert.throws(() => productMap({ cod3: products.cod3, cod4: products.cod3 }));
  const unconfirmed = productMap({cod3:[{...products.cod3[0],visibilityConfirmed:false}]});
  assert.equal(summarize([],unconfirmed,time,time+120000).titles.cod3.status,'unconfirmed');
  assert.equal(summarize([valid()],unconfirmed,time,time+120000).titles.cod3.status,'verified');
});

test('proof signatures use FILETIME and raw 64-byte ES256, and cover exact transmitted body and authorization', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signed = Buffer.from(xboxSignature(ENDPOINTS.query, '{}', 'auth', privateKey, time), 'base64');
  assert.equal(signed.length, 76); assert.equal(signed.readUInt32BE(), 1);
  assert.equal(signed.readBigUInt64BE(4), (BigInt(time) + 11644473600000n) * 10000n);
  const z = Buffer.from([0]);
  const input = Buffer.concat([signed.subarray(0, 4), z, signed.subarray(4, 12), z, Buffer.from('POST'), z,
    Buffer.from(new URL(ENDPOINTS.query).pathname), z, Buffer.from('auth'), z, Buffer.from('{}'), z]);
  assert.ok(crypto.verify('sha256', input, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signed.subarray(12)));
});

test('fixture-backed service/user/XSTS/Collections chain checks products, not a Game Pass flag; no credentials in response', async () => {
  const { service, calls } = fixture(); const result = await service.check('account-a');
  assert.equal(result.access.status, 'verified'); assert.ok(result.expiresAt <= time + 120000);
  assert.deepEqual(calls.map(c => c.url), [ENDPOINTS.service, ENDPOINTS.user, ENDPOINTS.xsts, ENDPOINTS.query]);
  assert.ok(calls[0].options.pfx); assert.equal(calls[1].options.pfx, undefined);
  assert.equal(JSON.parse(calls[1].options.body).Properties.RpsTicket, 'd=private-access');
  assert.equal(JSON.parse(calls[2].options.body).RelyingParty, 'http://licensing.xboxlive.com');
  assert.ok(calls.every(c=>new URL(c.url).protocol==='https:'),'audience identifiers must not change transport security');
  assert.equal(JSON.parse(calls[3].options.body).productSkuIds.length, 5);
  assert.doesNotMatch(JSON.stringify(result), /private|token|must-not-persist|productId|xid|xuid|secret/);
  await service.check('account-a'); assert.equal(calls.length, 4);
  await service.check('account-b'); assert.equal(calls.length, 7, 'only publisher service token is shared');
});

test('missing, revoked, expired, future, trial, DLC, wrong edition and wrong SKU never grant access', () => {
  for (const item of [null, valid(0, { status: 'Revoked' }), valid(0, { endDate: '2026-01-01' }), valid(0, { startDate: '2027-01-01' }),
    valid(0, { trialData: { isTrial: true, isInTrialPeriod: true } }), valid(0, { trialData: undefined }), valid(0, { skuId: '9999' }),
    valid(0, { productId: 'CFQ7TTC0KHS0', productKind: 'Pass' }), valid(0, { productKind: 'Durable' })]) {
    const result = summarize(item ? [item] : [], productMap(products), time, time + 120000);
    assert.notEqual(result.titles.cod3.status, 'verified'); assert.equal(result.access.status, 'locked');
  }
});

test('pagination is complete before granting; later-page revocation defeats earlier active item', async () => {
  let page = 0;
  const { service } = fixture({ request: async (url, options) => {
    if (url === ENDPOINTS.query) return ++page === 1 ? { items: TITLES.map((_t, n) => valid(n)), continuationToken: 'next' }
      : { items: [valid(0, { status: 'Revoked' })] };
    if (url === ENDPOINTS.xsts) return { Token: 'x', NotAfter: new Date(time + 3600000).toISOString(), DisplayClaims: { xui: [{ uhs: '123' }] } };
    return { Token: 'token', NotAfter: new Date(time + 3600000).toISOString() };
  } });
  assert.equal((await service.check('account')).access.status, 'locked'); assert.equal(page, 2);
});

test('Microsoft permissions/errors are unavailable, not evidence that an account has no license', async () => {
  for (const code of ['authorization-required', 'rate-limited', 'server body containing private token']) {
    const { service } = fixture({ request: async () => { throw Object.assign(Error(code), { code }); } });
    const result = await service.check('account');
    assert.equal(result.status, code === 'authorization-required' || code === 'rate-limited' ? code : 'service-unavailable');
    assert.deepEqual(result.titles, {}); assert.equal(result.access.status, 'locked');
    assert.doesNotMatch(JSON.stringify(result), /private token/);
  }
});

test('Microsoft may omit the optional items array for an empty successful query', async () => {
  const f = fixture({ request: async url => url === ENDPOINTS.query ? {} : {
    Token: 'token', NotAfter: new Date(time + 3600000).toISOString(), DisplayClaims: { xui: [{ uhs: '123' }] }
  } });
  const result = await f.service.check('account');
  assert.equal(result.status, 'checked'); assert.equal(result.titles.cod3.status, 'not-found');
  assert.equal(result.access.status, 'locked');
});

test('disconnect invalidates cached ownership; concurrent checks deduplicate and refresh rotates only server-side', async () => {
  const { service, calls, setGrant } = fixture();
  await Promise.all([service.check('account'), service.check('account')]); assert.equal(calls.length, 4);
  setGrant(null); assert.equal((await service.check('account')).status, 'consent-required');
  setGrant({ accessToken: 'expired', refreshToken: 'private-refresh', expiresAt: time - 1 });
  await service.check('account');
  assert.ok(calls.some(call => call.url === ENDPOINTS.oauth));
  assert.equal(JSON.parse(calls.filter(c => c.url === ENDPOINTS.user).at(-1).options.body).Properties.RpsTicket, 'd=refreshed');
});

test('a late Microsoft response cannot restore a disconnected or replaced Xbox grant', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let queried;
  const started = new Promise(resolve => { queried = resolve; });
  const f = fixture({ request: async url => {
    if (url === ENDPOINTS.query) { queried(); await gate; return { items: TITLES.map((_t, n) => valid(n)) }; }
    return { Token: 'token', NotAfter: new Date(time + 3600000).toISOString(), DisplayClaims: { xui: [{ uhs: '123' }] } };
  } });
  const pending = f.service.check('account'); await started;
  f.setGrant(null); release();
  const result = await pending;
  assert.equal(result.status, 'consent-required'); assert.equal(result.access.status, 'locked');
});
