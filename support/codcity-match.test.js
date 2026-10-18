'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const codcityMatch = require('./codcity-match');
const codcityItems = require('./codcity-items');

const NOW = Date.parse('2026-10-18T12:00:00.000Z');
const LINK_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LINK_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { privateKey, b64: raw.toString('base64') };
}

function reportBody(overrides = {}) {
  return {
    v: 1,
    server: 'alpha',
    match_id: 'match-1',
    authority: 'dedicated',
    eligible: true,
    training: false,
    bot_fill: false,
    mode: 'tdm',
    map: 'Nuketown',
    started_at: new Date(NOW - 10 * 60 * 1000).toISOString(),
    ended_at: new Date(NOW - 60 * 1000).toISOString(),
    duration_seconds: 540,
    completed_rounds: 0,
    winner: 0,
    players: [{
      link_id: LINK_A,
      team: 'allies',
      result: 'win',
      kills: 2,
      deaths: 1,
      headshots: 1,
      score: 200
    }],
    ...overrides
  };
}

function signedRequest(privateKey, body, { keyId = 'alpha:2026-10', timestamp = Math.floor(NOW / 1000), nonce = 'nonce-value-aaaaaaaaaa' } = {}) {
  const rawBody = Buffer.from(JSON.stringify(body));
  const payload = codcityMatch.signedPayload({ timestamp, nonce, keyId, rawBody });
  const signature = crypto.sign(null, Buffer.from(payload), privateKey).toString('base64url');
  return {
    rawBody,
    headers: {
      'x-codcity-key-id': keyId,
      'x-codcity-timestamp': String(timestamp),
      'x-codcity-nonce': nonce,
      'x-codcity-signature': signature
    }
  };
}

function envFor(keys) {
  return { CODCITY_MATCH_SIGNING_KEYS: keys };
}

test('the signed string is the seven canonical lines and has no trailing newline', () => {
  const rawBody = Buffer.from('{"v":1}');
  const payload = codcityMatch.signedPayload({
    timestamp: 1700000000,
    nonce: 'nonce-value-aaaaaaaaaa',
    keyId: 'alpha:2026-10',
    rawBody
  });
  assert.equal(payload.endsWith('\n'), false);
  assert.deepEqual(payload.split('\n'), [
    'codcity-match-report-v1',
    'POST',
    '/api/integrations/codcity/match-reports',
    '1700000000',
    'nonce-value-aaaaaaaaaa',
    'alpha:2026-10',
    crypto.createHash('sha256').update(rawBody).digest('hex')
  ]);
});

test('a signed report verifies and a tampered body or unknown key does not', () => {
  const alpha = keyPair();
  const other = keyPair();
  const env = envFor(`alpha:2026-10=${alpha.b64},bravo:2026-10=${other.b64}`);
  const request = signedRequest(alpha.privateKey, reportBody());
  const ok = codcityMatch.authenticateReport({ ...request, env, now: NOW });
  assert.equal(ok.ok, true);
  assert.equal(ok.report.server, 'alpha');
  assert.equal(ok.report.players[0].kills, 2);

  const tampered = Buffer.from(request.rawBody.toString('utf8').replace('"kills":2', '"kills":9'));
  const bad = codcityMatch.authenticateReport({ headers: request.headers, rawBody: tampered, env, now: NOW });
  assert.equal(bad.status, 401);

  const wrongKey = signedRequest(other.privateKey, reportBody(), { keyId: 'alpha:2026-10' });
  assert.equal(codcityMatch.authenticateReport({ ...wrongKey, env, now: NOW }).status, 401);
});

test('only two key ids are loaded per server and the timestamp window is 60 seconds', () => {
  const first = keyPair();
  const second = keyPair();
  const third = keyPair();
  const env = envFor(`alpha:2026-10=${first.b64},alpha:2026-11=${second.b64},alpha:2026-12=${third.b64}`);
  const keys = codcityMatch.signingKeys(env);
  assert.equal(keys.has('alpha:2026-10'), true);
  assert.equal(keys.has('alpha:2026-11'), true);
  assert.equal(keys.has('alpha:2026-12'), false);
  const late = signedRequest(third.privateKey, reportBody(), { keyId: 'alpha:2026-12' });
  assert.equal(codcityMatch.authenticateReport({ ...late, env, now: NOW }).status, 401);

  const alpha = signedRequest(first.privateKey, reportBody(), { timestamp: Math.floor(NOW / 1000) + 61 });
  const skewed = codcityMatch.authenticateReport({ ...alpha, env, now: NOW });
  assert.equal(skewed.status, 401);
  assert.match(skewed.error, /window/);
});

test('reports over 64 KiB, with xp, the wrong server, or an old played_at are rejected', () => {
  const alpha = keyPair();
  const env = envFor(`alpha:2026-10=${alpha.b64}`);
  const huge = Buffer.alloc(codcityMatch.MAX_BODY_BYTES + 1, 0x61);
  assert.equal(codcityMatch.authenticateReport({
    headers: {},
    rawBody: huge,
    env,
    now: NOW
  }).status, 400);

  const withXp = signedRequest(alpha.privateKey, reportBody({ xp: 100 }));
  assert.equal(codcityMatch.authenticateReport({ ...withXp, env, now: NOW }).status, 400);

  const otherServer = signedRequest(alpha.privateKey, reportBody({ server: 'bravo' }));
  assert.equal(codcityMatch.authenticateReport({ ...otherServer, env, now: NOW }).status, 400);

  const stale = signedRequest(alpha.privateKey, reportBody({
    started_at: new Date(NOW - 70 * 60 * 1000).toISOString(),
    ended_at: new Date(NOW - 61 * 60 * 1000).toISOString()
  }));
  assert.match(codcityMatch.authenticateReport({ ...stale, env, now: NOW }).error, /played-at/);
  const future = signedRequest(alpha.privateKey, reportBody({
    ended_at: new Date(NOW + 6 * 60 * 1000).toISOString(),
    started_at: new Date(NOW).toISOString()
  }));
  assert.equal(codcityMatch.authenticateReport({ ...future, env, now: NOW }).status, 400);
});

test('training, bot fill, and ineligible reports return 422 and zero XP', () => {
  const alpha = keyPair();
  const env = envFor(`alpha:2026-10=${alpha.b64}`);
  for (const patch of [{ training: true }, { bot_fill: true }, { eligible: false }]) {
    const request = signedRequest(alpha.privateKey, reportBody(patch));
    const verdict = codcityMatch.authenticateReport({ ...request, env, now: NOW });
    assert.equal(verdict.status, 422);
    assert.equal(verdict.awards[0].xp, 0);
    assert.equal(verdict.awards[0].link_id, LINK_A);
  }
});

test('XP is kills, headshots, rounds, and the win or loss bonus, then the duration cap', () => {
  const report = reportBody();
  const player = report.players[0];
  assert.equal(codcityMatch.xpForPlayer(report, player), 2 * 50 + 10 + 500);
  assert.equal(codcityMatch.xpForPlayer({ ...report, mode: 'ffa' }, player), 610);
  assert.equal(codcityMatch.xpForPlayer(
    { ...report, mode: 'sd', completed_rounds: 3 },
    { ...player, result: 'loss', kills: 2, headshots: 1 }
  ), 2 * 10 + 10 + 300 + 100);
  assert.equal(codcityMatch.xpForPlayer(
    { ...report, mode: 'zombies', completed_rounds: 1 },
    { ...player, result: 'completed', kills: 2, headshots: 1 }
  ), 2 * 10 + 10 + 100);
  assert.equal(codcityMatch.matchXpCap(10), 80);
  assert.equal(codcityMatch.matchXpCap(1000), 2500);
  assert.equal(Math.min(codcityMatch.xpForPlayer(report, { ...player, kills: 100, headshots: 10 }), codcityMatch.matchXpCap(10)), 80);

  const alpha = keyPair();
  const env = envFor(`alpha:2026-10=${alpha.b64}`);
  const completed = reportBody({
    mode: 'zombies',
    winner: null,
    completed_rounds: 1,
    players: [{ ...player, result: 'completed', kills: 2, headshots: 1 }]
  });
  const accepted = codcityMatch.authenticateReport({ ...signedRequest(alpha.privateKey, completed), env, now: NOW });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.report.players[0].result, 'completed');
  assert.equal(codcityMatch.xpForPlayer(accepted.report, accepted.report.players[0]), 130);

  const check = (patch) => codcityMatch.authenticateReport({
    ...signedRequest(alpha.privateKey, reportBody(patch)),
    env,
    now: NOW
  });
  assert.equal(check({ winner: 1 }).ok, true);
  assert.equal(check({ winner: 'draw' }).report.winner, 'draw');
  assert.equal(check({ winner: LINK_A }).report.winner, LINK_A);
  assert.equal(check({ winner: null }).report.winner, null);
  for (const winner of ['allies', 2, '0', LINK_B]) {
    assert.equal(check({ winner }).status, 400);
  }
  assert.equal(check({ xp: 1 }).status, 400);
  assert.equal(check({ extra: true }).status, 400);
  assert.equal(check({
    players: [{ ...reportBody().players[0], bonus: 1 }]
  }).status, 400);
  assert.equal(check({
    players: [{ ...reportBody().players[0], result: 'abandoned' }]
  }).status, 400);
});

test('one match still cannot jump more than three levels or pass rank 40', () => {
  assert.equal(codcityItems.MAX_LEVELS_PER_MATCH, 3);
  const capped = codcityItems.applyMatchXp(0, { xp: 50000, result: 'win' });
  assert.ok(capped.toLevel - capped.fromLevel <= 3);
  assert.equal(capped.gained, 2500);
  const top = codcityItems.applyMatchXp(100000000, { xp: 2500, result: 'win' });
  assert.equal(top.gained, 0);
  assert.equal(top.toLevel, 40);
});

