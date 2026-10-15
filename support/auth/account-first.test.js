'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const source = fs.readFileSync(require('node:path').join(__dirname, '../../server.js'), 'utf8');
function helper(name, context = {}) {
  const start = source.indexOf(`async function ${name}(`);
  const end = source.indexOf('\n}', start) + 2;
  return vm.runInNewContext(source.slice(start, end) + `; ${name}`, context);
}
const resolve = helper('resolveOAuthAccountId', {
  normalizeProvider: x => x, isValidSteamId: x => /^\d{17}$/.test(x),
  accountDeletedError: () => Object.assign(new Error('deleted'), { code: 'ACCOUNT_DELETED' })
});
function db(rows) {
  const calls = [];
  return { calls, query: async (sql, args) => { calls.push({ sql, args }); return { rows: rows.shift() || [] }; } };
}
test('a new social identity cannot create a UID, even with a verified matching email', async () => {
  const client = db([[]]);
  await assert.rejects(resolve(client, { provider: 'xbox', providerUserId: 'new-microsoft-id', emailVerified: true, email: 'existing@example.test' }), { code: 'ACCOUNT_REQUIRED' });
  assert.equal(client.calls.length, 1);
  assert.doesNotMatch(client.calls[0].sql, /INSERT|UPDATE/);
});
test('existing linked identities still sign in; linking one to another account fails', async () => {
  const identity = { account_id: 'local:one', existing_player_id: 'local:one' };
  assert.equal(await resolve(db([[identity]]), { provider: 'xbox', providerUserId: 'id' }), 'local:one');
  await assert.rejects(resolve(db([[identity]]), { provider: 'xbox', providerUserId: 'id' }, { linkAccountId: 'local:two' }), { code: 'IDENTITY_ALREADY_LINKED' });
});
test('a new social identity links only to an existing authenticated account', async () => {
  assert.equal(await resolve(db([[], [{ steam_id: 'local:one' }]]), { provider: 'xbox', providerUserId: 'new-id' }, { linkAccountId: 'local:one' }), 'local:one');
  await assert.rejects(resolve(db([[], []]), { provider: 'xbox', providerUserId: 'new-id' }, { linkAccountId: 'missing' }), { code: 'ACCOUNT_REQUIRED' });
});
test('legacy Steam users retain their UID and cannot switch accounts while linking', async () => {
  const id = '76561198000000000';
  assert.equal(await resolve(db([[], [{ steam_id: id }]]), { provider: 'steam', providerUserId: id }), id);
  await assert.rejects(resolve(db([[], [{ steam_id: id }]]), { provider: 'steam', providerUserId: id }, { linkAccountId: 'local:one' }), { code: 'IDENTITY_ALREADY_LINKED' });
});
test('social profile refresh uses UPDATE without allocating another permanent UID', async () => {
  const update = helper('upsertPlayerFromIdentity', { applyInactivityTaxWithoutBlockingAuth: async () => {} });
  const client = db([[{ steam_id: 'local:one' }]]);
  await update(client, 'local:one', { provider: 'xbox', username: 'Gamer', avatar: null });
  assert.match(client.calls[0].sql, /^UPDATE players/);
  assert.doesNotMatch(client.calls[0].sql, /INSERT|nextval|email\s*=/);
});

