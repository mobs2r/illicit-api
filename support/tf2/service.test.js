'use strict';

const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { createPeenFortress, enabledByEnv, publicMatch } = require('./service');
const { toSteamId3 } = require('./steam-id');

const STEAM = '76561198024494988';
const OTHER = '76561198000000001';

function session(overrides = {}) {
  const now = Date.now();
  return {
    id: 'sess-1',
    account_id: STEAM,
    chaster_lock_id: 'lock-1',
    started_at: new Date(now - 3600_000).toISOString(),
    ended_at: null,
    ends_at: new Date(now + 3600_000).toISOString(),
    status: 'active',
    steam_id: STEAM,
    ...overrides
  };
}

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

function createDb(handlers) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      for (const [pattern, respond] of handlers) {
        if (pattern.test(sql)) return respond(params);
      }
      return { rows: [] };
    }
  };
}

function heldLock(keyholder, userId = 'wearer-chaster') {
  const lock = { _id: 'lock-1', id: 'lock-1', user: { _id: userId } };
  if (keyholder !== undefined) lock.keyholder = keyholder;
  return lock;
}

function lockClient(lock, { staff = false, failAt = 0 } = {}) {
  let calls = 0;
  const client = {
    get calls() { return calls; },
    async getLock() {
      calls += 1;
      if (failAt && calls >= failAt) throw new Error('lock down');
      return lock;
    }
  };
  if (staff) client.staffRequest = async () => ({});
  return client;
}

function withIdentities(db, { identities = [], admins = [] } = {}) {
  return {
    calls: db.calls,
    status: typeof db.status === 'function' ? () => db.status() : undefined,
    async query(sql, params) {
      if (sql.includes('public.auth_identities') && sql.includes('provider_user_id = $2')) {
        const rows = identities.filter(row => row.account_id === params[0] && row.provider_user_id === params[1]);
        return { rows: rows.slice(0, 2) };
      }
      if (sql.includes('public.auth_identities')) {
        const rows = identities.filter(row => row.account_id === params[0]);
        return { rows: rows.slice(0, 2) };
      }
      if (sql.includes('public.players') && sql.includes('is_admin')) {
        return { rows: [{ is_admin: admins.includes(params[0]) }] };
      }
      return db.query(sql, params);
    }
  };
}

test('discovery stays inside the adult gate and applies an in-window logs.tf penalty', async () => {
  assert.equal(enabledByEnv({ PRODUCT_PROFILE: 'atlantis', TF2_DISCOVERY_ENABLED: 'true' }), false);
  const row = session();
  const playedAt = Math.floor(Date.now() / 1000);
  const key = toSteamId3(STEAM);
  let fetches = 0;
  const applied = [];
  const db = createDb([
    [/FROM locked_launch_sessions[\s\S]*LIMIT \$1/, () => ({ rows: [row] })],
    [/peen_fortress_rules/, () => ({ rows: [] })],
    [/peen_fortress_cursors/, () => ({ rows: [{ last_log_id: 0, last_demo_id: 0 }] })],
    [/INSERT INTO chasterstrike.peen_fortress_matches/, () => ({ rows: [{ id: 'match-1' }] })],
    [/SET action_status = 'applying'/, () => ({ rows: [{ id: 'match-1', account_id: STEAM, chaster_lock_id: 'lock-1', plan: {}, applied_actions: [] }] })],
    [/action_status = 'applying'/, () => ({ rows: [{ id: 'match-1' }] })],
    [/locked_launch_events/, () => ({ rows: [] })]
  ]);
  const fortress = createPeenFortress({
    pool: db,
    enabled: () => true,
    adult: async () => true,
    sleep: async () => {},
    applyAction: async (...args) => applied.push(args),
    fetchImpl: async url => {
      fetches += 1;
      const href = String(url);
      if (href.includes('/api/v1/log?')) {
        return { ok: true, json: async () => ({ logs: [{ id: 44, date: playedAt, map: 'cp_process' }] }) };
      }
      if (href.includes('/api/v1/log/44')) {
        return { ok: true, json: async () => ({
          info: { map: 'cp_process', date: playedAt },
          names: { [key]: 'Wearer' },
          players: { [key]: { kills: 0, deaths: 1, class_stats: [{ type: 'scout', total_time: 120, kills: 0, deaths: 1, dmg: 10 }] } },
          chat: [{ steamid: '[U:1:1]', msg: 'secret-other' }]
        }) };
      }
      if (href.includes('api.demos.tf')) return { ok: true, json: async () => [] };
      throw new Error(href);
    }
  });
  await fortress.tick();
  const inserted = db.calls.find(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_matches'));
  assert.equal(inserted.params[3], 'logs_tf');
  assert.equal(inserted.params[10], 'pending');
  assert.equal(JSON.stringify(inserted.params).includes('secret-other'), false);
  assert.equal(applied.length, 1);
  assert.equal(applied[0][2].name, 'add_time');
  const claim = db.calls.find(call => call.sql.includes("SET action_status = 'applying'"));
  assert.deepEqual(claim.params[1], ['pending']);
  const outcome = db.calls.find(call => call.sql.includes('action_status = $2') && call.sql.includes("action_status = 'applying'"));
  assert.equal(outcome.params[1], 'applied');
  assert.ok(fetches >= 2);
});

test('a minor does not trigger logs.tf and an old log only moves the cursor', async () => {
  let fetches = 0;
  const quiet = createPeenFortress({
    pool: createDb([
      [/FROM locked_launch_sessions[\s\S]*LIMIT \$1/, () => ({ rows: [session()] })],
      [/locked_launch_events/, () => ({ rows: [] })]
    ]),
    enabled: () => true,
    adult: async () => false,
    fetchImpl: async () => { fetches += 1; throw new Error('should not fetch'); }
  });
  await quiet.tick();
  assert.equal(fetches, 0);

  const db = createDb([
    [/FROM locked_launch_sessions[\s\S]*LIMIT \$1/, () => ({ rows: [session()] })],
    [/peen_fortress_rules/, () => ({ rows: [] })],
    [/SELECT last_log_id/, () => ({ rows: [{ last_log_id: 0, last_demo_id: 0 }] })],
    [/locked_launch_events/, () => ({ rows: [] })]
  ]);
  const fortress = createPeenFortress({
    pool: db,
    enabled: () => true,
    adult: async () => true,
    sleep: async () => {},
    fetchImpl: async url => {
      if (String(url).includes('/api/v1/log?')) return { ok: true, json: async () => ({ logs: [{ id: 9, date: 1, map: 'cp_badlands' }] }) };
      if (String(url).includes('api.demos.tf')) return { ok: true, json: async () => [] };
      throw new Error(String(url));
    }
  });
  await fortress.tick();
  assert.equal(db.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_matches')), false);
  const cursor = db.calls.find(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_cursors'));
  assert.equal(cursor.params[1], 9);
});

test('a logs.tf 429 backs off before the next request', async () => {
  let fetches = 0;
  const fortress = createPeenFortress({
    pool: createDb([
      [/FROM locked_launch_sessions[\s\S]*LIMIT \$1/, () => ({ rows: [session()] })],
      [/peen_fortress_rules/, () => ({ rows: [] })],
      [/peen_fortress_cursors/, () => ({ rows: [] })],
      [/locked_launch_events/, () => ({ rows: [] })]
    ]),
    enabled: () => true,
    adult: async () => true,
    fetchImpl: async () => {
      fetches += 1;
      return { ok: false, status: 429, json: async () => ({}) };
    }
  });
  await fortress.tick();
  await fortress.tick();
  assert.equal(fetches, 1);
});

test('bridge rows for minors and non-participants are ignored without a payload', async () => {
  const event = {
    id: 5, event_type: 'tf2.death', session_id: 'sess-1', account_id: STEAM, chaster_lock_id: 'lock-1',
    started_at: new Date().toISOString(), steam_id: STEAM,
    payload: { steamId: OTHER, role: 'victim', weapon: 'knife' }
  };
  const db = createDb([
    [/FROM locked_launch_sessions[\s\S]*LIMIT \$1/, () => ({ rows: [] })],
    [/FROM locked_launch_events/, () => ({ rows: [event] })]
  ]);
  const applied = [];
  const fortress = createPeenFortress({
    pool: db, enabled: () => true, adult: async () => true,
    applyAction: async (...args) => applied.push(args)
  });
  await fortress.tick();
  const ignored = db.calls.find(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_bridge_events'));
  assert.deepEqual(ignored.params, [5, 'sess-1', true]);
  assert.equal(JSON.stringify(ignored.params).includes(OTHER), false);
  assert.equal(applied.length, 0);

  const minor = createDb([
    [/FROM locked_launch_sessions[\s\S]*LIMIT \$1/, () => ({ rows: [] })],
    [/FROM locked_launch_events/, () => ({ rows: [{ ...event, payload: { steamId: STEAM, role: 'victim', weapon: 'knife' } }] })]
  ]);
  const minorFortress = createPeenFortress({
    pool: minor, enabled: () => true, adult: async () => false, applyAction: async () => applied.push('minor')
  });
  await minorFortress.tick();
  assert.equal(minor.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_matches')), false);
  assert.equal(applied.includes('minor'), false);
  assert.equal(minor.calls.find(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_bridge_events')).params[2], true);
});

test('a wearer cannot edit rules, and a self-upload reward waits for the keyholder', async () => {
  const row = session();
  const db = withIdentities(createDb([
    [/LIMIT 1/, () => ({ rows: [row] })],
    [/peen_fortress_rules/, () => ({ rows: [] })],
    [/INSERT INTO chasterstrike.peen_fortress_matches/, () => ({ rows: [{ id: 'upload-1' }] })]
  ]), { identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] });
  const applied = [];
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' })),
    applyAction: async () => applied.push('apply'),
    parserOrigin: 'https://parser.example',
    parserToken: 'token',
    rateLimit: () => true,
    fetchImpl: async () => ({ ok: true, json: async () => ({ sha256: 'a'.repeat(64), map: 'pl_upward', stats: { kills: 4, deaths: 0, classes: {}, weaponDeaths: {}, chat: [] } }) })
  });
  const denied = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 30 } } }, denied);
  assert.equal(denied.statusCode, 403);
  assert.equal(db.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);

  const req = new PassThrough();
  req.steamId = STEAM;
  req.headers = { 'content-type': 'multipart/form-data; boundary=----peen' };
  const res = mockRes();
  const pending = fortress.demoPost(req, res);
  req.end(Buffer.concat([
    Buffer.from('------peen\r\nContent-Disposition: form-data; name="demo"; filename="match.dem"\r\nContent-Type: application/octet-stream\r\n\r\n'),
    Buffer.from('HL2DEMO\0demo-bytes'),
    Buffer.from('\r\n------peen--\r\n')
  ]));
  await pending;
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.needsApproval, true);
  assert.equal(applied.length, 0);
  const inserted = db.calls.find(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_matches'));
  assert.equal(inserted.params[3], 'upload');
  assert.equal(inserted.params[10], 'awaiting_approval');
  const pub = publicMatch({ id: '1', source: 'upload', map_name: 'pl_upward', stats: { chat: ['secret'], demoUrl: 'https://secret.example/a.dem', kills: 1, deathTimeline: [{ role: 'victim', weapon: 'knife' }] }, plan: { netSeconds: -30, lines: [] }, action_status: 'awaiting_approval' });
  assert.equal(pub.kills, 1);
  assert.equal(JSON.stringify(pub).includes('secret'), false);
  assert.equal(JSON.stringify(pub).includes('demoUrl'), false);
});