function scriptedDb(steps) {
  const queries = [];
  return {
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT)/i.test(sql.trim())) return { rows: [] };
      const step = steps.shift();
      if (!step) throw new Error(`unexpected query: ${sql}`);
      if (step.match && !step.match.test(sql)) throw new Error(`expected ${step.match} in ${sql}`);
      if (step.error) throw step.error;
      return step.result || { rows: [] };
    }
  };
}

test('a replayed nonce returns 409 material and does not award', async () => {
  const db = scriptedDb([
    { match: /INSERT INTO codcity_match_report_nonces/, result: { rows: [] } }
  ]);
  const result = await codcityMatch.recordMatchReport(db, {
    keyId: 'alpha:2026-10',
    nonce: 'nonce-value-aaaaaaaaaa',
    signedAt: 1700000000,
    report: reportBody(),
    grantLevel: () => { throw new Error('should not award'); }
  });
  assert.equal(result.replay, true);
  assert.deepEqual(db.queries[0].params, ['alpha:2026-10', 'nonce-value-aaaaaaaaaa', 1700000000]);
  assert.match(db.queries[0].sql, /interval '120 seconds'/);
});

test('the award locks the account, caps the UTC day on awarded_at, and stores the granted XP', async () => {
  let granted = null;
  const db = scriptedDb([
    { match: /INSERT INTO codcity_match_report_nonces/, result: { rows: [{ key_id: 'alpha:2026-10' }] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '76561198000000000', privacy: {}, linked: true, player_banned: false, deleted: false }] } },
    { match: /pg_advisory_xact_lock\(hashtext/, result: { rows: [{}] } },
    { match: /FROM codcity_bans/, result: { rows: [] } },
    { match: /core\.global_bans/, result: { rows: [{ banned: false }] } },
    { match: /FROM codcity_match_awards WHERE account_id/, result: { rows: [] } },
    { match: /SUM\(xp\)/, result: { rows: [{ awarded: 49000 }] } },
    { match: /INSERT INTO codcity_match_awards/, result: { rows: [{}] } },
    { match: /INSERT INTO codcity_matches/, result: { rows: [{}] } },
    { match: /FROM codcity_progress/, result: { rows: [{ xp: 610, prestige: 1, prestige_xp: 0 }] } },
    { match: /SUM\(kills\)/, result: { rows: [{ matches: 1, kills: 2, deaths: 1, headshots: 1 }] } }
  ]);
  const report = { ...reportBody(), players: reportBody().players };
  const result = await codcityMatch.recordMatchReport(db, {
    keyId: 'alpha:2026-10',
    nonce: 'nonce-value-aaaaaaaaaa',
    signedAt: Math.floor(NOW / 1000),
    report,
    grantLevel: async (_db, accountId, match) => {
      granted = { accountId, match };
      return { gained: Math.min(match.xp, 610), drops: [], weapons_unlocked: [] };
    }
  });
  assert.equal(result.replay, false);
  assert.equal(granted.match.xp, 610);
  assert.equal(result.awards[0].xp, 610);
  assert.equal(result.awards[0].duplicate, false);
  assert.equal(result.awards[0].progress.level, codcityItems.progressPayload(610).level);
  assert.equal(result.awards[0].progress.kills, 2);
  const banCheck = db.queries.find(query => query.sql.includes('FROM codcity_bans'));
  assert.match(banCheck.sql, /scope = 'all'/);
  assert.match(banCheck.sql, /scope = 'server'/);
  assert.deepEqual(banCheck.params, ['76561198000000000', 'alpha']);
  const ledger = db.queries.find(query => query.sql.includes('INSERT INTO codcity_match_awards'));
  assert.equal(ledger.params[2], 610);
  assert.equal(ledger.params[3], 2);
  assert.match(db.queries.map(query => query.sql).join('\n'), /awarded_at >= \(date_trunc\('day'/);
  const history = db.queries.find(query => query.sql.includes('INSERT INTO codcity_matches'));
  assert.match(history.sql, /LEAST\(\$11::timestamptz, now\(\)\)/);
});

test('a repeated account and match is a duplicate worth zero XP', async () => {
  const db = scriptedDb([
    { match: /INSERT INTO codcity_match_report_nonces/, result: { rows: [{ key_id: 'alpha:2026-10' }] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '76561198000000000', privacy: {}, linked: true, player_banned: false, deleted: false }] } },
    { match: /pg_advisory_xact_lock\(hashtext/, result: { rows: [{}] } },
    { match: /FROM codcity_bans/, result: { rows: [] } },
    { match: /core\.global_bans/, result: { rows: [{ banned: false }] } },
    { match: /FROM codcity_match_awards WHERE account_id/, result: { rows: [{ '?': 1 }] } },
    { match: /FROM codcity_progress/, result: { rows: [{ xp: 610, prestige: 0, prestige_xp: 0 }] } },
    { match: /SUM\(kills\)/, result: { rows: [{ matches: 1, kills: 2, deaths: 1, headshots: 1 }] } }
  ]);
  const result = await codcityMatch.recordMatchReport(db, {
    keyId: 'alpha:2026-10',
    nonce: 'nonce-value-bbbbbbbbbb',
    signedAt: Math.floor(NOW / 1000),
    report: reportBody(),
    grantLevel: () => { throw new Error('duplicate must not grant'); }
  });
  assert.equal(result.awards[0].duplicate, true);
  assert.equal(result.awards[0].xp, 0);
  assert.equal(result.replay, false);
  assert.equal(result.followUps.length, 0);
});

test('cod.city match reports take a 22-43 char nonce, a completed result, and a roster FFA winner', () => {
  const alpha = keyPair();
  const env = envFor(`alpha:2026-10=${alpha.b64}`);
  const accept = (nonce, patch = {}) => codcityMatch.authenticateReport({
    ...signedRequest(alpha.privateKey, reportBody(patch), { nonce }),
    env,
    now: NOW
  });
  assert.equal(accept('a'.repeat(22)).ok, true);
  assert.equal(accept('a'.repeat(43)).ok, true);
  assert.equal(accept('a'.repeat(21)).status, 401);
  assert.equal(accept('a'.repeat(44)).status, 401);
  assert.equal(accept('a'.repeat(22), {
    mode: 'zombies',
    winner: null,
    players: [{ ...reportBody().players[0], result: 'completed' }]
  }).report.players[0].result, 'completed');
  const ffa = accept('b'.repeat(22), { mode: 'ffa', winner: LINK_A });
  assert.equal(ffa.ok, true);
  assert.equal(ffa.report.winner, LINK_A);
  assert.equal(accept('c'.repeat(22), { mode: 'ffa', winner: LINK_B }).status, 400);
  assert.equal(accept('d'.repeat(22), { xp: 50 }).status, 400);
  assert.equal(accept('e'.repeat(22), { note: 'extra' }).status, 400);
  assert.equal(codcityMatch.DAILY_XP_CAP, 50000);
  assert.equal(codcityMatch.matchXpCap(10), 80);
  assert.equal(codcityMatch.matchXpCap(1000), 2500);
});

