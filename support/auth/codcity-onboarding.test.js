'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const { createCodcityOnboarding } = require('./codcity-onboarding');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const token = 'a'.repeat(43), nonce = 'n'.repeat(43);
function fixture(options = {}) {
  const calls = [], saved = [], minted = [], identities = new Map();
  const user = { provider: 'xbox', providerUserId: 'provider-one', username: 'Gamer', avatar: null };
  const row = { id: 'intent-one', attempts: options.attempts || 0, identity_cipher: JSON.stringify({ user, tokenSet: { access_token: 'private-token' } }), ...options.row };
  if (options.known) identities.set('provider-one', options.known);
  const account = options.account || { password_hash: 'hash:valid-password', email: 'one@example.test', totp_enabled_at: options.factor ? new Date() : null };
  let claimed = false, used = false;
  const db = { release() {}, async query(sql, args) {
    calls.push({ sql, args });
    if (sql.startsWith('INSERT INTO codcity_identity_intents')) { row.claim_hash = args[0]; row.client_state_hash = args[2]; row.identity_cipher = args[1]; }
    if (/SET claim_hash = NULL/.test(sql)) {
      if (claimed || used || options.expired || args[0] !== row.claim_hash || args[2] !== row.client_state_hash) return { rows: [] };
      claimed = true; row.session_hash = args[1]; return { rows: [row] };
    }
    if (/SELECT \* FROM codcity_identity_intents/.test(sql)) return { rows: !used && !options.expired ? [row] : [] };
    if (/SELECT password_hash, email/.test(sql)) return { rows: [account] };
    if (/SELECT steam_id, password_hash FROM players/.test(sql)) return { rows: options.login ? [{ steam_id: options.login, password_hash: 'hash:valid-password' }] : [] };
    if (/SET account_id = \$2/.test(sql)) { row.account_id = args[1]; row.password_verified_at = new Date(); }
    if (/SET used_at = NOW/.test(sql)) used = true;
    return { rows: [] };
  } };
  const api = createCodcityOnboarding({ pool: { query: db.query.bind(db), connect: async () => db }, crypto, hash,
    encrypt: value => value, decrypt: value => value,
    resolveAccount: async (_, identity, context = {}) => {
      const known = identities.get(identity.providerUserId);
      if (context.linkAccountId) { if (known && known !== context.linkAccountId) throw Object.assign(Error('Already linked'), { statusCode: 409 }); return context.linkAccountId; }
      if (known) return known;
      throw Object.assign(Error('Create account'), { code: 'ACCOUNT_REQUIRED' });
    },
    cleanEmail: value => typeof value === 'string' && value.includes('@') ? value.toLowerCase() : null,
    normalizeEmail: x => x,
    hashPassword: value => { if (typeof value !== 'string' || value.length < 10) throw Error('Password too short'); return 'hash:' + value; },
    verifyPassword: (password, stored) => stored === 'hash:' + password,
    emailAccount: async () => options.emailOwner || null,
    saveIdentity: async (_, id, identity) => { saved.push({ id, identity }); identities.set(identity.providerUserId, id); },
    saveTokens: async (_, id, provider, tokens) => saved.push({ id, provider, tokens }),
    mintLaunch: async (id, transaction) => { assert.equal(transaction, db); minted.push(id); return 'https://cod.city/#omerta_ticket=' + token; },
    twoFactorState: async () => ({ enabled: options.factor === true, secretCipher: 'secret', lastCounter: 41 }),
    decryptTotp: value => value,
    verifyTotp: (_, code, config) => { assert.equal(config.lastCounter, 41); return code === '123456' ? 42 : null; },
    consumeRecoveryKey: async (_, id, code) => code === 'recovery-key',
    ...(options.recordLogin ? { recordLogin: options.recordLogin } : {}),
  });
  return { api, user, calls, row, saved, minted };
}