test('two approvals cannot apply the same time removal', async () => {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const plan = {
    heldActions: [{ name: 'remove_time', seconds: -60 }],
    actions: [{ name: 'remove_time', seconds: -60 }]
  };
  let status = 'awaiting_approval';
  let applies = 0;
  let selects = 0;
  let releaseReads;
  const bothRead = new Promise(resolve => { releaseReads = resolve; });
  const db = {
    async query(sql, params) {
      if (sql.includes('SELECT m.id')) {
        const seen = status;
        selects += 1;
        if (selects === 2) releaseReads();
        if (selects < 2) await bothRead;
        return { rows: [{ id, account_id: STEAM, action_status: seen, plan, applied_actions: [], chaster_lock_id: 'lock-1', keyholder_chaster_id: 'holder' }] };
      }
      if (sql.includes("SET action_status = 'applying'")) {
        if (!['awaiting_approval', 'pending'].includes(status)) return { rows: [] };
        if (params[2] !== 'lock-1') return { rows: [] };
        status = 'applying';
        return { rows: [{ id, account_id: STEAM, plan, applied_actions: [], chaster_lock_id: 'lock-1', keyholder_chaster_id: 'holder' }] };
      }
      if (sql.includes('action_status = $2') && sql.includes("action_status = 'applying'")) {
        if (status !== 'applying') return { rows: [] };
        status = params[1];
        return { rows: [{ id }] };
      }
      if (sql.includes("SET action_status = 'awaiting_approval'") && sql.includes("action_status = 'applying'")) {
        if (status !== 'applying') return { rows: [] };
        status = 'awaiting_approval';
        return { rows: [{ id }] };
      }
      return { rows: [] };
    }
  };
  const fortress = createPeenFortress({
    pool: withIdentities(db, { identities: [
      { account_id: STEAM, provider_user_id: 'wearer-chaster' },
      { account_id: OTHER, provider_user_id: 'holder' }
    ] }),
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' })),
    applyAction: async () => { applies += 1; }
  });
  const req = { steamId: OTHER, params: { id } };
  const first = mockRes();
  const second = mockRes();
  await Promise.all([fortress.approvePost(req, first), fortress.approvePost(req, second)]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 409]);
  assert.equal(applies, 1);
  assert.equal(status, 'applied');
  const again = mockRes();
  await fortress.approvePost(req, again);
  assert.equal(again.statusCode, 409);
  assert.equal(applies, 1);
});

