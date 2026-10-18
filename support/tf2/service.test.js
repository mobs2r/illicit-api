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
        return { rows: [{ id, account_id: STEAM, action_status: seen, plan, applied_actions: [], chaster_lock_id: 'lock-1' }] };
      }
      if (sql.includes("SET action_status = 'applying'")) {
        if (status !== 'awaiting_approval') return { rows: [] };
        status = 'applying';
        return { rows: [{ id, account_id: STEAM, plan, applied_actions: [], chaster_lock_id: 'lock-1' }] };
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
    pool: withIdentities(db, { identities: [{ account_id: STEAM, provider_user_id: 'holder' }] }),
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' }, 'holder')),
    applyAction: async () => { applies += 1; }
  });
  const req = { steamId: STEAM, params: { id } };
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
        return { rows: [{ id, account_id: STEAM, action_status: status, plan, applied_actions: [], chaster_lock_id: 'lock-1' }] };
      }
      if (sql.includes("SET action_status = 'applying'")) {
        if (status !== 'awaiting_approval') return { rows: [] };
        status = 'applying';
        return { rows: [{ id, account_id: STEAM, plan, applied_actions: [], chaster_lock_id: 'lock-1' }] };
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
    pool: withIdentities(db, { identities: [{ account_id: STEAM, provider_user_id: 'holder' }] }),
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' }, 'holder')),
    applyAction: async () => { applies += 1; throw new Error('Chaster rejected the action'); }
  });
  const res = mockRes();
  await fortress.approvePost({ steamId: STEAM, params: { id } }, res);
  assert.equal(res.statusCode, 502);
  assert.equal(status, 'failed');
  assert.equal(applies, 1);
  const retry = mockRes();
  await fortress.approvePost({ steamId: STEAM, params: { id } }, retry);
  assert.equal(retry.statusCode, 409);
  assert.equal(applies, 1);
});

function reliefDb(matchId) {
  let status = 'awaiting_approval';
  const calls = [];
  const plan = { heldActions: [{ name: 'remove_time', seconds: -60 }], actions: [{ name: 'remove_time', seconds: -60 }] };
  return {
    calls,
    status: () => status,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('SELECT m.id')) {
        return { rows: [{ id: matchId, account_id: STEAM, action_status: status, plan, applied_actions: [], chaster_lock_id: 'lock-1' }] };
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

test('a locked wearer cannot edit rules, and approval is recorded without applying', async () => {
  const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const db = withIdentities(reliefDb(id), {
    identities: [{ account_id: STEAM, provider_user_id: 'wearer-chaster' }]
  });
  const applied = [];
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' })),
    applyAction: async () => applied.push('wearer')
  });
  const rules = mockRes();
  await fortress.rulesPut({ steamId: STEAM, body: { rules: { deathSeconds: 30 } } }, rules);
  assert.equal(rules.statusCode, 403);
  const res = mockRes();
  await fortress.approvePost({ steamId: STEAM, params: { id } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.recorded, true);
  assert.equal(res.body.remoteLockChanged, false);
  assert.equal(applied.length, 0);
  assert.equal(db.status(), 'awaiting_approval');
  assert.equal(db.calls.some(call => call.sql.includes("SET action_status = 'applying'")), false);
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
    chasterClient: lockClient(heldLock({ _id: 'holder' })),
    applyAction: async (...args) => applied.push(args)
  });
  const rules = mockRes();
  await fortress.rulesPut({ steamId: OTHER, body: { rules: { deathSeconds: 30 } } }, rules);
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

test('a failed re-check after the claim puts relief back to awaiting approval', async () => {
  const id = '22222222-2222-4222-8222-222222222222';
  const db = withIdentities(reliefDb(id), {
    identities: [{ account_id: STEAM, provider_user_id: 'holder' }]
  });
  const applied = [];
  const fortress = createPeenFortress({
    pool: db,
    adult: async () => true,
    chasterClient: lockClient(heldLock({ _id: 'holder' }, 'holder'), { failAt: 2 }),
    applyAction: async () => applied.push('late')
  });
  const res = mockRes();
  await fortress.approvePost({ steamId: STEAM, params: { id } }, res);
  assert.equal(res.body.recorded, true);
  assert.equal(res.body.remoteLockChanged, false);
  assert.equal(applied.length, 0);
  assert.equal(db.status(), 'awaiting_approval');
  assert.equal(db.calls.some(call => call.sql.includes("SET action_status = 'applying'")), true);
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