test('a dedicated match report may omit score and rounds and send team as 0 or 1', () => {
  // mobs2r/cod.city@5b3598f is not readable from this checkout. This is the
  // matchReportFromDedicated() body that review says that commit sends:
  // completed_rounds null, team integers, and no score field.
  const dedicated = {
    v: 1,
    server: 'alpha',
    match_id: 'ded-5b3598f',
    authority: 'dedicated',
    eligible: true,
    training: false,
    bot_fill: false,
    mode: 'tdm',
    map: 'mp_dome',
    started_at: new Date(NOW - 12 * 60 * 1000).toISOString(),
    ended_at: new Date(NOW - 2 * 60 * 1000).toISOString(),
    duration_seconds: 600,
    completed_rounds: null,
    winner: 0,
    players: [
      {
        link_id: LINK_A,
        team: 0,
        result: 'win',
        kills: 12,
        deaths: 8,
        headshots: 3
      },
      {
        link_id: LINK_B,
        team: 1,
        result: 'loss',
        kills: 8,
        deaths: 12,
        headshots: 1
      }
    ]
  };
  const alpha = keyPair();
  const env = envFor(`alpha:2026-10=${alpha.b64}`);
  const accepted = codcityMatch.authenticateReport({
    ...signedRequest(alpha.privateKey, dedicated, { nonce: 'd'.repeat(22) }),
    env,
    now: NOW
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.report.completed_rounds, 0);
  assert.equal(accepted.report.players[0].team, '0');
  assert.equal(accepted.report.players[1].team, '1');
  assert.equal(accepted.report.players[0].score, 0);
  assert.equal(accepted.report.players[1].score, 0);
  assert.equal(codcityMatch.xpForPlayer(accepted.report, accepted.report.players[0]), 12 * 50 + 30 + 500);

  const omitted = reportBody();
  delete omitted.completed_rounds;
  delete omitted.players[0].kills;
  delete omitted.players[0].deaths;
  delete omitted.players[0].headshots;
  delete omitted.players[0].score;
  const sparse = codcityMatch.authenticateReport({
    ...signedRequest(alpha.privateKey, omitted, { nonce: 'e'.repeat(22) }),
    env,
    now: NOW
  });
  assert.equal(sparse.ok, true);
  assert.equal(sparse.report.completed_rounds, 0);
  assert.deepEqual(
    [sparse.report.players[0].kills, sparse.report.players[0].deaths, sparse.report.players[0].headshots, sparse.report.players[0].score],
    [0, 0, 0, 0]
  );
  assert.equal(codcityMatch.xpForPlayer(sparse.report, sparse.report.players[0]), 500);

  const reject = (patch) => codcityMatch.authenticateReport({
    ...signedRequest(alpha.privateKey, reportBody(patch), { nonce: 'f'.repeat(22) }),
    env,
    now: NOW
  });
  assert.equal(reject({ completed_rounds: -1 }).status, 400);
  assert.equal(reject({ players: [{ ...reportBody().players[0], team: 2 }] }).status, 400);
  assert.equal(reject({ players: [{ ...reportBody().players[0], kills: null, headshots: null, score: null }] }).ok, true);
});

test('eligibility covers a global ban and a persisted Cod.City ban', async () => {
  const linked = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, player_banned: false, deleted: false }] } },
    { match: /FROM codcity_bans/, result: { rows: [{}] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } }
  ]);
  const codcityBan = await codcityMatch.eligibility(linked, LINK_A);
  assert.deepEqual(codcityBan, { linked: true, banned: true, account_id: '765' });
  assert.equal(linked.queries.find(query => query.sql.includes('FROM codcity_bans')).params[1], null);
  assert.match(linked.queries.map(query => query.sql).join('\n'), /scope = 'all'/);
  assert.match(linked.queries.map(query => query.sql).join('\n'), /scope = 'server'/);

  const serverBan = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, player_banned: false, deleted: false }] } },
    { match: /FROM codcity_bans/, result: { rows: [{}] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } }
  ]);
  assert.equal((await codcityMatch.eligibility(serverBan, LINK_A, { server: 'alpha' })).banned, true);
  assert.equal(serverBan.queries.find(query => query.sql.includes('FROM codcity_bans')).params[1], 'alpha');

  const globalBan = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, player_banned: false, deleted: false }] } },
    { match: /FROM codcity_bans/, result: { rows: [] } },
    { match: /core\.global_bans/, result: { rows: [{ banned: true }] } }
  ]);
  assert.equal((await codcityMatch.eligibility(globalBan, LINK_B)).banned, true);

  const missing = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.eligibility(missing, LINK_A), { linked: false, banned: false, account_id: null });

  const unlinkedSteam = '76561199041513241';
  const unlinked = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: unlinkedSteam, linked: false, player_banned: true, deleted: false }] } }
  ]);
  const unlinkedResult = await codcityMatch.eligibility(unlinked, LINK_A);
  assert.deepEqual(unlinkedResult, { linked: false, banned: false, account_id: null });
  assert.equal(JSON.stringify(unlinkedResult).includes(unlinkedSteam), false);
  assert.equal(unlinked.queries.length, 1);

  const missingTable = Object.assign(new Error('relation "codcity_bans" does not exist'), { code: '42P01' });
  const beforeMigration = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, player_banned: false, deleted: false }] } },
    { match: /FROM codcity_bans/, error: missingTable },
    { match: /core\.global_bans/, result: { rows: [{ banned: false }] } }
  ]);
  assert.deepEqual(await codcityMatch.eligibility(beforeMigration, LINK_A), {
    linked: true,
    banned: false,
    account_id: '765'
  });

  const probe = '00000000-0000-4000-8000-000000000000';
  const probeDb = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [] } }
  ]);
  const probeResult = await codcityMatch.eligibility(probeDb, probe);
  assert.deepEqual(probeResult, {
    linked: false,
    banned: false,
    account_id: null
  });
  assert.equal(typeof probeResult.banned, 'boolean');
  assert.equal(probeDb.queries[0].params[0], probe);
});