test('a Chaster rejection is recorded only while the approval is still applying', async () => {
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const plan = { heldActions: [{ name: 'remove_time', seconds: -30 }], actions: [{ name: 'remove_time', seconds: -30 }] };
  let status = 'awaiting_approval';
  let applies = 0;
  const db = {
    async query(sql, params) {
      if (sql.includes('SELECT m.id')) {
        return { rows: [{ id, account_id: STEAM, action_status: status, plan, applied_actions: [], chaster_lock_id: 'lock-1', keyholder_chaster_id: 'holder' }] };
      }
      if (sql.includes("SET action_status = 'applying'")) {
        if (status !== 'awaiting_approval') return { rows: [] };
        if (params[2] !== 'lock-1') return { rows: [] };
        status = 'applying';
        return { rows: [{ id, account_id: STEAM, plan, applied_actions: [], chaster_lock_id: 'lock-1', keyholder_chaster_id: 'holder' }] };
      }
      if (sql.includes('action_status = $2') && sql.includes("action_status = 'applying'")) {
        if (status !== 'applying') return { rows: [] };
        status = params[1];
        return { rows: [{ id }] };
      }
      return { rows: [] };
    }
  };
  const fortress = createPeenFortress({
    pool: withIdentities(db, { identities: [
      { account_id: STEAM, provider_user_id: 'wearer-chaster' },
      { account_id: OTHER, provider_user_id: 'holder' }
    ] }),
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' })),
    applyAction: async () => { applies += 1; throw new Error('Chaster rejected the action'); }
  });
  const res = mockRes();
  await fortress.approvePost({ steamId: OTHER, params: { id } }, res);
  assert.equal(res.statusCode, 502);
  assert.equal(status, 'apply_failed');
  assert.equal(applies, 1);
  const retry = mockRes();
  await fortress.approvePost({ steamId: OTHER, params: { id } }, retry);
  assert.equal(retry.statusCode, 409);
  assert.equal(applies, 1);
});

function reliefDb(matchId, options = {}) {
  let status = 'awaiting_approval';
  const calls = [];
  const plan = { heldActions: [{ name: 'remove_time', seconds: -60 }], actions: [{ name: 'remove_time', seconds: -60 }] };
  return {
    calls,
    status: () => status,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('SELECT m.id')) {
        return { rows: [{ id: matchId, account_id: STEAM, action_status: status, plan, applied_actions: [], chaster_lock_id: 'lock-1', keyholder_chaster_id: options.keyholderChasterId || null }] };
      }
      if (sql.includes('keyholder_chaster_id IS NOT NULL')) {
        return { rows: options.keyholderChasterId ? [{ keyholder_chaster_id: options.keyholderChasterId }] : [] };
      }
      if (sql.includes('UPDATE chasterstrike.peen_fortress_session_rules') && sql.includes('config = $3')) {
        return { rows: [{ session_id: 'sess-1' }] };
      }
      if (sql.includes("SET action_status = 'applying'")) {
        if (status !== 'awaiting_approval') return { rows: [] };
        status = 'applying';
        return { rows: [{ id: matchId, account_id: STEAM, plan, applied_actions: [], chaster_lock_id: 'lock-1' }] };
      }
      if (sql.includes('action_status = $2') && sql.includes("action_status = 'applying'")) {
        if (status !== 'applying') return { rows: [] };
        status = params[1];
        return { rows: [{ id: matchId }] };
      }
      if (sql.includes("SET action_status = 'awaiting_approval'") && sql.includes("action_status = 'applying'")) {
        if (status !== 'applying') return { rows: [] };
        status = 'awaiting_approval';
        return { rows: [{ id: matchId }] };
      }
      if (sql.includes('LIMIT 1')) return { rows: [session()] };
      return { rows: [] };
    }
  };
}

test('a locked wearer cannot edit rules, and approval is rejected before Chaster is called', async () => {
  const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const db = withIdentities(reliefDb(id, { keyholderChasterId: 'holder' }), {
    identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }]
  });
  const applied = [];
  const client = lockClient(heldLock({ _id: 'holder' }));
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    chasterClient: client,
    applyAction: async () => applied.push('wearer')
  });
  const rules = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 30 } } }, rules);
  assert.equal(rules.statusCode, 403);
  const res = mockRes();
  await fortress.approvePost({ steamId: STEAM, params: { id } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(client.calls, 0);
  assert.equal(applied.length, 0);
  assert.equal(db.status(), 'awaiting_approval');
  assert.equal(db.calls.some(call => call.sql.includes("SET action_status = 'applying'")), false);
});

test('an active session is scored from its rules snapshot', async () => {
  const playedAt = Math.floor(Date.now() / 1000);
  const key = toSteamId3(STEAM);
  const db = withIdentities(createDb([
    [/FROM locked_launch_sessions[\s\S]*LIMIT \$1/, () => ({ rows: [session()] })],
    [/peen_fortress_session_rules/, () => ({ rows: [{ config: { deathSeconds: 200 } }] })],
    [/peen_fortress_rules/, () => ({ rows: [{ config: { deathSeconds: 0 } }] })],
    [/peen_fortress_cursors/, () => ({ rows: [{ last_log_id: 0, last_demo_id: 0 }] })],
    [/INSERT INTO chasterstrike.peen_fortress_matches/, () => ({ rows: [{ id: 'match-snap' }] })],
    [/SET action_status = 'applying'/, () => ({ rows: [{ id: 'match-snap', account_id: STEAM, chaster_lock_id: 'lock-1', plan: {}, applied_actions: [] }] })],
    [/action_status = 'applying'/, () => ({ rows: [{ id: 'match-snap' }] })],
    [/locked_launch_events/, () => ({ rows: [] })]
  ]), { identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] });
  const fortress = createPeenFortress({
    pool: db,
    enabled: () => true,
    adult: async () => true,
    sleep: async () => {},
    chasterClient: lockClient(heldLock(null)),
    applyAction: async () => {},
    fetchImpl: async url => {
      const href = String(url);
      if (href.includes('/api/v1/log?')) return { ok: true, json: async () => ({ logs: [{ id: 8, date: playedAt, map: 'cp_process' }] }) };
      if (href.includes('/api/v1/log/8')) return { ok: true, json: async () => ({
        info: { map: 'cp_process', date: playedAt },
        names: { [key]: 'Wearer' },
        players: { [key]: { kills: 0, deaths: 1, class_stats: [{ type: 'scout', total_time: 120, kills: 0, deaths: 1, dmg: 10 }] } }
      }) };
      if (href.includes('api.demos.tf')) return { ok: true, json: async () => [] };
      throw new Error(href);
    }
  });
  await fortress.tick();
  const inserted = db.calls.find(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_matches'));
  assert.equal(JSON.parse(inserted.params[9]).netSeconds, 200);
});

