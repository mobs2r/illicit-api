'use strict';
require('./commands.test');
require('./ranks.test');
require('./events.test');
require('./reconcile-history.test');
require('./player-card.test');
require('./card-links.test');
require('./card-preview.test');
require('./x-reports.test');
require('./x-commands.test');
require('./discord-commands.test');
require('./discord-client.test');
require('./match-leaderboard.test');

const test = require('node:test');
require('./standalone.test');
require('./notifications.test');
require('./workspace.test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  cleanExtensionToken,
  normalizeExtensionConfiguration,
  publicMainSession,
  chasterWebhookDelivery,
  webhookAuthorizationMatches,
  webhookEvent
} = require('./extension');

test('extension configuration is bounded and applies automatically by default', () => {
  assert.deepEqual(normalizeExtensionConfiguration({ preset: 'strict', officialOnly: false, clutchFreeze: true, manualApproval: true, injected: 'no' }), {
    preset: 'strict', scoring: 'legacy', officialOnly: false, clutchFreeze: true, manualApproval: true, dailyReliefCapSeconds: 1800,
    killCredit:150,deathTax:300,assistFraction:.25,kickPenaltySeconds:0,coopBonusSeconds:0,leaderboardEnabled:true
  });
  assert.deepEqual(normalizeExtensionConfiguration({ preset: 'unknown' }), {
    preset: 'balanced', scoring: 'legacy', officialOnly: true, clutchFreeze: true, manualApproval: false, dailyReliefCapSeconds: 1800,
    killCredit:150,deathTax:180,assistFraction:.3,kickPenaltySeconds:0,coopBonusSeconds:0,leaderboardEnabled:true
  });
  assert.deepEqual(normalizeExtensionConfiguration({ preset: 'merciful' }), {
    preset: 'merciful', scoring: 'legacy', officialOnly: true, clutchFreeze: false, manualApproval: false, dailyReliefCapSeconds: 1800,
    killCredit:120,deathTax:120,assistFraction:.35,kickPenaltySeconds:0,coopBonusSeconds:0,leaderboardEnabled:true
  });
  assert.equal(normalizeExtensionConfiguration({ dailyReliefCapSeconds: 900 }).dailyReliefCapSeconds, 900);
  assert.equal(normalizeExtensionConfiguration({ dailyReliefCapSeconds: 123 }).dailyReliefCapSeconds, 1800);
});

test('iframe tokens reject empty, tiny, oversized, and control-character values', () => {
  assert.equal(cleanExtensionToken(''), null);
  assert.equal(cleanExtensionToken('short'), null);
  assert.equal(cleanExtensionToken(`valid-token.${'x'.repeat(20)}`), `valid-token.${'x'.repeat(20)}`);
  assert.equal(cleanExtensionToken('valid-token\nleak'), null);
  assert.equal(cleanExtensionToken('x'.repeat(4097)), null);
});

test('webhook Basic Auth is exact and timing-safe at the comparison boundary', () => {
  const header = `Basic ${Buffer.from('strike-hook:correct horse').toString('base64')}`;
  assert.equal(webhookAuthorizationMatches(header, 'strike-hook', 'correct horse'), true);
  assert.equal(webhookAuthorizationMatches(header, 'strike-hook', 'wrong'), false);
  assert.equal(webhookAuthorizationMatches('Bearer nope', 'strike-hook', 'correct horse'), false);
  assert.equal(webhookAuthorizationMatches(header, '', 'correct horse'), false);
});

test('webhooks accept the documented wrapper and retain only synchronization fields', () => {
  const parsed = webhookEvent({ payload: {
    event: 'extension_session.created', requestId: 'request-1', sentAt: '2026-09-21T10:00:00.000Z',
    data: {
      extension: { slug: 'chaster-strike' },
      session: {
        sessionId: 'session-1', slug: 'chaster-strike',
        config: { preset: 'strict', officialOnly: true, clutchFreeze: true, manualApproval: false, ignored: 'secret' },
        data: { lastMatch: 'safe' },
        lock: { _id: 'lock-1', combination: 'must-not-be-retained', user: { _id: 'user-1' } }
      }
    }
  }});
  assert.deepEqual(parsed, {
    event: 'extension_session.created', requestId: 'request-1', sentAt: '2026-09-21T10:00:00.000Z',
    extensionSlug: 'chaster-strike', sessionId: 'session-1', lockId: 'lock-1', chasterUserId: 'user-1',
    config: { preset: 'strict', scoring: 'legacy', officialOnly: true, clutchFreeze: true, manualApproval: false, dailyReliefCapSeconds: 1800, killCredit:150,deathTax:300,assistFraction:.25,kickPenaltySeconds:0,coopBonusSeconds:0,leaderboardEnabled:true }, data: { lastMatch: 'safe' }
  });
  assert.throws(() => webhookEvent({ payload: { event: 'unknown', data: {} } }), /Unsupported/);
  assert.equal(chasterWebhookDelivery({ payload: { event: 'unknown', data: {} } }).handled, false);
  assert.equal(chasterWebhookDelivery({ event: 'lock_event.created', data: { sessionId: 'session-1' } }).handled, false);
  assert.throws(() => webhookEvent({ event: 'lock_event.created', data: { sessionId: 'session-1' } }), /Unsupported/);
  assert.equal(chasterWebhookDelivery({ event: 'action_log.created', test: true }).handled, false);
  assert.equal(chasterWebhookDelivery({ event: 'extension_session.created' }).handled, true);
});