test('a stored Cod.City ban does not block the Omerta owner, and a role error does not exempt', async () => {
  const ownerSteam = '76561198000000000';
  function ownerRole(sql) {
    assert.match(sql, /core\.has_role\('omerta', \$1::text, 'owner'\)/);
    assert.doesNotMatch(sql, /'admin'/);
  }

  const ownerEligible = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: ownerSteam, linked: true, player_banned: false, deleted: false }] } },
    { match: /FROM codcity_bans/, result: { rows: [{}] } },
    { match: /core\.has_role/, result: { rows: [{ owner: true }] } },
    { match: /core\.global_bans/, result: { rows: [{ banned: false }] } }
  ]);
  assert.deepEqual(await codcityMatch.eligibility(ownerEligible, LINK_A), {
    linked: true,
    banned: false,
    account_id: ownerSteam
  });
  const ownerRoleQuery = ownerEligible.queries.find(query => query.sql.includes('core.has_role'));
  ownerRole(ownerRoleQuery.sql);
  assert.equal(ownerRoleQuery.params[0], ownerSteam);
  assert.equal(ownerEligible.queries.some(query => query.sql.includes('core.global_bans')), true);

  const normalEligible = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, player_banned: false, deleted: false }] } },
    { match: /FROM codcity_bans/, result: { rows: [{}] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } }
  ]);
  assert.deepEqual(await codcityMatch.eligibility(normalEligible, LINK_B), {
    linked: true,
    banned: true,
    account_id: '766'
  });
  assert.equal(normalEligible.queries.some(query => query.sql.includes('core.global_bans')), false);

  const brokenEligible = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: ownerSteam, linked: true, player_banned: false, deleted: false }] } },
    { match: /FROM codcity_bans/, result: { rows: [{}] } },
    { match: /core\.has_role/, error: new Error('permission denied for function has_role') }
  ]);
  assert.deepEqual(await codcityMatch.eligibility(brokenEligible, LINK_A), {
    linked: true,
    banned: true,
    account_id: ownerSteam
  });
  assert.equal(brokenEligible.queries.some(query => query.sql.includes('core.global_bans')), false);

  const report = () => ({
    ...reportBody(),
    match_id: 'owner-ban',
    players: reportBody().players
  });
  const awarded = (db) => db.queries.some(query => query.sql.includes('INSERT INTO codcity_match_awards'));

  const ownerXp = scriptedDb([
    { match: /INSERT INTO codcity_match_report_nonces/, result: { rows: [{ key_id: 'alpha:2026-10' }] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: ownerSteam, privacy: {}, linked: true, player_banned: false, deleted: false }] } },
    { match: /pg_advisory_xact_lock\(hashtext/, result: { rows: [{}] } },
    { match: /FROM codcity_bans/, result: { rows: [{}] } },
    { match: /core\.has_role/, result: { rows: [{ owner: true }] } },
    { match: /core\.global_bans/, result: { rows: [{ banned: false }] } },
    { match: /FROM codcity_match_awards WHERE account_id/, result: { rows: [] } },
    { match: /SUM\(xp\)/, result: { rows: [{ awarded: 0 }] } },
    { match: /INSERT INTO codcity_match_awards/, result: { rows: [{}] } },
    { match: /INSERT INTO codcity_matches/, result: { rows: [{}] } },
    { match: /FROM codcity_progress/, result: { rows: [{ xp: 610, prestige: 0, prestige_xp: 0 }] } },
    { match: /SUM\(kills\)/, result: { rows: [{ matches: 1, kills: 2, deaths: 1, headshots: 1 }] } }
  ]);
  let granted = false;
  const ownerAward = await codcityMatch.recordMatchReport(ownerXp, {
    keyId: 'alpha:2026-10',
    nonce: 'nonce-value-ownerban01',
    signedAt: Math.floor(NOW / 1000),
    report: report(),
    grantLevel: async () => {
      granted = true;
      return { gained: 610, drops: [], weapons_unlocked: [] };
    }
  });
  assert.equal(granted, true);
  assert.equal(ownerAward.awards[0].xp, 610);
  assert.equal(awarded(ownerXp), true);
  const xpRole = ownerXp.queries.find(query => query.sql.includes('core.has_role'));
  ownerRole(xpRole.sql);
  assert.equal(xpRole.params[0], ownerSteam);

  const normalXp = scriptedDb([
    { match: /INSERT INTO codcity_match_report_nonces/, result: { rows: [{ key_id: 'alpha:2026-10' }] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', privacy: {}, linked: true, player_banned: false, deleted: false }] } },
    { match: /pg_advisory_xact_lock\(hashtext/, result: { rows: [{}] } },
    { match: /FROM codcity_bans/, result: { rows: [{}] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } }
  ]);
  const normalAward = await codcityMatch.recordMatchReport(normalXp, {
    keyId: 'alpha:2026-10',
    nonce: 'nonce-value-normalban1',
    signedAt: Math.floor(NOW / 1000),
    report: report(),
    grantLevel: () => { throw new Error('a normal ban must not award'); }
  });
  assert.equal(normalAward.awards[0].xp, 0);
  assert.equal(normalAward.awards[0].progress, null);
  assert.equal(awarded(normalXp), false);

  const brokenXp = scriptedDb([
    { match: /INSERT INTO codcity_match_report_nonces/, result: { rows: [{ key_id: 'alpha:2026-10' }] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: ownerSteam, privacy: {}, linked: true, player_banned: false, deleted: false }] } },
    { match: /pg_advisory_xact_lock\(hashtext/, result: { rows: [{}] } },
    { match: /FROM codcity_bans/, result: { rows: [{}] } },
    { match: /core\.has_role/, error: new Error('permission denied for function has_role') }
  ]);
  const brokenAward = await codcityMatch.recordMatchReport(brokenXp, {
    keyId: 'alpha:2026-10',
    nonce: 'nonce-value-brokenban1',
    signedAt: Math.floor(NOW / 1000),
    report: report(),
    grantLevel: () => { throw new Error('a failed owner lookup must not award'); }
  });
  assert.equal(brokenAward.awards[0].xp, 0);
  assert.equal(brokenAward.awards[0].progress, null);
  assert.equal(awarded(brokenXp), false);

  const readme = fs.readFileSync(path.join(__dirname, 'integrations/README.md'), 'utf8');
  assert.match(readme, /codcity_bans` row is ignored when `core\.has_role\('omerta', steam id, 'owner'\)` is true/);
  assert.match(readme, /If that owner lookup errors, the row still counts/);
});

test('age reports only the adult boolean and the verification time', async () => {
  const checked = new Date('2026-10-01T00:00:00.000Z');
  const adult = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, deleted: false }] } },
    { match: /FROM age_verifications/, result: { rows: [{ verified_at: checked }] } }
  ]);
  const seen = [];
  assert.deepEqual(await codcityMatch.ageForLink(adult, LINK_A, async (accountId) => {
    seen.push(accountId);
    return true;
  }), { adult: true, checked_at: '2026-10-01T00:00:00.000Z' });
  assert.deepEqual(seen, ['765']);
  assert.equal(adult.queries.some(query => /SAVEPOINT/i.test(query.sql)), false);
  const ageSql = adult.queries.map(query => query.sql).join('\n');
  assert.match(ageSql, /status = 'approved'/);
  assert.match(ageSql, /age_threshold >= 18/);
  assert.match(ageSql, /SELECT verified_at/);
  assert.doesNotMatch(ageSql, /birthdate|username|provider|metadata/);

  const attested = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, deleted: false }] } },
    { match: /FROM age_verifications/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.ageForLink(attested, LINK_A, async () => true), {
    adult: true,
    checked_at: null
  });

  let asked = false;
  const unlinked = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: false, deleted: false }] } }
  ]);
  assert.deepEqual(await codcityMatch.ageForLink(unlinked, LINK_B, async () => { asked = true; return true; }), {
    adult: false,
    checked_at: null
  });
  assert.equal(asked, false);

  const missing = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.ageForLink(missing, '00000000-0000-4000-8000-000000000000', async () => true), {
    adult: false,
    checked_at: null
  });
  assert.deepEqual(await codcityMatch.ageForLink(scriptedDb([]), 'not-a-link', async () => true), {
    adult: false,
    checked_at: null
  });
  const minor = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, deleted: false }] } }
  ]);
  assert.deepEqual(await codcityMatch.ageForLink(minor, LINK_A, async () => false), {
    adult: false,
    checked_at: null
  });
  assert.equal(minor.queries.some(query => query.sql.includes('age_verifications')), false);
  assert.deepEqual(await codcityMatch.ageForLink(scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, deleted: false }] } }
  ]), LINK_A, async () => { throw new Error('age lookup failed'); }), {
    adult: false,
    checked_at: null
  });
});

test('access role uses has_role owner or players.is_admin and fails closed', async () => {
  const access = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '76561199041513241', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: true }] } }
  ]);
  assert.deepEqual(await codcityMatch.accessForLink(access, LINK_A), { allowed: true, role: 'owner' });
  const roleSql = access.queries.map(query => query.sql).join('\n');
  assert.match(roleSql, /core\.has_role\('omerta', \$1::text, 'owner'\)/);
  assert.match(roleSql, /l\.linked_at IS NOT NULL AND l\.unlinked_at IS NULL/);
  assert.match(roleSql, /p\.is_admin IS TRUE AND p\.deleted_at IS NULL/);
  assert.equal(access.queries.find(query => query.sql.includes('core.has_role')).params[0], '76561199041513241');
  assert.doesNotMatch(roleSql, /has_role\([\s\S]*'admin'|account_roles|is_staff|accessRole/);

  const admin = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, local_admin: true }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } }
  ]);
  assert.deepEqual(await codcityMatch.accessForLink(admin, LINK_B), { allowed: true, role: 'admin' });

  const deletedAdmin = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } }
  ]);
  assert.deepEqual(await codcityMatch.accessForLink(deletedAdmin, LINK_A), { allowed: false, role: null });

  const unlinked = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: false, local_admin: true }] } }
  ]);
  assert.deepEqual(await codcityMatch.accessForLink(unlinked, LINK_A), { allowed: false, role: null });
  assert.equal(unlinked.queries.some(query => query.sql.includes('core.has_role')), false);

  const denied = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.accessForLink(denied, LINK_B), { allowed: false, role: null });

  const broken = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, local_admin: true }] } },
    { match: /core\.has_role/, error: new Error('permission denied for function has_role') }
  ]);
  assert.deepEqual(await codcityMatch.accessForLink(broken, LINK_A), { allowed: false, role: null });
  assert.deepEqual(await codcityMatch.accessForLink(scriptedDb([]), 'not-a-link'), { allowed: false, role: null });

  const EVENT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const ban = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] } },
    { match: /INSERT INTO codcity_bans/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  const banned = await codcityMatch.recordBan(ban, {
    event_id: EVENT,
    actor_link_id: null,
    target_link_id: LINK_A,
    server: 'alpha',
    scope: 'server',
    reason_id: 'cheating',
    reason: 'aimbot',
    duration_seconds: 3600,
    created_at: '1999-01-01T00:00:00.000Z'
  });
  assert.deepEqual(banned, { ok: true, duplicate: false });
  const banCall = ban.queries.find(query => query.sql.includes("core.audit('codcity'"));
  assert.match(banCall.sql, /core\.audit\('codcity', \$1::uuid, 'ban', \$2::uuid/);
  assert.equal(banCall.params[0], null);
  assert.equal(banCall.params[1], 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.match(ban.queries.find(query => query.sql.includes('INSERT INTO codcity_bans')).sql, /now\(\)/);
  assert.equal(JSON.parse(banCall.params[2]).duration_seconds, 3600);
  assert.equal(JSON.parse(banCall.params[2]).created_at, undefined);

  const again = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [{ '?': 1 }] } }
  ]);
  assert.deepEqual(await codcityMatch.recordBan(again, {
    event_id: EVENT,
    actor_link_id: null,
    target_link_id: LINK_A,
    server: 'alpha',
    scope: 'server',
    reason_id: 'cheating',
    reason: 'aimbot',
    duration_seconds: 60
  }), { ok: true, duplicate: true });
  assert.equal(again.queries.length, 1);

  const raced = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /core\.product_accounts/, result: { rows: [] } },
    { match: /INSERT INTO codcity_bans/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.recordBan(raced, {
    event_id: EVENT,
    actor_link_id: null,
    target_link_id: LINK_B,
    server: 'alpha',
    scope: 'server',
    reason_id: 'griefing',
    reason: 'team damage',
    duration_seconds: 3600
  }), { ok: true, duplicate: true });

  const withActor = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'b306bd00-43e4-46a2-a6b2-919b192f6145' }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] } },
    { match: /INSERT INTO codcity_bans/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  await codcityMatch.recordBan(withActor, {
    event_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    actor_link_id: LINK_A,
    target_link_id: LINK_B,
    server: 'alpha',
    scope: 'server',
    reason_id: 'cheating',
    reason: 'aimbot',
    duration_seconds: 120
  });
  const actorCall = withActor.queries.find(query => query.sql.includes("core.audit('codcity'"));
  assert.equal(actorCall.params[0], 'b306bd00-43e4-46a2-a6b2-919b192f6145');
  assert.equal(actorCall.params[1], 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  const banInsert = withActor.queries.find(query => query.sql.includes('INSERT INTO codcity_bans'));
  assert.match(banInsert.sql, /actor_illicit_id/);
  assert.doesNotMatch(withActor.queries.map(query => query.sql).join('\n'), /global_bans/);
  assert.deepEqual(banInsert.params.slice(1, 4), ['765', 'b306bd00-43e4-46a2-a6b2-919b192f6145', '766']);

  await assert.rejects(
    () => codcityMatch.recordBan(scriptedDb([
      { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } }
    ]), {
      event_id: EVENT,
      target_link_id: LINK_A,
      server: 'alpha',
      scope: 'all',
      reason_id: 'Not-A-Reason',
      reason: 'nope',
      duration_seconds: null
    }),
    err => err.statusCode === 400
  );

  await assert.rejects(
    () => codcityMatch.recordBan(scriptedDb([
      { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } }
    ]), {
      event_id: EVENT,
      actor_link_id: null,
      target_link_id: LINK_A,
      server: 'alpha',
      scope: 'all',
      reason_id: 'cheating',
      reason: 'aimbot',
      duration_seconds: null
    }),
    banResponse(403, {
      error: 'A permanent Cod.City ban requires an owner or admin',
      code: 'permanent_requires_staff'
    })
  );

  await assert.rejects(
    () => codcityMatch.recordBan(scriptedDb([
      { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } }
    ]), {
      event_id: EVENT,
      actor_link_id: LINK_A,
      target_link_id: LINK_B,
      server: 'alpha',
      scope: 'all',
      reason_id: 'cheating',
      reason: 'aimbot',
      duration_seconds: codcityMatch.MAX_BAN_SECONDS + 1
    }),
    err => err.statusCode === 400 && err.code === undefined && !('code' in codcityMatch.banErrorBody(err))
  );

  const permanent = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: true }] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'b306bd00-43e4-46a2-a6b2-919b192f6145' }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] } },
    { match: /INSERT INTO codcity_bans/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.recordBan(permanent, {
    event_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    actor_link_id: LINK_A,
    target_link_id: LINK_B,
    server: 'alpha',
    scope: 'all',
    reason_id: 'cheating',
    reason: 'aimbot',
    duration_seconds: null
  }), { ok: true, duplicate: false });
  const permanentInsert = permanent.queries.find(query => query.sql.includes('INSERT INTO codcity_bans'));
  assert.equal(permanentInsert.params[2], 'b306bd00-43e4-46a2-a6b2-919b192f6145');
  assert.equal(permanentInsert.params[8], null);
  assert.doesNotMatch(permanent.queries.map(query => query.sql).join('\n'), /INSERT INTO core\.global_bans|core\.global_bans/);

  await assert.rejects(
    () => codcityMatch.recordBan(scriptedDb([
      { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } }
    ]), {
      event_id: EVENT,
      actor_link_id: null,
      target_link_id: LINK_A,
      server: 'alpha',
      scope: 'all',
      reason_id: 'cheating',
      reason: 'aimbot',
      duration_seconds: 900
    }),
    err => banResponse(403, {
      error: 'A Cod.City ban for every server requires an owner or admin',
      code: 'all_scope_requires_staff'
    })(err) && !/409/.test(String(err.statusCode))
  );

  const everyServer = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, local_admin: true }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'b306bd00-43e4-46a2-a6b2-919b192f6145' }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] } },
    { match: /INSERT INTO codcity_bans/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.recordBan(everyServer, {
    event_id: '12121212-1212-4121-8121-121212121212',
    actor_link_id: LINK_A,
    target_link_id: LINK_B,
    server: 'alpha',
    scope: 'all',
    reason_id: 'cheating',
    reason: 'aimbot',
    duration_seconds: 900
  }), { ok: true, duplicate: false });
  assert.equal(everyServer.queries.find(query => query.sql.includes('INSERT INTO codcity_bans')).params[5], 'all');

  await assert.rejects(
    () => codcityMatch.recordBan(scriptedDb([
      { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
      { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, local_admin: true }] } },
      { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
      { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: true }] } },
      { match: /core\.has_role/, result: { rows: [{ owner: false }] } }
    ]), {
      event_id: '13131313-1313-4131-8131-131313131313',
      actor_link_id: LINK_A,
      target_link_id: LINK_B,
      server: 'alpha',
      scope: 'server',
      reason_id: 'cheating',
      reason: 'aimbot',
      duration_seconds: 900
    }),
    banResponse(403, {
      error: 'Only an owner can ban an owner or admin',
      code: 'protected_target'
    })
  );

  const ownerBansAdmin = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: true }] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: true }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'b306bd00-43e4-46a2-a6b2-919b192f6145' }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] } },
    { match: /INSERT INTO codcity_bans/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  assert.equal((await codcityMatch.recordBan(ownerBansAdmin, {
    event_id: '14141414-1414-4141-8141-141414141414',
    actor_link_id: LINK_A,
    target_link_id: LINK_B,
    server: 'alpha',
    scope: 'server',
    reason_id: 'cheating',
    reason: 'aimbot',
    duration_seconds: 900
  })).ok, true);

  await assert.rejects(
    () => codcityMatch.recordBan(scriptedDb([
      { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
      { match: /FROM codcity_links/, result: { rows: [] } }
    ]), {
      event_id: '15151515-1515-4151-8151-151515151515',
      actor_link_id: null,
      target_link_id: LINK_A,
      server: 'alpha',
      scope: 'server',
      reason_id: 'cheating',
      reason: 'aimbot',
      duration_seconds: 900
    }),
    banResponse(422, {
      error: 'This Cod.City link is no longer active',
      code: 'stale_target'
    })
  );

  const staleActor = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] } },
    { match: /INSERT INTO codcity_bans/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.recordBan(staleActor, {
    event_id: '16161616-1616-4161-8161-161616161616',
    actor_link_id: LINK_A,
    target_link_id: LINK_B,
    server: 'alpha',
    scope: 'server',
    reason_id: 'cheating',
    reason: 'aimbot',
    duration_seconds: 900
  }), { ok: true, duplicate: false });
  assert.equal(staleActor.queries.find(query => query.sql.includes('INSERT INTO codcity_bans')).params[1], null);
  assert.equal(staleActor.queries.find(query => query.sql.includes("core.audit('codcity'")).params[0], null);
});

function banStored(db) {
  return db.queries.some(query => /INSERT INTO codcity_bans|core\.audit\(/.test(query.sql));
}

function banResponse(status, body) {
  return err => {
    assert.equal(err.statusCode, status);
    assert.deepEqual(codcityMatch.banErrorBody(err), body);
    return true;
  };
}

test('the Omerta owner cannot be banned and a failed role lookup stores nothing', async () => {
  const ownerTarget = {
    actor_link_id: LINK_A,
    target_link_id: LINK_B,
    server: 'alpha',
    reason_id: 'cheating',
    reason: 'aimbot',
    duration_seconds: 900
  };
  async function refuseOwner(scope, event) {
    const db = scriptedDb([
      { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
      { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: true, local_admin: false }] } },
      { match: /core\.has_role/, result: { rows: [{ owner: true }] } },
      { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: true }] } },
      { match: /core\.has_role/, result: { rows: [{ owner: true }] } }
    ]);
    await assert.rejects(
      () => codcityMatch.recordBan(db, { ...ownerTarget, event_id: event, scope }),
      banResponse(403, {
        error: 'The Omerta owner cannot be banned',
        code: 'owner_target'
      })
    );
    assert.equal(banStored(db), false);
    const targetRole = db.queries.filter(query => query.sql.includes('core.has_role')).at(-1);
    assert.match(targetRole.sql, /core\.has_role\('omerta', \$1::text, 'owner'\)/);
    assert.equal(targetRole.params[0], '766');
    assert.doesNotMatch(targetRole.sql, /'admin'/);
  }
  await refuseOwner('server', '17171717-1717-4171-8171-171717171717');
  await refuseOwner('all', '18181818-1818-4181-8181-181818181818');

  const nullActor = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: true }] } }
  ]);
  await assert.rejects(
    () => codcityMatch.recordBan(nullActor, {
      ...ownerTarget,
      event_id: '19191919-1919-4191-8191-191919191919',
      actor_link_id: null,
      scope: 'server'
    }),
    banResponse(403, {
      error: 'The Omerta owner cannot be banned',
      code: 'owner_target'
    })
  );
  assert.equal(banStored(nullActor), false);

  const broken = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, error: new Error('permission denied for function has_role') }
  ]);
  await assert.rejects(
    () => codcityMatch.recordBan(broken, {
      ...ownerTarget,
      event_id: '20202020-2020-4202-8202-202020202020',
      actor_link_id: null,
      scope: 'server'
    }),
    banResponse(503, {
      error: 'Could not record Cod.City ban',
      code: 'target_lookup_failed'
    })
  );
  assert.equal(banStored(broken), false);
  await assert.rejects(
    () => codcityMatch.recordBan(scriptedDb([
      { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
      { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
      { match: /core\.has_role/, error: new Error('permission denied for function has_role') }
    ]), {
      ...ownerTarget,
      event_id: '21212121-2121-4121-8121-212121212121',
      actor_link_id: null,
      scope: 'all',
      duration_seconds: null
    }),
    banResponse(403, {
      error: 'A permanent Cod.City ban requires an owner or admin',
      code: 'permanent_requires_staff'
    })
  );

  const normal = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] } },
    { match: /INSERT INTO codcity_bans/, result: { rows: [{ event_id: '22222222-2222-4222-8222-222222222222' }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.recordBan(normal, {
    ...ownerTarget,
    event_id: '22222222-2222-4222-8222-222222222222',
    actor_link_id: null,
    scope: 'server'
  }), { ok: true, duplicate: false });
  assert.equal(normal.queries.some(query => query.sql.includes('INSERT INTO codcity_bans')), true);

  const duplicate = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [{ '?': 1 }] } }
  ]);
  assert.deepEqual(await codcityMatch.recordBan(duplicate, {
    ...ownerTarget,
    event_id: '22222222-2222-4222-8222-222222222222',
    scope: 'all',
    duration_seconds: null
  }), { ok: true, duplicate: true });
  assert.equal(duplicate.queries.length, 1);
  assert.equal(duplicate.queries.some(query => query.sql.includes('core.has_role')), false);
  assert.equal(banStored(duplicate), false);

  assert.deepEqual(codcityMatch.banErrorBody(Object.assign(new Error('relation missing'), { code: '42P01' })), {
    error: 'Could not record Cod.City ban'
  });

  const readme = fs.readFileSync(path.join(__dirname, 'integrations/README.md'), 'utf8');
  assert.match(readme, /"code": "owner_target"/);
  assert.match(readme, /"code": "protected_target"/);
  assert.match(readme, /"code": "permanent_requires_staff"/);
  assert.match(readme, /"code": "all_scope_requires_staff"/);
  assert.match(readme, /"code": "target_lookup_failed"/);
  assert.match(readme, /"code": "stale_target"/);
  assert.match(readme, /failed target role lookup is 503/);
});

const ILLICIT = 'b306bd00-43e4-46a2-a6b2-919b192f6145';
const FORGED_ILLICIT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const STEAM = '76561198000000001';

function loadRequireCodcityKey(source, { secret, dbConnected }) {
  const start = source.indexOf('function requireCodcityKey');
  const end = source.indexOf('function requireCodcityMatchReport');
  assert.ok(start !== -1 && end > start);
  const body = source.slice(start, end);
  return new Function('crypto', 'CODCITY_API_SECRET', 'dbConnected', `${body}\nreturn requireCodcityKey;`)(
    crypto,
    secret,
    dbConnected
  );
}

function runGate(gate, req) {
  return new Promise((resolve) => {
    let statusCode = 200;
    const res = {
      status(code) { statusCode = code; return this; },
      json(value) { resolve({ status: statusCode, json: value, nexted: false }); return this; }
    };
    gate(req, res, () => resolve({ status: statusCode, json: null, nexted: true }));
  });
}

test('illicit id is the core account uuid for a live link and fails closed', async () => {
  const linked = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: STEAM, linked: true, deleted: false }] } },
    { match: /core\.active_illicit_id/, result: { rows: [{ illicit_id: ILLICIT.toUpperCase(), email: 'player@example.com', product_account_id: STEAM }] } }
  ]);
  const supplied = {
    params: { link: LINK_A, illicit_id: FORGED_ILLICIT },
    query: { illicit_id: FORGED_ILLICIT, link_id: LINK_B, account_id: '76561198999999999', steam_id: '76561198999999999' },
    body: { illicit_id: FORGED_ILLICIT, link_id: LINK_B, email: 'forged@example.com', steam_id: '76561198999999999' },
    headers: { 'x-illicit-id': FORGED_ILLICIT, cookie: 'session=browser' }
  };
  const hit = await codcityMatch.readIllicitId(supplied, linked);
  assert.deepEqual(hit, { illicit_id: ILLICIT });
  assert.deepEqual(Object.keys(hit), ['illicit_id']);
  const core = linked.queries.find(query => query.sql.includes('core.active_illicit_id'));
  assert.equal(core.params[0], STEAM);
  assert.match(core.sql, /SELECT core\.active_illicit_id\('omerta', \$1::text\)::text AS illicit_id/);
  assert.doesNotMatch(core.sql, /email|steam_id|username|FROM core\.accounts/);
  assert.equal(linked.queries.some(query => /SAVEPOINT/i.test(query.sql)), false);
  assert.equal(JSON.stringify(hit).includes(FORGED_ILLICIT), false);
  assert.equal(JSON.stringify(hit).includes(STEAM), false);
  assert.equal(JSON.stringify(hit).includes('player@example.com'), false);

  const unknown = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.illicitForLink(unknown, '00000000-0000-4000-8000-000000000000'), { illicit_id: null });
  assert.equal(unknown.queries.some(query => /core\.(product_accounts|active_illicit_id)/.test(query.sql)), false);

  const deletedPlayer = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: STEAM, linked: true, deleted: true }] } }
  ]);
  assert.deepEqual(await codcityMatch.illicitForLink(deletedPlayer, LINK_A), { illicit_id: null });
  assert.equal(deletedPlayer.queries.some(query => /core\.(product_accounts|active_illicit_id)/.test(query.sql)), false);

  const unlinked = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: STEAM, linked: false, deleted: false }] } }
  ]);
  assert.deepEqual(await codcityMatch.illicitForLink(unlinked, LINK_A), { illicit_id: null });
  assert.equal(unlinked.queries.some(query => /core\.(product_accounts|active_illicit_id)/.test(query.sql)), false);

  for (const status of ['suspended', 'deleted']) {
    const inactive = scriptedDb([
      { match: /FROM codcity_links/, result: { rows: [{ account_id: STEAM, linked: true, deleted: false }] } },
      { match: /core\.active_illicit_id/, result: { rows: [{ illicit_id: null }] } }
    ]);
    assert.deepEqual(await codcityMatch.illicitForLink(inactive, LINK_A), { illicit_id: null }, status);
    const lookup = inactive.queries.find(query => query.sql.includes('core.active_illicit_id'));
    assert.equal(lookup.params[0], STEAM);
    assert.equal(JSON.stringify({ illicit_id: null }).includes(ILLICIT), false);
  }

  const unmapped = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: STEAM, linked: true, deleted: false }] } },
    { match: /core\.active_illicit_id/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.illicitForLink(unmapped, LINK_A), { illicit_id: null });

  const broken = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: STEAM, linked: true, deleted: false }] } },
    { match: /core\.active_illicit_id/, error: new Error('permission denied for function active_illicit_id') }
  ]);
  assert.deepEqual(await codcityMatch.illicitForLink(broken, LINK_A), { illicit_id: null });
  assert.deepEqual(await codcityMatch.illicitForLink(scriptedDb([]), 'not-a-link'), { illicit_id: null });
  assert.deepEqual(await codcityMatch.readIllicitId({ params: {} }, scriptedDb([])), { illicit_id: null });
});

test('eligibility on the pool does not issue a savepoint', async () => {
  const steps = [
    { match: /FROM codcity_links/, result: { rows: [{ account_id: STEAM, linked: true, deleted: false, player_banned: false }] } },
    { match: /FROM codcity_bans/, result: { rows: [] } },
    { match: /core\.global_bans/, result: { rows: [{ banned: false }] } }
  ];
  const pool = scriptedDb(steps.map(step => ({ ...step })));
  await codcityMatch.eligibility(pool, LINK_A);
  assert.equal(pool.queries.some(query => /SAVEPOINT/i.test(query.sql)), false);

  const client = scriptedDb(steps.map(step => ({ ...step, result: step.result })));
  client.release = () => {};
  await codcityMatch.eligibility(client, LINK_A);
  assert.equal(client.queries.some(query => query.sql === 'SAVEPOINT codcity_global_ban'), true);
});

test('a transaction client still wraps the active illicit id lookup in a savepoint', async () => {
  const client = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: STEAM, linked: true, deleted: false }] } },
    { match: /core\.active_illicit_id/, result: { rows: [{ illicit_id: ILLICIT }] } }
  ]);
  client.release = () => {};
  assert.deepEqual(await codcityMatch.illicitForLink(client, LINK_A), { illicit_id: ILLICIT });
  assert.equal(client.queries.some(query => query.sql === 'SAVEPOINT codcity_active_illicit'), true);
  assert.equal(client.queries.some(query => query.sql === 'RELEASE SAVEPOINT codcity_active_illicit'), true);
});

test('active_illicit_id returns a uuid only when core.accounts.status is active', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261018200500_core_active_illicit_id.sql'), 'utf8');
  assert.match(sql, /psql -1 -v ON_ERROR_STOP=1/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION core\.active_illicit_id\(p_product text, p_account_id text\)/);
  assert.match(sql, /RETURNS uuid/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /SET search_path = ''/);
  assert.doesNotMatch(sql, /SET search_path = core/);
  assert.match(sql, /FROM core\.product_accounts pa/);
  assert.match(sql, /JOIN core\.accounts a ON a\.illicit_id = pa\.illicit_id/);
  assert.match(sql, /p_product = 'omerta'/);
  assert.match(sql, /pa\.product = 'omerta'/);
  assert.doesNotMatch(sql, /pa\.product = p_product/);
  assert.match(sql, /a\.status = 'active'/);
  assert.match(sql, /suspended/);
  assert.match(sql, /deleted/);
  assert.match(sql, /REVOKE ALL ON FUNCTION core\.active_illicit_id\(text, text\) FROM PUBLIC/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION core\.active_illicit_id\(text, text\) TO omerta_app/);
  assert.match(sql, /OWNER TO postgres/);
  assert.doesNotMatch(sql, /GRANT SELECT ON TABLE core\.accounts/);
  assert.doesNotMatch(sql, /email|steam_id|is_staff/);
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT)\s*;/im);
  const readme = fs.readFileSync(path.join(__dirname, 'integrations/README.md'), 'utf8');
  assert.match(readme, /PastPort must treat `illicit_id` only as a label, never as proof of identity/);
  assert.match(readme, /core\.accounts\.status` is `active`/);
  assert.match(readme, /Any other product, including `gknuckle`, returns null/);
});