test('snapshotSession copies the effective rules once', async () => {
  let stored = null;
  const db = {
    async query(sql, params) {
      if (sql.includes('peen_fortress_session_rules') && sql.includes('SELECT')) {
        return { rows: stored ? [{ config: stored }] : [] };
      }
      if (sql.includes('peen_fortress_rules')) return { rows: [{ config: { deathSeconds: 140 } }] };
      if (sql.includes('INSERT INTO chasterstrike.peen_fortress_session_rules')) {
        assert.match(sql, /ON CONFLICT \(session_id\) DO NOTHING/);
        if (!stored) stored = JSON.parse(params[1]);
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const fortress = createPeenFortress({ pool: db, adult: async () => true });
  const first = await fortress.snapshotSession(db, 'sess-1', STEAM);
  assert.equal(first.deathSeconds, 140);
  stored.deathSeconds = 90;
  const second = await fortress.snapshotSession(db, 'sess-1', STEAM);
  assert.equal(second.deathSeconds, 90);
});

test('a new session on the same lock keeps the earlier snapshot and keyholder', async () => {
  let inserted = null;
  const db = {
    async query(sql, params) {
      if (sql.includes('s.id <>')) {
        return { rows: [{ config: { deathSeconds: 200 }, keyholder_chaster_id: 'holder' }] };
      }
      if (sql.includes('peen_fortress_session_rules') && sql.includes('SELECT')) return { rows: [] };
      if (sql.includes('peen_fortress_rules')) return { rows: [{ config: { deathSeconds: 0 } }] };
      if (sql.includes('INSERT INTO chasterstrike.peen_fortress_session_rules')) {
        inserted = { config: JSON.parse(params[1]), keyholder: params[2] };
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const fortress = createPeenFortress({ pool: db, adult: async () => true });
  const carried = await fortress.snapshotSession(db, 'new-session', STEAM, 'lock-1');
  assert.equal(carried.deathSeconds, 200);
  assert.equal(inserted.keyholder, 'holder');
  assert.equal(inserted.config.deathSeconds, 200);

  let first = null;
  const fresh = {
    async query(sql, params) {
      if (sql.includes('s.id <>')) return { rows: [] };
      if (sql.includes('peen_fortress_session_rules') && sql.includes('SELECT')) return { rows: [] };
      if (sql.includes('peen_fortress_rules')) return { rows: [{ config: { deathSeconds: 40 } }] };
      if (sql.includes('public.auth_identities')) return { rows: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] };
      if (sql.includes('INSERT INTO chasterstrike.peen_fortress_session_rules')) {
        first = { config: JSON.parse(params[1]), keyholder: params[2] };
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const firstFortress = createPeenFortress({
    pool: fresh,
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' }))
  });
  const opened = await firstFortress.snapshotSession(fresh, 'first-session', STEAM, 'lock-1');
  assert.equal(opened.deathSeconds, 40);
  assert.equal(first.keyholder, 'holder');
});

test('account rules cannot be loosened between sessions on a keyholder lock', async () => {
  function betweenDb(keyholderId) {
    const calls = [];
    return {
      calls,
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes('locked_launch_configs')) return { rows: [{ chaster_lock_id: 'lock-1' }] };
        if (sql.includes('s.id <>')) return { rows: [{ config: { deathSeconds: 200 }, keyholder_chaster_id: keyholderId }] };
        if (sql.includes('COALESCE(steam.provider_user_id')) return { rows: [] };
        if (sql.includes('public.auth_identities')) {
          return { rows: params[0] === STEAM ? [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] : [] };
        }
        return { rows: [] };
      }
    };
  }
  const wearerClient = lockClient(heldLock({ _id: 'holder' }));
  const wearerDb = betweenDb('holder');
  const wearerFortress = createPeenFortress({
    pool: wearerDb,
    adult: async () => true,
    isReliefAdmin: async () => true,
    chasterClient: wearerClient
  });
  const wearer = mockRes();
  await wearerFortress.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 0 } } }, wearer);
  assert.equal(wearer.statusCode, 403);
  assert.equal(wearerClient.calls, 0);
  assert.equal(wearerDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);

  const downDb = betweenDb(null);
  const down = createPeenFortress({
    pool: downDb,
    adult: async () => true,
    isReliefAdmin: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' }), { failAt: 1 })
  });
  const closed = mockRes();
  await down.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 240 } } }, closed);
  assert.equal(closed.statusCode, 503);
  assert.equal(downDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);

  const heldDb = betweenDb(null);
  const held = createPeenFortress({
    pool: heldDb,
    adult: async () => true,
    isReliefAdmin: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' }))
  });
  const stillHeld = mockRes();
  await held.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 240 } } }, stillHeld);
  assert.equal(stillHeld.statusCode, 403);
  assert.equal(heldDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);

  const selfDb = betweenDb(null);
  const self = createPeenFortress({
    pool: selfDb,
    adult: async () => true,
    chasterClient: lockClient(heldLock(null))
  });
  const selfSaved = mockRes();
  await self.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 30 } } }, selfSaved);
  assert.equal(selfSaved.statusCode, 200);
  assert.equal(selfDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), true);
});

test('a new lock copies the same keyholder snapshot instead of account rules', async () => {
  let inserted = null;
  const db = {
    async query(sql, params) {
      if (sql.includes('s.chaster_lock_id = $2')) return { rows: [] };
      if (sql.includes('$2::text IS NULL')) {
        return { rows: [{ config: { deathSeconds: 200 }, keyholder_chaster_id: 'holder' }] };
      }
      if (sql.includes('peen_fortress_session_rules') && sql.includes('SELECT')) return { rows: [] };
      if (sql.includes('peen_fortress_rules')) return { rows: [{ config: { deathSeconds: 0 } }] };
      if (sql.includes('public.auth_identities')) return { rows: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] };
      if (sql.includes('INSERT INTO chasterstrike.peen_fortress_session_rules')) {
        inserted = { config: JSON.parse(params[1]), keyholder: params[2] };
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    chasterClient: lockClient({ ...heldLock({ _id: 'holder' }), _id: 'lock-new', id: 'lock-new' })
  });
  const opened = await fortress.snapshotSession(db, 'new-lock-session', STEAM, 'lock-new');
  assert.equal(opened.deathSeconds, 200);
  assert.equal(inserted.keyholder, 'holder');
  assert.equal(inserted.config.deathSeconds, 200);
});

test('a self-lock snapshot is not reused once the live lock has a keyholder', async () => {
  function openDb(shared) {
    let inserted = null;
    const db = {
      get inserted() { return inserted; },
      async query(sql, params) {
        if (sql.includes('s.chaster_lock_id = $2')) return { rows: [{ config: { deathSeconds: 0 }, keyholder_chaster_id: null }] };
        if (sql.includes('$2::text IS NULL')) return { rows: shared ? [shared] : [] };
        if (sql.includes('peen_fortress_session_rules') && sql.includes('SELECT')) return { rows: [] };
        if (sql.includes('peen_fortress_rules')) return { rows: [{ config: { deathSeconds: 90 } }] };
        if (sql.includes('public.auth_identities')) return { rows: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] };
        if (sql.includes('INSERT INTO chasterstrike.peen_fortress_session_rules')) {
          inserted = { config: JSON.parse(params[1]), keyholder: params[2] };
          return { rows: [] };
        }
        return { rows: [] };
      }
    };
    return db;
  }
  const sharedDb = openDb({ config: { deathSeconds: 200 }, keyholder_chaster_id: 'holder' });
  const sharedFortress = createPeenFortress({
    pool: sharedDb,
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' }))
  });
  const shared = await sharedFortress.snapshotSession(sharedDb, 'taken-over', STEAM, 'lock-1');
  assert.equal(shared.deathSeconds, 200);
  assert.equal(sharedDb.inserted.keyholder, 'holder');

  const accountDb = openDb(null);
  const accountFortress = createPeenFortress({
    pool: accountDb,
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' }))
  });
  const seeded = await accountFortress.snapshotSession(accountDb, 'taken-over', STEAM, 'lock-1');
  assert.equal(seeded.deathSeconds, 90);
  assert.equal(accountDb.inserted.keyholder, 'holder');
  assert.notEqual(accountDb.inserted.config.deathSeconds, 0);

  let failedInsert = false;
  const failed = {
    async query(sql, params) {
      if (sql.includes('s.chaster_lock_id = $2')) return { rows: [{ config: { deathSeconds: 0 }, keyholder_chaster_id: null }] };
      if (sql.includes('public.auth_identities')) return { rows: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] };
      if (sql.includes('INSERT INTO chasterstrike.peen_fortress_session_rules') || sql.includes('peen_fortress_rules')) failedInsert = true;
      return { rows: [] };
    }
  };
  const failedFortress = createPeenFortress({
    pool: failed,
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' }), { failAt: 1 })
  });
  await assert.rejects(
    () => failedFortress.snapshotSession(failed, 'unverified', STEAM, 'lock-1'),
    error => error.statusCode === 503
  );
  assert.equal(failedInsert, false);
});