test('main page payload uses lockForUser and does not expose the complete lock', () => {
  const payload = publicMainSession({
    role: 'wearer',
    session: {
      sessionId: 'session-1', displayName: 'Chaster-Strike', mode: 'unlimited',
      config: { preset: 'balanced' }, lock: { combination: 'hidden-combination' }
    },
    lockForUser: {
      _id: 'lock-1', title: 'Ranked nights', status: 'locked', role: 'wearer', isFrozen: false,
      isAllowedToViewTime: false, endDate: '2099-01-01T00:00:00.000Z', user: { username: 'wearer' }
    }
  }, [{ id: 'a', player_name: 'Player', stats: { kills: 10 }, analyzed_at: '2026-09-21T00:00:00Z' }], {
    readiness: {
      steam: { linked: true, username: 'Player', idSuffix: '1234', secret: 'no' },
      matchHistoryConnected: true,
      resolverConfigured: true,
      automationEnabled: true,
      queuedMatches: 3,
      pendingJudgements: 1
    }
  });
  assert.equal(payload.lock.endDate, null);
  assert.equal(payload.lock.title, 'Ranked nights');
  assert.equal(payload.session.config.preset, 'balanced');
  assert.deepEqual(payload.readiness.steam, { linked: true, username: 'Player', idSuffix: '1234' });
  assert.equal(payload.readiness.queuedMatches, 3);
  assert.equal(JSON.stringify(payload).includes('hidden-combination'), false);
  assert.equal(JSON.stringify(payload).includes('secret'), false);
});