test('a non-omerta product gets null', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261018200500_core_active_illicit_id.sql'), 'utf8');
  const body = sql.slice(sql.indexOf('AS $$'), sql.indexOf('$$;'));
  assert.match(body, /p_product = 'omerta'/);
  assert.match(body, /pa\.product = 'omerta'/);
  assert.doesNotMatch(body, /pa\.product = p_product/);
  const caller = fs.readFileSync(path.join(__dirname, 'codcity-match.js'), 'utf8');
  const lookup = caller.slice(caller.indexOf('async function activeIllicitId'), caller.indexOf('function readIllicitId'));
  assert.match(lookup, /core\.active_illicit_id\('omerta', \$1::text\)/);
  assert.doesNotMatch(lookup, /active_illicit_id\('(?!omerta')/);
});

test('illicit id requires the Cod.City server key and ignores a client-supplied id', async () => {
  const serverSource = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const secret = 'codcity-server-secret';
  const gate = loadRequireCodcityKey(serverSource, { secret, dbConnected: true });
  const supplied = {
    params: { link: LINK_A },
    query: { illicit_id: FORGED_ILLICIT, link_id: LINK_B, account_id: '76561198999999999', steam_id: '76561198999999999', email: 'forged@example.com' },
    body: { illicit_id: FORGED_ILLICIT, link_id: LINK_B, email: 'forged@example.com', steam_id: '76561198999999999' },
    headers: { cookie: 'connect.sid=browser-session', authorization: 'Bearer browser-token' }
  };
  const db = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [{ account_id: STEAM, linked: true, deleted: false }] } },
    { match: /core\.active_illicit_id/, result: { rows: [{ illicit_id: ILLICIT, email: 'player@example.com' }] } }
  ]);

  const missing = await runGate(gate, supplied);
  assert.equal(missing.status, 401);
  assert.equal(missing.nexted, false);
  assert.deepEqual(missing.json, { error: 'Invalid Cod.City key' });
  assert.equal(JSON.stringify(missing.json).includes('illicit_id'), false);
  assert.equal(db.queries.length, 0);

  const invalid = await runGate(gate, { ...supplied, headers: { ...supplied.headers, 'x-codcity-key': 'wrong-secret' } });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.nexted, false);
  assert.deepEqual(invalid.json, { error: 'Invalid Cod.City key' });
  assert.equal(db.queries.length, 0);

  const closed = loadRequireCodcityKey(serverSource, { secret: '', dbConnected: true });
  const unconfigured = await runGate(closed, { ...supplied, headers: { 'x-codcity-key': secret } });
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.nexted, false);
  assert.equal(JSON.stringify(unconfigured.json).includes('illicit_id'), false);
  assert.equal(db.queries.length, 0);

  const authorized = await runGate(gate, { ...supplied, headers: { ...supplied.headers, 'x-codcity-key': secret } });
  assert.equal(authorized.nexted, true);
  const hit = await codcityMatch.readIllicitId(supplied, db);
  assert.deepEqual(hit, { illicit_id: ILLICIT });
  assert.deepEqual(Object.keys(hit), ['illicit_id']);
  assert.equal(JSON.stringify(hit).includes(FORGED_ILLICIT), false);
  assert.equal(JSON.stringify(hit).includes(STEAM), false);
  assert.equal(JSON.stringify(hit).includes('player@example.com'), false);
  assert.equal(db.queries.find(query => query.sql.includes('FROM codcity_links')).params[0], LINK_A);
  assert.equal(db.queries.find(query => query.sql.includes('core.active_illicit_id')).params[0], STEAM);

  const echoed = scriptedDb([
    { match: /FROM codcity_links/, result: { rows: [] } }
  ]);
  const echoedReq = {
    params: { link: FORGED_ILLICIT, illicit_id: FORGED_ILLICIT },
    query: { illicit_id: FORGED_ILLICIT },
    body: { illicit_id: FORGED_ILLICIT },
    headers: { 'x-codcity-key': secret }
  };
  const echoedGate = await runGate(gate, echoedReq);
  assert.equal(echoedGate.nexted, true);
  assert.deepEqual(await codcityMatch.readIllicitId(echoedReq, echoed), { illicit_id: null });
  assert.equal(echoed.queries.some(query => /core\.(product_accounts|active_illicit_id)/.test(query.sql)), false);
  assert.equal(echoed.queries[0].params[0], FORGED_ILLICIT);
});