test('clearing the configured lock cannot loosen account rules while a keyholder snapshot exists', async () => {
  function clearedDb({ snapshot = { config: { deathSeconds: 200 }, keyholder_chaster_id: 'holder' }, explode = false } = {}) {
    const calls = [];
    return {
      calls,
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes('locked_launch_configs')) return { rows: [{ chaster_lock_id: null }] };
        if (sql.includes('COALESCE(steam.provider_user_id')) return { rows: [] };
        if (sql.includes('$2::text IS NULL')) {
          if (explode) throw new Error('snapshot down');
          return { rows: snapshot ? [snapshot] : [] };
        }
        if (sql.includes('public.auth_identities')) return { rows: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] };
        return { rows: [] };
      }
    };
  }
  const client = lockClient(heldLock({ _id: 'holder' }));
  const db = clearedDb();
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    isReliefAdmin: async () => true,
    chasterClient: client
  });
  const loosened = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 0 } } }, loosened);
  assert.equal(loosened.statusCode, 403);
  const tightened = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 240 } } }, tightened);
  assert.equal(tightened.statusCode, 403);
  assert.equal(client.calls, 0);
  assert.equal(db.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);

  const downDb = clearedDb({ explode: true });
  const down = createPeenFortress({
    pool: downDb,
    adult: async () => true,
    isReliefAdmin: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' }))
  });
  const closed = mockRes();
  await down.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 0 } } }, closed);
  assert.equal(closed.statusCode, 503);
  assert.equal(downDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);
});

test('a self-lock config cannot loosen account rules below a keyholder snapshot', async () => {
  function selfConfigDb() {
    const calls = [];
    return {
      calls,
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes('locked_launch_configs')) return { rows: [{ chaster_lock_id: 'lock-1' }] };
        if (sql.includes('COALESCE(steam.provider_user_id')) return { rows: [] };
        if (sql.includes('s.chaster_lock_id = $2')) return { rows: [] };
        if (sql.includes('$2::text IS NULL')) return { rows: [{ config: { deathSeconds: 200 }, keyholder_chaster_id: 'holder' }] };
        if (sql.includes('public.auth_identities')) return { rows: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] };
        return { rows: [] };
      }
    };
  }
  const looseDb = selfConfigDb();
  const loose = createPeenFortress({
    pool: looseDb,
    adult: async () => true,
    isReliefAdmin: async () => true,
    chasterClient: lockClient(heldLock(null))
  });
  const denied = mockRes();
  await loose.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 30 } } }, denied);
  assert.equal(denied.statusCode, 403);
  assert.equal(looseDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);

  const tightDb = selfConfigDb();
  const tight = createPeenFortress({
    pool: tightDb,
    adult: async () => true,
    isReliefAdmin: async () => true,
    chasterClient: lockClient(heldLock(null))
  });
  const saved = mockRes();
  await tight.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 240 } } }, saved);
  assert.equal(saved.statusCode, 200);
  assert.equal(tightDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), true);
});

test('a self-lock session cannot copy looser rules onto the account while a keyholder snapshot exists', async () => {
  function activeDb() {
    const calls = [];
    return {
      calls,
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes('COALESCE(steam.provider_user_id')) return { rows: [session()] };
        if (sql.includes('locked_launch_configs')) return { rows: [{ chaster_lock_id: 'lock-1' }] };
        if (sql.includes('s.chaster_lock_id = $2')) return { rows: [] };
        if (sql.includes('$2::text IS NULL')) return { rows: [{ config: { deathSeconds: 200 }, keyholder_chaster_id: 'holder' }] };
        if (sql.includes('keyholder_chaster_id IS NOT NULL')) return { rows: [] };
        if (sql.includes('SELECT config, keyholder_chaster_id FROM chasterstrike.peen_fortress_session_rules')) {
          return { rows: [{ config: { deathSeconds: 200 } }] };
        }
        if (sql.includes('UPDATE chasterstrike.peen_fortress_session_rules') && sql.includes('config = $3')) {
          return { rows: [{ session_id: 'sess-1' }] };
        }
        if (sql.includes('public.auth_identities')) return { rows: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] };
        return { rows: [] };
      }
    };
  }
  const looseDb = activeDb();
  const loose = createPeenFortress({
    pool: looseDb,
    adult: async () => true,
    chasterClient: lockClient(heldLock(null))
  });
  const loosened = mockRes();
  await loose.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 30 } } }, loosened);
  assert.equal(loosened.statusCode, 200);
  assert.equal(looseDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);

  const tightDb = activeDb();
  const tight = createPeenFortress({
    pool: tightDb,
    adult: async () => true,
    chasterClient: lockClient(heldLock(null))
  });
  const tightened = mockRes();
  await tight.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 240 } } }, tightened);
  assert.equal(tightened.statusCode, 200);
  assert.equal(tightDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), true);
});

test('a session rules save returns 409 when the snapshot changed', async () => {
  const db = withIdentities(createDb([
    [/COALESCE\(steam\.provider_user_id/, () => ({ rows: [session()] })],
    [/SELECT config, keyholder_chaster_id FROM chasterstrike\.peen_fortress_session_rules/, () => ({ rows: [{ config: { deathSeconds: 90 } }] })],
    [/UPDATE chasterstrike\.peen_fortress_session_rules/, () => ({ rows: [] })]
  ]), { identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] });
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    chasterClient: lockClient(heldLock(null))
  });
  const res = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 120 } } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(db.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);
});

test('a keyholder can find the session id and status shows the snapshot', async () => {
  const row = session({ id: '99999999-9999-4999-8999-999999999999' });
  const db = withIdentities(createDb([
    [/COALESCE\(steam\.provider_user_id/, () => ({ rows: [] })],
    [/WHERE id = \$1/, () => ({ rows: [row] })],
    [/chaster_lock_id = \$1/, () => ({ rows: [row] })],
    [/peen_fortress_session_rules/, () => ({ rows: [{ config: { deathSeconds: 200, killSeconds: -30, assistSeconds: -10 } }] })],
    [/COUNT\(\*\)/, () => ({ rows: [{ total: 1 }] })]
  ]), {
    identities: [
      { account_id: STEAM, provider_user_id: 'wearer-chaster' },
      { account_id: OTHER, provider_user_id: 'holder' }
    ]
  });
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    isReliefAdmin: async () => false,
    locksFor: async () => [{ id: 'lock-1' }],
    chasterClient: lockClient(heldLock({ _id: 'holder' }))
  });
  const res = mockRes();
  await fortress.rulesGet({ steamId: OTHER, query: { sessionId: row.id } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.sessionId, row.id);
  assert.equal(res.body.rules.deathSeconds, 200);
  assert.equal(res.body.canEdit, true);
  const status = await fortress.statusLine(OTHER);
  assert.match(status, new RegExp(row.id));
  assert.match(status, /Snapshot: death 200s, kill -30s, assist -10s/);
});