const { registerRecoveryEmailRoutes, recoveryEmailAccount } = require('./recovery-emails');
function routes(client, extra = {}) {
  const handlers = {};
  const app = Object.fromEntries(['post', 'delete'].map(method => [method, (path, ...steps) => { handlers[method + ' ' + path] = steps.at(-1); }]));
  registerRecoveryEmailRoutes(app, {
    pool: { connect: async () => client, query: (...args) => client.query(...args) },
    requireUser() {}, ensureSchema: async () => {}, setNoStore() {}, rateLimit: () => true,
    enabled: true, cleanEmail: x => x?.includes('@') ? x.toLowerCase() : '', normalizeEmail: x => x,
    hash: x => crypto.createHash('sha256').update(x).digest('hex'), crypto,
    sendEmail: async () => {}, logEndpointError() {}, ...extra
  });
  return handlers;
}
function response() { return { statusCode: 200, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; return this; } }; }
test('unverified recovery emails cannot be selected for a reset', async () => {
  const client = db([[]]);
  assert.equal(await recoveryEmailAccount(client, 'pending@example.test', 'pending@example.test'), null);
  assert.match(client.calls[0].sql, /e\.verified_at IS NOT NULL/);
  assert.match(client.calls[0].sql, /p\.deleted_at IS NULL/);
  assert.doesNotMatch(client.calls[0].sql, /auth_identities/);
});
test('verification binds to the signed-in account and rejects wrong/expired codes', async () => {
  for (const row of [null, { id: '10000000-0000-4000-8000-000000000001', email_normalized: 'x@example.test', verification_hash: 'bad', attempts: 0 }]) {
    const calls = [];
    const client = { release() {}, query: async (sql, args) => { calls.push({ sql, args }); return { rows: sql.startsWith('SELECT *') && row ? [row] : [] }; } };
    const handler = routes(client)['post /api/me/recovery-emails/:id/verify'];
    const res = response();
    await handler({ steamId: 'local:one', params: { id: '10000000-0000-4000-8000-000000000001' }, body: { code: '123456' } }, res);
    assert.equal(res.statusCode, 400);
    const lookup = calls.find(call => call.sql.startsWith('SELECT *'));
    assert.match(lookup.sql, /account_id = \$2/);
    assert.equal(lookup.args[1], 'local:one');
    assert.equal(calls.some(call => /SET verified_at/.test(call.sql)), false);
  }
});
test('correct verification consumes the code; removal stays account scoped', async () => {
  const row = { id: '10000000-0000-4000-8000-000000000001', email: 'x@example.test', email_normalized: 'x@example.test', attempts: 0 };
  row.verification_hash = crypto.createHash('sha256').update('recovery-email:local:one:x@example.test:123456').digest('hex');
  const calls = [];
  const client = { release() {}, query: async (sql, args) => { calls.push({ sql, args }); return { rows: sql.startsWith('SELECT *') ? [row] : sql.startsWith('DELETE') ? [{ email: row.email }] : [] }; } };
  const handlers = routes(client);
  const req = { steamId: 'local:one', params: { id: row.id }, body: { code: '123456' } };
  const verified = response();
  await handlers['post /api/me/recovery-emails/:id/verify'](req, verified);
  assert.equal(verified.statusCode, 200);
  assert.ok(calls.some(call => /verified_at = NOW\(\), verification_hash = NULL/.test(call.sql)));
  const removed = response();
  await handlers['delete /api/me/recovery-emails/:id'](req, removed);
  assert.equal(removed.statusCode, 200);
  assert.ok(calls.some(call => /^DELETE/.test(call.sql) && call.args[1] === 'local:one'));
});

test('Cod.City Xbox login returns through its bridge and new users go to registration', async () => {
  const handlers = {};
  let account = null;
  let identities = [];
  const start = source.indexOf("app.get('/auth/codcity',");
  const end = source.indexOf("app.post('/api/me/codcity/launch'", start);
  vm.runInNewContext(source.slice(start, end), {
    app: { get: (path, handler) => { handlers[path] = handler; } }, setNoStore() {},
    API_ORIGIN: 'https://api.test', FRONTEND_URL: 'https://api.test', CODCITY_LAUNCH_URL: 'https://cod.city',
    STEAM_CALLBACK_URL: 'https://api.test/auth/steam/callback', STEAM_REALM: 'https://api.test',
    directOAuthConfig: () => ({}), codcity: require('../codcity'), dbConnected: true,
    getBearerToken: () => account ? 'fixture-token' : '', getUserFromToken: async () => account,
    getAccountBanStatus: async () => ({ banned: false }), getAccountIdentities: async () => identities,
    isValidSteamId: () => false, rateLimit: () => true,
    issueAuthLinkTicket: (id, provider) => { assert.equal(id, 'local:one'); assert.equal(provider, 'xbox'); return 'one-use-link'; },
    codcityServiceStatus: () => ({ launch_available: true }), mintCodcityLaunchUrl: async id => { assert.equal(id, 'local:one'); return 'https://cod.city/#omerta_ticket=fixture'; },
    redirectWithParams: (url, params) => url + '?' + new URLSearchParams(params),
    logEndpointError() {},
  });
  const res = { redirect(url) { this.url = url; return this; } };
  await handlers['/auth/codcity']({ query: { provider: 'xbox' } }, res);
  const startUrl = new URL(res.url, 'https://api.test');
  assert.equal(startUrl.pathname, '/auth/xbox');
  assert.equal(startUrl.searchParams.get('returnTo'), 'https://api.test/auth/codcity?provider=xbox');
  await handlers['/auth/codcity']({ query: { provider: 'xbox', error: 'account_required' } }, res);
  assert.equal(new URL(res.url).searchParams.get('codcityProvider'), 'xbox');
  assert.equal(new URL(res.url).searchParams.get('error'), 'account_required');
  await handlers['/auth/codcity']({ query: { provider: 'xbox', twoFactor: 'challenge' } }, res);
  assert.equal(new URL(res.url).searchParams.get('twoFactor'), 'challenge');
  assert.equal(new URL(res.url).searchParams.get('codcityProvider'), 'xbox');
  account = 'local:one';
  await handlers['/auth/codcity']({ query: { provider: 'xbox' } }, res);
  assert.equal(new URL(res.url, 'https://api.test').searchParams.get('linkTicket'), 'one-use-link');
  identities = [{ provider: 'xbox' }];
  await handlers['/auth/codcity']({ query: { provider: 'xbox', signedIn: '1' } }, res);
  assert.equal(res.url, 'https://cod.city/#omerta_ticket=fixture');
});
