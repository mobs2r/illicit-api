'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { extensionWearer, connectExtensionSteam } = require('./standalone');
const {
  IDLE_IN_TRANSACTION_MS,
  STATEMENT_TIMEOUT_MS,
  LOCK_TIMEOUT_MS,
  chasterStrikeSyncLockKey
} = require('./steam-sync-lock');

const source = { role: 'wearer', userId: 'wearer-1', session: { sessionId: 'session-1', slug: 'chaster-strike', lock: { _id: 'lock-1', user: { _id: 'wearer-1' } } } };
const input = { steamId: '76561199041513241', gameAuthCode: 'private-auth-code', latestShareCode: 'private-share-code' };
function setup(overrides = {}) {
  const calls = [];
  return { calls, slug: 'chaster-strike', rateLimit: () => true,
    resolveOwner: async () => 'chaster:wearer-1', linkedSteamId: async () => null,
    normalizeAuthCode: value => value, normalizeShareCode: value => value,
    validateSteam: async (...args) => { calls.push(['validate', ...args]); return { nextCode: 'next-code' }; },
    saveConnection: async value => calls.push(['save', value]), ...overrides };
}

test('only the exact Chaster wearer can submit Steam codes, not holders or a different extension', () => {
  assert.equal(extensionWearer(source, 'chaster-strike'), 'wearer-1');
  for (const change of [{ role: 'keyholder' }, { role: 'viewer' }, { userId: 'other' }, { session: { ...source.session, slug: 'different-extension' } }]) {
    assert.throws(() => extensionWearer({ ...source, ...change }, 'chaster-strike'), { statusCode: 403 });
  }
});

test('account-free setup validates private Steam codes before saving and returns no credentials', async () => {
  const deps = setup();
  const result = await connectExtensionSteam(deps, source, input);
  assert.equal(result.success, true);
  assert.deepEqual(deps.calls[0], ['validate', input.steamId, input.gameAuthCode, input.latestShareCode]);
  assert.equal(deps.calls[1][1].ownerId, 'chaster:wearer-1');
  assert.doesNotMatch(JSON.stringify(result), /private-auth|private-share|next-code/);
});

test('invalid or rate limited Steam validation never saves unverified credentials', async () => {
  for (const statusCode of [400, 429, 503, 502]) {
    const deps = setup({ validateSteam: async () => { throw Object.assign(new Error('Rejected'), { statusCode }); } });
    await assert.rejects(connectExtensionSteam(deps, source, input), { statusCode });
    assert.equal(deps.calls.length, 0);
  }
});

test('a linked Steam account cannot be substituted and caller account IDs are ignored', async () => {
  const deps = setup({ linkedSteamId: async () => '76561198000000000' });
  await assert.rejects(connectExtensionSteam(deps, source, input), { statusCode: 409 });
  assert.equal(deps.calls.length, 0);
  const good = setup();
  await connectExtensionSteam(good, source, { ...input, accountId: 'someone-else', wearerId: 'other' });
  assert.equal(good.calls[1][1].ownerId, 'chaster:wearer-1');
  assert.equal(good.calls[1][1].wearerId, 'wearer-1');
});

test('server Steam validation does not accept an error response merely containing n/a', async () => {
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const code = server.slice(server.indexOf('async function fetchNextSteamMatchSharingCode('), server.indexOf('async function updateChasterStrikeConnectionFailure('));
  let status = 403;
  const fn = vm.runInNewContext(code + '\nfetchNextSteamMatchSharingCode', {
    STEAM_API_KEY: 'fixture', URL, AbortSignal,
    chasterStrikeHttpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
    steamMatchHistoryError: statusCode => Object.assign(new Error('rejected'), { statusCode }),
    fetch: async () => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => ({ result: { nextcode: 'n/a' } }) })
  });
  await assert.rejects(fn(input.steamId, input.gameAuthCode, input.latestShareCode), { statusCode: 403 });
  status = 202;
  assert.equal((await fn(input.steamId, input.gameAuthCode, input.latestShareCode)).caughtUp, true);
});

test('standalone storage has no public grants and never creates an Omerta player', () => {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  assert.match(schema, /chasterstrike_principals ENABLE ROW LEVEL SECURITY/);
  assert.match(schema, /REVOKE ALL ON chasterstrike_principals FROM PUBLIC, anon, authenticated/);
  assert.match(schema, /SECURITY INVOKER SET search_path = ''/);
  assert.doesNotMatch(schema, /INSERT INTO (public\.)?players/i);
});

test('real connection save encrypts and fingerprints codes before committing the queue', async () => {
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const section = (start, end) => server.slice(server.indexOf(start), server.indexOf(end));
  const statements = [];
  const client = { release() {}, query: async (sql, params) => {
    statements.push({ sql, params });
    if (sql.includes('INSERT INTO chasterstrike_share_codes')) return { rows: [{ id: params[0] }] };
    return { rows: [] };
  } };
  const share = require('./share-codes');
  const context = vm.createContext({ crypto: require('node:crypto'), Buffer, SESSION_COOKIE_SECRET: 'test-only-session-secret',
    pool: { connect: async () => client }, ...share,
    CHASTER_STRIKE_SYNC_IDLE_MS: IDLE_IN_TRANSACTION_MS,
    CHASTER_STRIKE_SYNC_STATEMENT_TIMEOUT_MS: STATEMENT_TIMEOUT_MS,
    CHASTER_STRIKE_SYNC_LOCK_TIMEOUT_MS: LOCK_TIMEOUT_MS,
    chasterStrikeSyncLockKey,
    chasterStrikeHttpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }) });
  vm.runInContext([
    section('function sensitiveValueKey(', 'function encryptTotpSecret('),
    section('function chasterStrikeSecretFingerprint(', 'function normalizeChasterStrikeShareCodeRow('),
    section('async function upsertChasterStrikeShareCode(', 'async function loadChasterStrikeShareCode('),
    section('async function saveExtensionSteamConnection(', 'async function findActiveChasterStrikeExtensionSession(')
  ].join('\n'), context);
  const shareCode = 'CSGO-abcde-fghij-klmno-pqrst-uvwxy';
  await context.saveExtensionSteamConnection({ ownerId: 'chaster:fixture', steamId: input.steamId, gameAuthCode: input.gameAuthCode, shareCode });
  const connection = statements.find(row => row.sql.includes('INSERT INTO chasterstrike_steam_connections')).params;
  const queued = statements.find(row => row.sql.includes('INSERT INTO chasterstrike_share_codes')).params;
  assert.equal(context.decryptOAuthToken(connection[2]), input.gameAuthCode);
  assert.equal(context.decryptOAuthToken(connection[3]), shareCode);
  assert.equal(context.decryptOAuthToken(queued[4]), shareCode);
  assert.match(connection[4], /^[a-f0-9]{64}$/);
  assert.equal(connection[4], queued[3]);
  assert.equal(connection[4], context.chasterStrikeSecretFingerprint(shareCode));
  assert.notEqual(context.chasterStrikeSecretFingerprint(shareCode + 'different'), connection[4]);
  assert.equal(JSON.stringify(statements).includes(input.gameAuthCode), false);
  assert.equal(JSON.stringify(statements).includes(shareCode), false);
  assert.equal(statements.at(-1).sql, 'COMMIT');
});