test('a relief admin cannot loosen a keyholder lock, and the keyholder can', async () => {
  const id = '88888888-8888-4888-8888-888888888888';
  const adminDb = withIdentities(reliefDb(id), {
    identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }]
  });
  const adminFortress = createPeenFortress({
    pool: adminDb,
    adult: async () => true,
    isReliefAdmin: async steamId => steamId === OTHER,
    chasterClient: lockClient(heldLock({ _id: 'holder' }))
  });
  const loosened = mockRes();
  await adminFortress.rulesPut({ steamId: OTHER, body: { rules: { deathSeconds: 30 } } }, loosened);
  assert.equal(loosened.statusCode, 403);
  assert.equal(adminDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);
  const tightened = mockRes();
  await adminFortress.rulesPut({ steamId: OTHER, body: { rules: { deathSeconds: 120 } } }, tightened);
  assert.equal(tightened.statusCode, 200);

  const holderDb = withIdentities(reliefDb(id), {
    identities: [
      { account_id: STEAM, provider_user_id: 'wearer-chaster' },
      { account_id: OTHER, provider_user_id: 'holder' }
    ]
  });
  const holderFortress = createPeenFortress({
    pool: holderDb,
    adult: async () => true,
    isReliefAdmin: async () => false,
    chasterClient: lockClient(heldLock({ _id: 'holder' }))
  });
  const keyholder = mockRes();
  await holderFortress.rulesPut({ steamId: OTHER, body: { rules: { deathSeconds: 30 } } }, keyholder);
  assert.equal(keyholder.statusCode, 200);
  assert.equal(holderDb.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_session_rules')), true);
});

test('an unverifiable lock rejects a rules edit', async () => {
  const id = '99999999-9999-4999-8999-999999999999';
  const db = withIdentities(reliefDb(id), {
    identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }]
  });
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    isReliefAdmin: async () => true,
    chasterClient: lockClient(heldLock({}), { failAt: 1 })
  });
  const res = mockRes();
  await fortress.rulesPut({ steamId: OTHER, body: { rules: { deathSeconds: 120 } } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(db.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);
});

test('an admin wearer cannot edit rules on their own keyholder lock', async () => {
  const id = '12121212-1212-4121-8121-121212121212';
  let adminChecks = 0;
  const db = withIdentities(reliefDb(id), {
    identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }]
  });
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    isReliefAdmin: async () => { adminChecks += 1; return true; },
    chasterClient: lockClient(heldLock({ _id: 'holder' }))
  });
  const rules = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 0 } } }, rules);
  assert.equal(rules.statusCode, 403);
  assert.equal(adminChecks, 0);
  assert.equal(db.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);
  assert.equal(rules.body?.rules?.deathSeconds, undefined);
});

test('an admin wearer cannot approve relief on their own keyholder lock', async () => {
  const id = '33333333-3333-4333-8333-333333333333';
  let adminChecks = 0;
  const db = withIdentities(reliefDb(id, { keyholderChasterId: 'holder' }), {
    identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }]
  });
  const applied = [];
  const client = lockClient(heldLock({ _id: 'holder' }));
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    isAdmin: async () => { adminChecks += 1; return true; },
    isReliefAdmin: async () => { adminChecks += 1; return true; },
    chasterClient: client,
    applyAction: async () => applied.push('admin-wearer')
  });
  const res = mockRes();
  await fortress.approvePost({ steamId: STEAM, params: { id } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(client.calls, 0);
  assert.equal(applied.length, 0);
  assert.equal(db.status(), 'awaiting_approval');
  assert.equal(adminChecks, 0);
});

test('an empty keyholder is not a self-lock, so relief is recorded and not applied', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const db = withIdentities(reliefDb(id), {
    identities: [{ account_id: STEAM, provider_user_id: 'same' }]
  });
  const applied = [];
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    chasterClient: lockClient(heldLock({}, 'same')),
    applyAction: async () => applied.push('empty')
  });
  const rules = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 30 } } }, rules);
  assert.equal(rules.statusCode, 403);
  const res = mockRes();
  await fortress.approvePost({ steamId: STEAM, params: { id } }, res);
  assert.equal(res.body.recorded, true);
  assert.equal(res.body.remoteLockChanged, false);
  assert.equal(applied.length, 0);
  assert.equal(db.status(), 'awaiting_approval');
});

test('staff can edit rules, and staff approval records relief unless a staff path exists', async () => {
  const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const db = withIdentities(reliefDb(id), {
    identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }],
    admins: [OTHER]
  });
  const applied = [];
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    isReliefAdmin: async steamId => steamId === OTHER,
    chasterClient: lockClient(heldLock({ _id: 'holder' })),
    applyAction: async (...args) => applied.push(args)
  });
  const rules = mockRes();
  await fortress.rulesPut({ steamId: OTHER, body: { rules: { deathSeconds: 120 } } }, rules);
  assert.equal(rules.statusCode, 200);
  assert.equal(db.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), true);
  const res = mockRes();
  await fortress.approvePost({ steamId: OTHER, params: { id } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.recorded, true);
  assert.equal(res.body.remoteLockChanged, false);
  assert.equal(applied.length, 0);
  assert.equal(db.status(), 'awaiting_approval');

  const staffPathDb = withIdentities(reliefDb(id), {
    identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }],
    admins: [OTHER]
  });
  const staffApplied = [];
  const staffFortress = createPeenFortress({
    pool: staffPathDb,
    adult: async () => true,
    isReliefAdmin: async steamId => steamId === OTHER,
    chasterClient: lockClient(heldLock({ _id: 'holder' }), { staff: true }),
    applyAction: async (...args) => staffApplied.push(args)
  });
  const staffRes = mockRes();
  await staffFortress.approvePost({ steamId: OTHER, params: { id } }, staffRes);
  assert.equal(staffRes.statusCode, 200);
  assert.equal(staffRes.body.remoteLockChanged, true);
  assert.equal(staffApplied.length, 1);
  assert.equal(staffApplied[0][0], STEAM);
  assert.equal(staffPathDb.status(), 'applied');
});

test('a self-locked wearer can approve their own time removal', async () => {
  const id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const db = withIdentities(reliefDb(id), {
    identities: [{ account_id: STEAM, provider_user_id: 'same' }]
  });
  const applied = [];
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    chasterClient: lockClient(heldLock(null, 'same')),
    applyAction: async (...args) => applied.push(args)
  });
  const rules = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { rules: { killSeconds: -20 } } }, rules);
  assert.equal(rules.statusCode, 200);
  const res = mockRes();
  await fortress.approvePost({ steamId: STEAM, params: { id } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(applied.length, 1);
  assert.equal(applied[0][0], STEAM);
  assert.equal(db.status(), 'applied');
});