test('an audit event resolves links, ignores client time, and is idempotent', async () => {
  const EVENT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const auditEnv = envFor(`alpha:2026-10=${keyPair().b64}`);
  const recordAudit = (db, body) => codcityMatch.recordAuditEvent(db, body, { env: auditEnv });
  const audit = scriptedDb([
    { match: /FROM codcity_audit_events/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, deleted: false }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] } },
    { match: /INSERT INTO codcity_audit_events/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  const recorded = await recordAudit(audit, {
    event_id: EVENT,
    actor_link_id: null,
    target_link_id: LINK_A,
    action: 'kick',
    target: 'player',
    server: 'alpha',
    result: 'denied',
    at: '1999-01-01T00:00:00.000Z',
    time: 1,
    timestamp: 1,
    created_at: '1999-01-01T00:00:00.000Z'
  });
  assert.deepEqual(recorded, { ok: true, duplicate: false });
  const call = audit.queries.find(query => query.sql.includes("core.audit('codcity'"));
  assert.equal(call.params[0], null);
  assert.equal(call.params[1], 'kick');
  assert.equal(call.params[2], 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  const detail = JSON.parse(call.params[3]);
  assert.deepEqual(detail, { event_id: EVENT, target: 'player', server: 'alpha', result: 'denied' });
  assert.match(audit.queries.find(query => query.sql.includes('INSERT INTO codcity_audit_events')).sql, /now\(\)/);
  assert.equal(audit.queries.some(query => JSON.stringify(query.params || []).includes('1999')), false);

  const duplicate = scriptedDb([
    { match: /FROM codcity_audit_events/, result: { rows: [{ '?': 1 }] } }
  ]);
  assert.deepEqual(await recordAudit(duplicate, {
    event_id: EVENT,
    actor_link_id: null,
    target_link_id: null,
    action: 'kick',
    target: 'player',
    server: 'alpha',
    result: 'denied'
  }), { ok: true, duplicate: true });

  const raced = scriptedDb([
    { match: /FROM codcity_audit_events/, result: { rows: [] } },
    { match: /INSERT INTO codcity_audit_events/, result: { rows: [] } }
  ]);
  assert.deepEqual(await recordAudit(raced, {
    event_id: EVENT,
    actor_link_id: null,
    target_link_id: null,
    action: 'kick',
    target: 'player',
    server: 'alpha',
    result: 'ok'
  }), { ok: true, duplicate: true });
  assert.equal(raced.queries.some(query => query.sql.includes('core.audit')), false);

  const timed = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '766', linked: true, local_admin: false }] } },
    { match: /core\.has_role/, result: { rows: [{ owner: false }] } },
    { match: /core\.product_accounts/, result: { rows: [{ illicit_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] } },
    { match: /INSERT INTO codcity_bans/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  assert.deepEqual(await codcityMatch.recordBan(timed, {
    event_id: 'abababab-abab-4aba-8aba-abababababab',
    actor_link_id: null,
    target_link_id: LINK_A,
    server: 'alpha',
    scope: 'server',
    reason_id: 'cheating',
    reason: 'aimbot',
    duration_seconds: 900
  }), { ok: true, duplicate: false });
  const timedSql = timed.queries.map(query => query.sql).join('\n');
  assert.match(timedSql, /INSERT INTO codcity_bans/);
  assert.doesNotMatch(timedSql, /global_bans|core\.bans/);
  assert.equal(timed.queries.find(query => query.sql.includes('INSERT INTO codcity_bans')).params.at(-1), 900);
  const repeated = scriptedDb([
    { match: /FROM codcity_bans WHERE event_id/, result: { rows: [{ '?': 1 }] } }
  ]);
  assert.deepEqual(await codcityMatch.recordBan(repeated, {
    event_id: 'abababab-abab-4aba-8aba-abababababab',
    actor_link_id: null,
    target_link_id: LINK_A,
    server: 'bravo',
    scope: 'all',
    reason_id: 'cheating',
    reason: 'aimbot',
    duration_seconds: 900
  }), { ok: true, duplicate: true });
  assert.equal(repeated.queries.length, 1);

  await assert.rejects(
    () => recordAudit(scriptedDb([
      { match: /FROM codcity_audit_events/, result: { rows: [] } }
    ]), {
      event_id: EVENT,
      actor_link_id: null,
      target_link_id: null,
      action: 'k'.repeat(codcityMatch.AUDIT_ACTION_MAX + 1),
      target: 'player',
      server: 'alpha',
      result: 'denied'
    }),
    err => err.statusCode === 400
  );
  await assert.rejects(
    () => recordAudit(scriptedDb([
      { match: /FROM codcity_audit_events/, result: { rows: [] } }
    ]), {
      event_id: EVENT,
      actor_link_id: null,
      target_link_id: null,
      action: 'kick',
      target: 't'.repeat(codcityMatch.AUDIT_TARGET_MAX + 1),
      server: 'alpha',
      result: 'r'.repeat(codcityMatch.AUDIT_RESULT_MAX + 1)
    }),
    err => err.statusCode === 400
  );

  await assert.rejects(
    () => recordAudit(scriptedDb([
      { match: /FROM codcity_audit_events/, result: { rows: [] } }
    ]), {
      event_id: '18181818-1818-4181-8181-181818181818',
      actor_link_id: null,
      target_link_id: null,
      action: 'explode',
      target: 'player',
      server: 'alpha',
      result: 'ok'
    }),
    err => err.statusCode === 400
  );
  await assert.rejects(
    () => recordAudit(scriptedDb([
      { match: /FROM codcity_audit_events/, result: { rows: [] } }
    ]), {
      event_id: '19191919-1919-4191-8191-191919191919',
      actor_link_id: null,
      target_link_id: null,
      action: 'announce',
      target: 'chat',
      server: 'bravo',
      result: 'refused'
    }),
    err => err.statusCode === 400
  );

  const web = scriptedDb([
    { match: /FROM codcity_audit_events/, result: { rows: [] } },
    { match: /INSERT INTO codcity_audit_events/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  assert.equal((await recordAudit(web, {
    event_id: '20202020-2020-4202-8202-202020202020',
    actor_link_id: null,
    target_link_id: null,
    action: 'end',
    target: 'match',
    server: 'web',
    result: 'ok'
  })).ok, true);

  const deniedBlank = scriptedDb([
    { match: /FROM codcity_audit_events/, result: { rows: [] } },
    { match: /INSERT INTO codcity_audit_events/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  assert.equal((await recordAudit(deniedBlank, {
    event_id: '21212121-2121-4212-8212-212121212121',
    actor_link_id: null,
    target_link_id: null,
    action: 'players',
    target: null,
    server: '',
    result: 'denied'
  })).ok, true);
  const blankInsert = deniedBlank.queries.find(query => query.sql.includes('INSERT INTO codcity_audit_events'));
  assert.equal(blankInsert.params[4], '');
  assert.equal(blankInsert.params[5], '');

  const staleAudit = scriptedDb([
    { match: /FROM codcity_audit_events/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [] } },
    { match: /FROM codcity_links/, result: { rows: [{ account_id: '765', linked: false }] } },
    { match: /INSERT INTO codcity_audit_events/, result: { rows: [{ event_id: EVENT }] } },
    { match: /core\.audit\('codcity'/, result: { rows: [] } }
  ]);
  assert.deepEqual(await recordAudit(staleAudit, {
    event_id: '22222222-2222-4222-8222-222222222222',
    actor_link_id: LINK_A,
    target_link_id: LINK_B,
    action: 'kick',
    target: '',
    server: null,
    result: 'denied'
  }), { ok: true, duplicate: false });
  const staleInsert = staleAudit.queries.find(query => query.sql.includes('INSERT INTO codcity_audit_events'));
  assert.equal(staleInsert.params[1], null);
  assert.equal(staleInsert.params[2], null);
  assert.equal(staleAudit.queries.some(query => query.sql.includes('core.product_accounts')), false);
});

test('the migration alters the live awards table and forces RLS on the new tables', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261018190000_codcity_match_progression.sql'), 'utf8');
  assert.match(sql, /psql -1 -v ON_ERROR_STOP=1/);
  assert.doesNotMatch(sql, /CREATE TABLE(?: IF NOT EXISTS)? public\.codcity_match_awards/i);
  assert.match(sql, /ALTER TABLE public\.codcity_match_awards[\s\S]*ADD COLUMN IF NOT EXISTS xp integer NOT NULL DEFAULT 0/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS training boolean NOT NULL DEFAULT false/);
  assert.match(sql, /PRIMARY KEY \(key_id, nonce\)/);
  assert.match(sql, /CHECK \(result IN \('win', 'loss', 'draw', 'abandoned', 'completed'\)\)/);
  assert.match(sql, /event_id uuid PRIMARY KEY/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.codcity_audit_events/);
  assert.match(sql, /reason_id ~ '\^\[a-z_\]\{1,40\}\$'/);
  assert.match(sql, /actor_illicit_id uuid/);
  assert.match(sql, /duration_seconds <= 31536000/);
  assert.match(sql, /char_length\(action\) BETWEEN 1 AND 200/);
  assert.match(sql, /char_length\(result\) BETWEEN 1 AND 100/);
  assert.match(sql, /action IN \('players', 'kick', 'ban', 'end', 'announce'\)/);
  assert.match(sql, /result IN \('ok', 'refused', 'denied'\)/);
  const nonceRevoke = sql.indexOf('REVOKE ALL ON TABLE public.codcity_match_report_nonces FROM PUBLIC, omerta_app');
  const nonceGrant = sql.indexOf('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.codcity_match_report_nonces TO omerta_app');
  const banRevoke = sql.indexOf('REVOKE ALL ON TABLE public.codcity_bans FROM PUBLIC, omerta_app');
  const banGrant = sql.indexOf('GRANT SELECT, INSERT, DELETE ON TABLE public.codcity_bans TO omerta_app');
  const auditRevoke = sql.indexOf('REVOKE ALL ON TABLE public.codcity_audit_events FROM PUBLIC, omerta_app');
  const auditGrant = sql.indexOf('GRANT SELECT, INSERT ON TABLE public.codcity_audit_events TO omerta_app');
  assert.ok(sql.indexOf("rolname = 'omerta_app'") !== -1 && sql.indexOf("rolname = 'omerta_app'") < nonceRevoke);
  assert.ok(nonceRevoke !== -1 && nonceRevoke < nonceGrant);
  assert.ok(banRevoke !== -1 && banRevoke < banGrant);
  assert.ok(auditRevoke !== -1 && auditRevoke < auditGrant);
  assert.doesNotMatch(sql, /INSERT INTO core\.global_bans/);
  assert.doesNotMatch(sql, /account_id text PRIMARY KEY REFERENCES public\.players/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /SET search_path = public, pg_temp/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.codcity_purge_match_report_nonces\(\) FROM PUBLIC/);
  assert.match(sql, /OWNER TO postgres/);
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT)\s*;/im);
});

test('match reports are signed, the shared key cannot award, and the read routes stay on the Cod.City key', () => {
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const report = server.slice(
    server.indexOf("app.post('/api/integrations/codcity/match-reports'"),
    server.indexOf("app.post('/api/integrations/codcity/status'")
  );
  assert.match(report, /requireCodcityMatchReport/);
  assert.match(report, /recordMatchReport/);
  assert.match(report, /awardCodcityMatchProgress/);
  assert.match(report, /Cod\.City match follow-up failed after commit/);
  const legacy = server.slice(
    server.indexOf("app.post('/api/integrations/codcity/matches'"),
    server.indexOf("app.post('/api/integrations/codcity/match-reports'")
  );
  assert.match(legacy, /status\(410\)/);
  assert.doesNotMatch(legacy, /awardCodcityMatchProgress|INSERT INTO codcity_match_awards/);
  for (const path of ['eligibility/:link', 'progress/:link', 'access-role/:link', 'age/probe', 'age/:link', 'illicit-id/:link']) {
    assert.match(server, new RegExp(`app\\.get\\('/api/integrations/codcity/${path}', requireCodcityKey`));
  }
  assert.match(server, /app\.post\('\/api\/integrations\/codcity\/bans', requireCodcityKey/);
  assert.match(server, /app\.post\('\/api\/integrations\/codcity\/audit', requireCodcityKey/);
  assert.match(server, /eligibility\(pool, req\.params\.link, \{ server: req\.query\.server \}\)/);
  const accessRoute = server.slice(
    server.indexOf("app.get('/api/integrations/codcity/access-role/:link'"),
    server.indexOf("app.get('/api/integrations/codcity/age/:link'")
  );
  assert.match(accessRoute, /accessForLink\(pool, req\.params\.link\)/);
  assert.match(accessRoute, /status\(200\)\.json\(\{ allowed: false, role: null \}\)/);
  assert.doesNotMatch(accessRoute, /accessRole|has_role\([\s\S]*'admin'|status\(404\)/);
  const probeAt = server.indexOf("app.get('/api/integrations/codcity/age/probe'");
  const linkAt = server.indexOf("app.get('/api/integrations/codcity/age/:link'");
  assert.ok(probeAt !== -1 && probeAt < linkAt);
  const ageProbe = server.slice(probeAt, linkAt);
  assert.match(ageProbe, /requireCodcityKey/);
  assert.match(ageProbe, /status\(200\)\.json\(\{ ok: true \}\)/);
  assert.doesNotMatch(ageProbe, /ageForLink|account_id|status\(404\)/);
  const illicitAt = server.indexOf("app.get('/api/integrations/codcity/illicit-id/:link'");
  assert.ok(illicitAt > linkAt);
  const ageRoute = server.slice(linkAt, illicitAt);
  assert.match(ageRoute, /accountHasAdultAccess\(accountId, pool\)/);
  assert.match(ageRoute, /status\(200\)\.json\(\{ adult: false, checked_at: null \}\)/);
  assert.doesNotMatch(ageRoute, /account_id|birthdate|username|status\(404\)/);
  const illicitRoute = server.slice(
    illicitAt,
    server.indexOf("app.post('/api/integrations/codcity/bans'")
  );
  assert.match(illicitRoute, /requireCodcityKey/);
  assert.match(illicitRoute, /readIllicitId\(req, pool\)/);
  assert.match(illicitRoute, /status\(200\)\.json\(\{ illicit_id: null \}\)/);
  assert.doesNotMatch(illicitRoute, /req\.(query|body)|account_id|email|steam|status\(404\)|requireUser/);
  const keyGate = server.slice(server.indexOf('function requireCodcityKey'), server.indexOf('function requireCodcityMatchReport'));
  assert.match(keyGate, /return res\.status\(401\)\.json\(\{ error: 'Invalid Cod\.City key' \}\)/);
  assert.doesNotMatch(keyGate, /account_id/);
  assert.ok(keyGate.indexOf('return res.status(401)') < keyGate.indexOf('next()'));
  for (const path of ['eligibility/:link', 'access-role/:link', 'age/probe', 'age/:link', 'illicit-id/:link']) {
    const line = server.match(new RegExp(`app\\.get\\('/api/integrations/codcity/${path}'[^\\n]*`));
    assert.ok(line);
    assert.match(line[0], /requireCodcityKey/);
  }
  const eligibilityRoute = server.slice(
    server.indexOf("app.get('/api/integrations/codcity/eligibility/:link'"),
    server.indexOf("app.get('/api/integrations/codcity/progress/:link'")
  );
  assert.match(eligibilityRoute, /codcityMatch\.eligibility\(/);
  assert.match(eligibilityRoute, /status\(200\)/);
  assert.match(eligibilityRoute, /banned: false/);
  assert.match(eligibilityRoute, /status === 404/);
  assert.doesNotMatch(eligibilityRoute, /status\(404\)/);
  const banRoute = server.slice(
    server.indexOf("app.post('/api/integrations/codcity/bans'"),
    server.indexOf("app.post('/api/integrations/codcity/audit'")
  );
  assert.match(banRoute, /recordBan\(client, req\.body\)/);
  assert.match(banRoute, /res\.json\(result\)/);
  assert.match(banRoute, /ROLLBACK/);
  assert.match(banRoute, /Number\(err\.statusCode\) \|\| 500/);
  assert.match(banRoute, /codcityMatch\.banErrorBody\(err\)/);
  assert.ok(banRoute.indexOf('ROLLBACK') < banRoute.indexOf('res.status(status)'));
  assert.doesNotMatch(banRoute, /codcityStaff|accessRole|global_bans|status\(404\)/);
  const auditRoute = server.slice(
    server.indexOf("app.post('/api/integrations/codcity/audit'"),
    server.indexOf("app.post('/api/integrations/codcity/status'")
  );
  assert.match(auditRoute, /recordAuditEvent\(client, req\.body\)/);
  assert.match(auditRoute, /rateLimit\(`codcity-audit:credential:\$\{auditCredential\}`, 60 \* 1000, 240\)/);
  assert.match(auditRoute, /rateLimit\(`codcity-audit:\$\{auditBucket\}`, 60 \* 1000, 60\)/);
  assert.ok(auditRoute.indexOf('codcity-audit:credential') < auditRoute.indexOf('codcity-audit:${auditBucket}'));
  assert.ok(auditRoute.indexOf('rateLimit(') < auditRoute.indexOf('pool.connect()'));
  assert.doesNotMatch(auditRoute, /codcityStaff|accessRole|recordAudit\(|banErrorBody/);
  const reportMiddleware = server.slice(
    server.indexOf('function requireCodcityMatchReport'),
    server.indexOf('async function loadCodcityLink')
  );
  assert.match(reportMiddleware, /authenticateReport/);
  assert.doesNotMatch(reportMiddleware, /pool\.connect|INSERT |UPDATE |DELETE /);
  const reportRoute = server.slice(
    server.indexOf("app.post('/api/integrations/codcity/match-reports'"),
    server.indexOf("app.get('/api/integrations/codcity/eligibility/:link'")
  );
  assert.ok(reportRoute.indexOf('requireCodcityMatchReport') < reportRoute.indexOf('recordMatchReport'));
  assert.ok(reportRoute.indexOf("query('BEGIN')") < reportRoute.indexOf('recordMatchReport'));
  assert.equal((reportRoute.match(/status\(409\)/g) || []).length, 1);
  assert.match(reportRoute, /if \(result\.replay\)/);
  assert.match(reportRoute, /if \(status === 409\) status = 400/);
  assert.match(server, /codcity_purge_match_report_nonces/);
  assert.doesNotMatch(server, /DELETE FROM codcity_match_awards/);
});