test('extension pages implement Chaster hash tokens and configuration save handshake', () => {
  const root = __dirname;
  const main = fs.readFileSync(path.join(root, 'extension-main.js'), 'utf8');
  const config = fs.readFileSync(path.join(root, 'extension-config.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, '..', '..', 'server.js'), 'utf8');
  for (const marker of ['mainToken', "history.replaceState(null, '', location.pathname)", "api('session')"]) {
    assert.match(main, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  assert.ok(main.includes("'Pending'"));
  assert.ok(!main.includes('Waiting for server'));
  assert.ok(main.includes('Connect Steam'));
  assert.ok(main.includes('steam://run/730'));
  assert.ok(main.includes('Chaster-Strike works without LockLink.'));
  assert.ok(main.includes('OPTIONAL WINDOWS COMPANION'));
  assert.ok(main.includes('locklink-releases/releases/latest'));
  assert.ok(main.includes('automatic SteamID64 detection'));
  assert.ok(main.includes('main and alternate accounts'));
  for (const marker of ['partnerConfigurationToken', 'partner_configuration_save', 'save_loading', 'save_success', 'save_failed']) {
    assert.ok(config.includes(marker), marker);
  }
  const settings=fs.readFileSync(path.join(root,'settings-ui.js'),'utf8');
  assert.ok(config.includes('StrikeSettings.read(form)'));
  assert.ok(settings.includes('manualApproval'));
  assert.ok(!settings.includes('type="number"'));
  assert.ok(!settings.includes('<select'));
  assert.match(server, /'https:\/\/chaster\.app'/);
  assert.match(server, /'https:\/\/\*\.chaster\.app'/);
  assert.match(server, /app\.post\('\/webhooks\/chasterstrike', requireChasterStrikeWebhookAuth/);
  assert.match(server, /app\.put\('\/api\/chasterstrike\/extension\/configuration', requireChasterExtensionConfiguration/);
});

test('self-lock perspectives do not grant roles and history distinguishes applied from planned time', () => {
  const source = { role: 'wearer', userId: 'owner', session: { lock: { user: { _id: 'owner' } } }, lockForUser: { isAllowedToViewTime: false, endDate: 'secret' } };
  const result = publicMainSession(source, [{ action_status: 'partial', planned_actions: [{ name: 'add_time', seconds: 120 }, { name: 'freeze' }], applied_actions: [{ name: 'add_time', seconds: 120, private: 'secret' }], applied_at: '2026-09-27T18:00:00Z' }]);
  assert.equal(result.selfLock, true);
  assert.equal(result.role, 'wearer');
  assert.equal(result.lock.endDate, null);
  assert.deepEqual(result.analyses[0].appliedActions, [{ name: 'add_time', seconds: 120 }]);
  assert.equal(result.analyses[0].plannedActions.length, 2);
  assert.equal(publicMainSession({ ...source, role: 'keyholder' }).selfLock, false);
  assert.equal(publicMainSession({ ...source, userId: 'stranger' }).selfLock, false);
  assert.equal(publicMainSession({ ...source, session: { lock: { user: { _id: 'owner' }, keyholder: { _id: 'holder' } } } }).selfLock, false);
});

test('extension payload exposes an explicit Omerta authentication gate', () => {
  const source = { role: 'wearer', userId: 'owner', session: { lock: { user: { _id: 'owner' } } } };
  assert.deepEqual(publicMainSession(source, [], { auth: { required: true, signedIn: false } }).auth, { required: true, signedIn: false });
  assert.deepEqual(publicMainSession(source, [], { auth: { required: true, signedIn: true } }).auth, { required: true, signedIn: true });
});

test('extension account mapping requires exact wearer and lock evidence and fails closed on ambiguity', async () => {
  const vm = require('node:vm');
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const code = server.slice(server.indexOf('async function chasterAccountIdForUser('), server.indexOf('async function saveChasterExtensionSession('));
  const resolve = vm.runInNewContext(code + '\nchasterAccountIdForUser');
  let result = [{ account_id: 'own-account' }];
  const client = { query: async (sql, params) => {
    assert.deepEqual(Array.from(params), ['api-id', 'lock-id']);
    assert.match(sql, /profile\.connected_role = 'wearer'/);
    assert.match(sql, /profile\.lock_id = \$2/);
    assert.match(sql, /profile\.wearer_profile ->> 'id' = \$1/);
    assert.doesNotMatch(sql, /username/);
    return { rows: result };
  } };
  assert.equal(await resolve(client, 'api-id', 'lock-id'), 'own-account');
  result = []; assert.equal(await resolve(client, 'api-id', 'lock-id'), null);
  result = [{ account_id: 'a' }, { account_id: 'b' }]; assert.equal(await resolve(client, 'api-id', 'lock-id'), null);
  assert.equal(await resolve(client, null), null);
});

test('startup provisions backend-only contracts and relief accounting before serving sessions', () => {
  const bootstrap = fs.readFileSync(path.join(__dirname, '../schema-bootstrap.js'), 'utf8');
  const { DIRECT_SQL_FILES } = require('../schema-bootstrap');
  assert.ok(DIRECT_SQL_FILES.includes('support/chasterstrike/schema.sql'));
  assert.match(bootstrap, /for \(const file of DIRECT_SQL_FILES\) \{\n    await pool\.query\(fs\.readFileSync\(path\.join\(root, file\), 'utf8'\)\)/);
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  assert.match(schema, /CREATE TABLE IF NOT EXISTS chasterstrike_contracts/);
  assert.match(schema, /account_id text PRIMARY KEY/);
  assert.match(schema, /ALTER TABLE chasterstrike_contracts ENABLE ROW LEVEL SECURITY/);
  assert.match(schema, /REVOKE ALL ON chasterstrike_contracts FROM PUBLIC, anon, authenticated/);
  assert.match(schema, /ADD COLUMN IF NOT EXISTS relief_reserved_at timestamptz/);
  assert.match(schema, /CREATE INDEX IF NOT EXISTS idx_chasterstrike_relief_reservations/);
});

test('embedded pages omit duplicate headers and retain footer branding', () => {
  for (const file of ['extension-main.html', 'extension-config.html']) {
    const html = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.doesNotMatch(html, /<header|class="mark"|class="wordmark"/);
    assert.match(html, /<main class="shell" aria-label="/);
    assert.match(html, /class="footer-brands[ "]/);
  }
});