test('a failed authority check records relief and does not apply it', async () => {
  const id = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const cases = [
    [],
    [{ account_id: STEAM, provider_user_id: 'same' }, { account_id: STEAM, provider_user_id: 'second' }]
  ];
  for (const identities of cases) {
    const db = withIdentities(reliefDb(id), { identities });
    const applied = [];
    const fortress = createPeenFortress({
      pool: db,
      adult: async () => true,
      chasterClient: lockClient(heldLock(null, 'same')),
      applyAction: async () => applied.push('no')
    });
    const res = mockRes();
    await fortress.approvePost({ steamId: STEAM, params: { id } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.recorded, true);
    assert.equal(res.body.remoteLockChanged, false);
    assert.equal(applied.length, 0);
    assert.equal(db.status(), 'awaiting_approval');
  }
});

test('approval fetches the lock again for the approver and claims that verified lock', async () => {
  const id = '22222222-2222-4222-8222-222222222222';
  const db = withIdentities(reliefDb(id, { keyholderChasterId: 'holder' }), {
    identities: [
      { account_id: STEAM, provider_user_id: 'wearer-chaster' },
      { account_id: OTHER, provider_user_id: 'holder' }
    ]
  });
  const applied = [];
  const client = lockClient(heldLock({ _id: 'holder' }));
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    chasterClient: client,
    applyAction: async (...args) => applied.push(args)
  });
  const res = mockRes();
  await fortress.approvePost({ steamId: OTHER, params: { id } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.remoteLockChanged, true);
  assert.equal(client.calls, 2);
  assert.equal(applied.length, 1);
  assert.equal(applied[0][0], OTHER);
  const claim = db.calls.find(call => call.sql.includes("SET action_status = 'applying'"));
  assert.equal(claim.params[2], 'lock-1');
  assert.equal(db.status(), 'applied');
});

test('a stranger is rejected before the match state is checked', async () => {
  const id = '77777777-7777-4777-8777-777777777777';
  const db = {
    calls: [],
    async query(sql, params) {
      this.calls.push({ sql, params });
      if (sql.includes('SELECT m.id')) {
        return { rows: [{
          id, account_id: STEAM, action_status: 'applied', plan: { heldActions: [] },
          applied_actions: [], chaster_lock_id: 'lock-1', keyholder_chaster_id: 'holder'
        }] };
      }
      return { rows: [] };
    }
  };
  const client = lockClient(heldLock({ _id: 'holder' }));
  const fortress = createPeenFortress({
    pool: withIdentities(db, { identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] }),
    adult: async () => true,
    isReliefAdmin: async () => false,
    chasterClient: client
  });
  const res = mockRes();
  await fortress.approvePost({ steamId: OTHER, params: { id } }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(client.calls, 0);
  assert.equal(db.calls.some(call => String(call.sql).includes('409') || String(call.sql).includes("SET action_status")), false);
});

test('rulesPut follows sessionId and rejects a malformed one', async () => {
  const target = '11111111-1111-4111-8111-111111111111';
  const db = withIdentities(createDb([
    [/COALESCE\(steam\.provider_user_id/, () => ({ rows: [session()] })],
    [/locked_launch_sessions WHERE id = \$1/, params => ({
      rows: [{ id: params[0], account_id: OTHER, chaster_lock_id: 'lock-1' }]
    })],
    [/UPDATE chasterstrike\.peen_fortress_session_rules/, () => ({ rows: [{ session_id: target }] })]
  ]), { identities: [{ account_id: OTHER, provider_user_id: 'wearer-chaster' }] });
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    isReliefAdmin: async () => true,
    chasterClient: lockClient(heldLock(null))
  });
  const bad = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { sessionId: 'sess-1', rules: { deathSeconds: 5 } } }, bad);
  assert.equal(bad.statusCode, 400);
  assert.equal(db.calls.some(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules')), false);
  const ok = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { sessionId: target, rules: { deathSeconds: 5 } } }, ok);
  assert.equal(ok.statusCode, 200);
  const saved = db.calls.find(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_rules'));
  assert.equal(saved.params[0], OTHER);
});

test('someone who is not the wearer, stored keyholder, or admin gets 404', async () => {
  const id = '44444444-4444-4444-8444-444444444444';
  const db = withIdentities(reliefDb(id, { keyholderChasterId: 'holder' }), {
    identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }]
  });
  const applied = [];
  const client = lockClient(heldLock({ _id: 'holder' }));
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    isAdmin: async () => true,
    isReliefAdmin: async () => false,
    chasterClient: client,
    applyAction: async () => applied.push('stranger')
  });
  const res = mockRes();
  await fortress.approvePost({ steamId: OTHER, params: { id } }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(client.calls, 0);
  assert.equal(applied.length, 0);
  assert.equal(db.status(), 'awaiting_approval');
  assert.equal(db.calls.some(call => call.sql.includes("SET action_status = 'applying'")), false);
});

test('a lock fetch failure leaves relief pending', async () => {
  const id = '55555555-5555-4555-8555-555555555555';
  const db = withIdentities(reliefDb(id), {
    identities: [{ account_id: STEAM, provider_user_id: 'same' }]
  });
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    chasterClient: lockClient(heldLock(null, 'same'), { failAt: 1 }),
    applyAction: async () => { throw new Error('should not apply'); }
  });
  const res = mockRes();
  await fortress.approvePost({ steamId: STEAM, params: { id } }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(db.status(), 'awaiting_approval');
});

test('applying rows older than five minutes become apply_unknown and are not claimed', async () => {
  let status = 'applying';
  const db = {
    async query(sql, params) {
      if (sql.includes("action_error = 'apply_timeout'") && sql.includes("INTERVAL '5 minutes'")) {
        if (status === 'applying') status = 'apply_unknown';
        return { rows: [] };
      }
      if (sql.includes("SET action_status = 'applying'")) {
        assert.equal(params[1].includes('apply_unknown'), false);
        assert.equal(params[1].includes('apply_failed'), false);
        if (status !== 'awaiting_approval') return { rows: [] };
        status = 'applying';
        return { rows: [{ id: 'stale', account_id: STEAM, plan: { heldActions: [{ name: 'remove_time', seconds: -1 }] }, applied_actions: [], chaster_lock_id: 'lock-1' }] };
      }
      return { rows: [] };
    }
  };
  const fortress = createPeenFortress({ pool: db, enabled: () => false, adult: async () => true });
  await fortress.tick();
  assert.equal(status, 'apply_unknown');
});