test('provider proof and browser binding are staged without creating a player or UID', async () => {
  const f = fixture(); const ticket = await f.api.stage(f.user, { access_token: 'secret' }, nonce);
  assert.match(ticket, /^[\w-]{43}$/);
  assert.equal(f.row.claim_hash, hash(ticket)); assert.equal(f.row.client_state_hash, hash(nonce));
  assert.equal(f.calls.some(c => /INSERT INTO players|nextval/.test(c.sql)), false);
  await assert.rejects(f.api.claim(ticket, 'wrong'.repeat(9)), { statusCode: 401 });
  const claim = await f.api.claim(ticket, nonce);
  assert.equal(claim.profile.step, 'register'); assert.equal(claim.profile.provider, 'xbox');
  assert.doesNotMatch(JSON.stringify(claim.profile), /secret|email|access_token|provider-one/);
  await assert.rejects(f.api.claim(ticket, nonce), { statusCode: 401 });
});
test('expired, malformed, and unsupported provider intents fail closed', async () => {
  const f = fixture({ expired: true }); const ticket = await f.api.stage(f.user, {}, nonce);
  await assert.rejects(f.api.claim(ticket, nonce), { statusCode: 401 });
  await assert.rejects(f.api.status('short'), { statusCode: 401 });
  await assert.rejects(f.api.complete('short'), { statusCode: 401 });
  await assert.rejects(f.api.stage({ ...f.user, provider: 'psn' }, {}, nonce), { statusCode: 400 });
});
test('new ID, local credentials, provider identity and launch ticket commit together', async () => {
  const f = fixture();
  const result = await f.api.complete(token, { mode: 'register', email: 'one@example.test', password: 'valid-password' });
  assert.equal(result.success, true); assert.equal(f.minted.length, 1);
  const id = f.minted[0]; assert.match(id, /^local:[\da-f-]{36}$/);
  assert.ok(f.saved.some(x => x.identity?.provider === 'local' && x.id === id));
  assert.ok(f.saved.some(x => x.identity?.provider === 'xbox' && x.id === id));
  assert.equal(f.calls.at(-1).sql, 'COMMIT');
  assert.match(f.calls.find(c => /SELECT \* FROM codcity/.test(c.sql)).sql, /FOR UPDATE/);
  assert.ok(f.calls.some(c => /pg_advisory_xact_lock/.test(c.sql) && c.args[0] === 'identity:xbox:provider-one'));
  await assert.rejects(f.api.complete(token, {}), { statusCode: 401 });
});
test('duplicate email and bad registration password cannot mint a UID', async () => {
  for (const options of [{ emailOwner: 'local:existing' }, {}]) {
    const f = fixture(options);
    await assert.rejects(f.api.complete(token, { mode: 'register', email: 'one@example.test', password: options.emailOwner ? 'valid-password' : 'short' }), { statusCode: options.emailOwner ? 409 : 400 });
    assert.equal(f.calls.some(c => /^INSERT INTO players/.test(c.sql)), false);
    assert.equal(f.calls.at(-1).sql, 'ROLLBACK'); assert.equal(f.minted.length, 0);
  }
});
test('existing linked user keeps the same ID, no duplicate player or credentials', async () => {
  const f = fixture({ known: 'local:existing' });
  assert.equal((await f.api.status(token)).step, 'continue');
  await f.api.complete(token, { mode: 'continue' });
  assert.deepEqual(f.minted, ['local:existing']);
  assert.equal(f.calls.some(c => /INSERT INTO players|SET email =/.test(c.sql)), false);
});
test('legacy social users finish local credentials on their original UID', async () => {
  const f = fixture({ known: '76561198000000000', account: { password_hash: null, email: null } });
  assert.equal((await f.api.status(token)).step, 'setup');
  await f.api.complete(token, { mode: 'setup', email: 'one@example.test', password: 'valid-password' });
  assert.deepEqual(f.minted, ['76561198000000000']);
  assert.ok(f.calls.some(c => /UPDATE players SET email/.test(c.sql)));
  assert.equal(f.calls.some(c => /^INSERT INTO players/.test(c.sql)), false);
});
test('new social proof can link an existing ID only with correct password', async () => {
  const wrong = fixture({ login: 'local:existing' });
  await assert.rejects(wrong.api.complete(token, { mode: 'login', email: 'one@example.test', password: 'wrong' }), { statusCode: 401 });
  assert.equal(wrong.calls.at(-1).sql, 'COMMIT', 'failed password attempt is counted');
  assert.equal(wrong.saved.length, 0); assert.equal(wrong.minted.length, 0);
  const f = fixture({ login: 'local:existing' });
  await f.api.complete(token, { mode: 'login', email: 'one@example.test', password: 'valid-password' });
  assert.deepEqual(f.minted, ['local:existing']);
  assert.equal(f.calls.some(c => /^INSERT INTO players/.test(c.sql)), false);
});
test('2FA challenge must complete before any identity link or launch', async () => {
  const f = fixture({ login: 'local:existing', factor: true });
  const result = await f.api.complete(token, { mode: 'login', email: 'one@example.test', password: 'valid-password' });
  assert.deepEqual(result, { requiresTwoFactor: true }); assert.equal(f.saved.length, 0); assert.equal(f.minted.length, 0);
  await assert.rejects(f.api.complete(token, { mode: 'login', code: '000000' }), { statusCode: 401 });
  assert.equal(f.saved.length, 0);
  await f.api.complete(token, { mode: 'login', code: '123456' });
  assert.deepEqual(f.minted, ['local:existing']);
  assert.ok(f.calls.some(c => /SET totp_last_counter/.test(c.sql) && c.args[1] === 42));
});
test('suspended accounts and exhausted attempts cannot launch', async () => {
  for (const options of [{ known: 'local:existing', account: { banned_at: new Date() } }, { attempts: 10 }]) {
    const f = fixture(options);
    await assert.rejects(f.api.complete(token, { mode: 'continue' }), { statusCode: options.attempts ? 401 : 403 });
    assert.equal(f.minted.length, 0); assert.equal(f.saved.length, 0);
  }
});
test('onboarding opt-in requires the exact bridge origin, path, provider and nonce', () => {
  const source = fs.readFileSync(require('node:path').join(__dirname, '../../server.js'), 'utf8');
  const start = source.indexOf('function codcitySignupState('), end = source.indexOf('\n}', start) + 2;
  const check = vm.runInNewContext(source.slice(start, end) + ';codcitySignupState', { URL, API_ORIGIN: 'https://api.test' });
  assert.equal(check(`https://api.test/auth/codcity?provider=xbox&clientState=${nonce}`, 'xbox'), nonce);
  for (const url of [`https://evil.test/auth/codcity?provider=xbox&clientState=${nonce}`, `https://api.test/auth/xbox?clientState=${nonce}`, 'https://api.test/auth/codcity?provider=xbox', `https://api.test/auth/codcity?provider=steam&clientState=${nonce}`]) assert.equal(check(url, 'xbox'), null);
  assert.match(source, /codcityReturnTo: returnTo/g);
  assert.match(source, /recordLogin: upsertPlayerFromIdentity/);
});

test('normal sign-in processing is deferred until verification succeeds, then runs on the same transaction', async () => {
  const recorded = [];
  const f = fixture({ known: 'local:existing', factor: true, recordLogin: async (db, id, user, options) => {
    recorded.push({ id, user, options });
    assert.ok(f.calls.some(c => c.sql === 'BEGIN')); assert.equal(f.minted.length, 0);
  } });
  await f.api.complete(token, { mode: 'continue' }); assert.equal(recorded.length, 0);
  await f.api.complete(token, { mode: 'continue', code: '123456' });
  assert.equal(recorded.length, 1); assert.equal(recorded[0].id, 'local:existing');
  assert.equal(recorded[0].options.preserveProfile, false);
});