test('the applying sweep runs at most once a minute', async () => {
  let clock = Date.parse('2026-10-18T00:00:00Z');
  let sweeps = 0;
  let status = 'applying';
  const db = {
    async query(sql) {
      if (sql.includes("action_error = 'apply_timeout'") && sql.includes("INTERVAL '5 minutes'")) {
        sweeps += 1;
        if (status === 'applying') status = 'apply_unknown';
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const fortress = createPeenFortress({
    pool: db,
    enabled: () => false,
    adult: async () => true,
    now: () => clock
  });
  await fortress.tick();
  assert.equal(sweeps, 1);
  assert.equal(status, 'apply_unknown');
  status = 'applying';
  clock += 30 * 1000;
  await fortress.tick();
  assert.equal(sweeps, 1);
  assert.equal(status, 'applying');
  clock += 31 * 1000;
  await fortress.tick();
  assert.equal(sweeps, 2);
  assert.equal(status, 'apply_unknown');
});

test('only an owner or players.is_admin can mark a TF2 source verified', async () => {
  const deniedDb = createDb([]);
  const denied = createPeenFortress({
    pool: deniedDb,
    adult: async () => true,
    isAdmin: async () => true,
    isReliefAdmin: async () => false
  });
  const partner = mockRes();
  await denied.verifySource({ steamId: OTHER, body: { source: 'logs_tf', accountId: STEAM } }, partner);
  assert.equal(partner.statusCode, 403);
  assert.equal(deniedDb.calls.some(call => call.sql.includes('peen_fortress_verified_sources')), false);

  const db = createDb([]);
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    isAdmin: async () => false,
    isReliefAdmin: async steamId => steamId === OTHER
  });
  const res = mockRes();
  await fortress.verifySource({ steamId: OTHER, body: { source: 'logs_tf', accountId: STEAM, verified: true } }, res);
  assert.equal(res.statusCode, 200);
  const saved = db.calls.find(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_verified_sources'));
  assert.deepEqual(saved.params, [STEAM, 'logs_tf', OTHER, true]);
});

test('verified relief auto-applies only for a self-lock', async () => {
  const playedAt = Math.floor(Date.now() / 1000);
  const key = toSteamId3(STEAM);
  async function run(lock) {
    const applied = [];
    const db = withIdentities(createDb([
      [/FROM locked_launch_sessions[\s\S]*LIMIT \$1/, () => ({ rows: [session()] })],
      [/peen_fortress_rules/, () => ({ rows: [] })],
      [/peen_fortress_cursors/, () => ({ rows: [{ last_log_id: 0, last_demo_id: 0 }] })],
      [/INSERT INTO chasterstrike.peen_fortress_matches/, () => ({ rows: [{ id: 'match-verified' }] })],
      [/SET action_status = 'applying'/, () => ({ rows: [{ id: 'match-verified', account_id: STEAM, chaster_lock_id: 'lock-1', plan: {}, applied_actions: [] }] })],
      [/action_status = 'applying'/, () => ({ rows: [{ id: 'match-verified' }] })],
      [/locked_launch_events/, () => ({ rows: [] })]
    ]), { identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] });
    const fortress = createPeenFortress({
      pool: db,
      enabled: () => true,
      adult: async () => true,
      sleep: async () => {},
      isReliefAdmin: async steamId => steamId === OTHER,
      sourceVerified: async () => ({ verified: true, verifiedBy: OTHER }),
      chasterClient: lockClient(lock),
      applyAction: async (...args) => applied.push(args),
      fetchImpl: async url => {
        const href = String(url);
        if (href.includes('/api/v1/log?')) return { ok: true, json: async () => ({ logs: [{ id: 7, date: playedAt, map: 'cp_process' }] }) };
        if (href.includes('/api/v1/log/7')) return { ok: true, json: async () => ({
          info: { map: 'cp_process', date: playedAt },
          names: { [key]: 'Wearer' },
          players: { [key]: { kills: 1, deaths: 0, class_stats: [{ type: 'scout', total_time: 120, kills: 1, deaths: 0, dmg: 10 }] } }
        }) };
        if (href.includes('api.demos.tf')) return { ok: true, json: async () => [] };
        throw new Error(href);
      }
    });
    await fortress.tick();
    const inserted = db.calls.find(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_matches'));
    return { applied, status: inserted.params[10] };
  }
  const held = await run(heldLock({ _id: 'holder' }));
  assert.equal(held.status, 'awaiting_approval');
  assert.equal(held.applied.length, 0);
  const self = await run(heldLock(null));
  assert.equal(self.status, 'pending');
  assert.equal(self.applied.length, 1);
  assert.equal(self.applied[0][2].name, 'remove_time');
});

test('staff relief approval is not served from the lock cache', async () => {
  const id = '66666666-6666-4666-8666-666666666666';
  const db = withIdentities(reliefDb(id, { keyholderChasterId: 'holder' }), {
    identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }]
  });
  const client = lockClient(heldLock({ _id: 'holder' }));
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    isReliefAdmin: async steamId => steamId === OTHER,
    chasterClient: client,
    applyAction: async () => { throw new Error('should stay recorded'); }
  });
  const first = mockRes();
  const second = mockRes();
  await fortress.approvePost({ steamId: OTHER, params: { id } }, first);
  await fortress.approvePost({ steamId: OTHER, params: { id } }, second);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.recorded, true);
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.recorded, true);
  assert.equal(client.calls, 2);
  assert.equal(db.status(), 'awaiting_approval');
});

test('several bridge events for one session fetch the lock once', async () => {
  const events = [1, 2].map(id => ({
    id, event_type: 'tf2.death', session_id: 'sess-1', account_id: STEAM, chaster_lock_id: 'lock-1',
    started_at: new Date().toISOString(), steam_id: STEAM,
    payload: { steamId: STEAM, role: 'victim', weapon: 'knife' }
  }));
  let eventReads = 0;
  const db = withIdentities(createDb([
    [/FROM locked_launch_sessions[\s\S]*LIMIT \$1/, () => ({ rows: [] })],
    [/peen_fortress_rules/, () => ({ rows: [] })],
    [/FROM locked_launch_events/, () => {
      eventReads += 1;
      return { rows: eventReads === 1 ? events : [] };
    }],
    [/INSERT INTO chasterstrike.peen_fortress_matches/, () => ({ rows: [{ id: 'bridge-1' }] })],
    [/SET action_status = 'applying'/, () => ({ rows: [{ id: 'bridge-1', account_id: STEAM, chaster_lock_id: 'lock-1', plan: {}, applied_actions: [] }] })],
    [/action_status = 'applying'/, () => ({ rows: [{ id: 'bridge-1' }] })]
  ]), { identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }] });
  const client = lockClient(heldLock({ _id: 'holder' }));
  const fortress = createPeenFortress({
    pool: db, enabled: () => true, adult: async () => true, sleep: async () => {},
    chasterClient: client,
    applyAction: async () => {}
  });
  await fortress.tick();
  assert.equal(client.calls, 1);
});

test('a session bridge kill is recorded and does not remove lock time', async () => {
  const event = {
    id: 9, event_type: 'tf2.death', session_id: 'sess-1', account_id: STEAM, chaster_lock_id: 'lock-1',
    started_at: new Date().toISOString(), steam_id: STEAM,
    payload: { steamId: STEAM, role: 'attacker', weapon: 'scattergun' }
  };
  const applied = [];
  const db = createDb([
    [/FROM locked_launch_sessions[\s\S]*LIMIT \$1/, () => ({ rows: [] })],
    [/peen_fortress_rules/, () => ({ rows: [] })],
    [/FROM locked_launch_events/, () => ({ rows: [event] })],
    [/INSERT INTO chasterstrike.peen_fortress_matches/, () => ({ rows: [{ id: 'bridge-1' }] })]
  ]);
  const fortress = createPeenFortress({
    pool: db, enabled: () => true, adult: async () => true, sleep: async () => {},
    applyAction: async () => applied.push('relief')
  });
  await fortress.tick();
  const inserted = db.calls.find(call => call.sql.startsWith('INSERT INTO chasterstrike.peen_fortress_matches'));
  assert.equal(inserted.params[3], 'bridge');
  assert.equal(inserted.params[10], 'awaiting_approval');
  assert.equal(applied.length, 0);
});
