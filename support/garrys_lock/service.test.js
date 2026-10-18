'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGarrysLockService } = require('./service');

const owner = '76561198000000001';
const other = '76561198000000002';
const holder = '76561198000000003';

function session(overrides = {}) {
  return {
    id: 'session-1',
    account_id: owner,
    game_id: 'gmod',
    status: 'active',
    chaster_lock_id: 'lock-1',
    metadata: {
      chaster: {
        role: 'wearer',
        canRemoveTime: false,
        keyholderProfile: { id: 'kh-1' }
      }
    },
    ...overrides
  };
}

function harness() {
  const state = {
    missing: false,
    participants: new Map([['session-1', new Set([owner])]]),
    rules: new Map(),
    events: new Map(),
    eventNames: new Map(),
    eventSeq: 0,
    consequences: [],
    servers: new Map(),
    sessions: new Map([['session-1', session()]]),
    identities: new Set([`${holder}|kh-1`]),
    admins: new Set(),
    extension: null,
    applied: [],
    audits: []
  };
  function failMissing(sql) {
    if (state.missing && sql.includes('chasterstrike.')) {
      throw Object.assign(new Error(`missing ${sql.slice(0, 40)}`), { code: '42P01' });
    }
  }
  async function query(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ROLLBACK TO)\b/i.test(text) || text.includes('pg_advisory_xact_lock')) {
      return { rows: [] };
    }
    failMissing(text);
    if (text.includes('timed out before Chaster')) {
      const cutoff = Date.now() - 10 * 60 * 1000;
      for (const row of state.consequences) {
        if (row.status === 'processing' && row.updated_at.getTime() < cutoff) {
          row.status = 'failed';
          row.reason = 'timed out before Chaster confirmed';
          row.updated_at = new Date();
        }
      }
      return { rows: [] };
    }
    if (text.startsWith('INSERT INTO chasterstrike.garrys_lock_servers') && text.includes('verified')) {
      const current = state.servers.get(params[0]) || {};
      state.servers.set(params[0], { ...current, verified: params[1] === true, verified_by: params[2] });
      return { rows: [] };
    }
    if (text.startsWith('INSERT INTO chasterstrike.garrys_lock_servers')) {
      const current = state.servers.get(params[0]) || { verified: false };
      state.servers.set(params[0], { ...current, hostname: params[1] || current.hostname || '' });
      return { rows: [] };
    }
    if (text.startsWith('SELECT verified FROM')) {
      const row = state.servers.get(params[0]);
      return { rows: row ? [{ verified: row.verified }] : [] };
    }
    if (text.startsWith('SELECT steam_id FROM chasterstrike.garrys_lock_participants')) {
      return { rows: [...(state.participants.get(params[0]) || [])].map(steam_id => ({ steam_id })) };
    }
    if (text.startsWith('SELECT steam_id, opted_in')) {
      return { rows: [...(state.participants.get(params[0]) || [])].map(steam_id => ({ steam_id, opted_in: true, created_at: new Date() })) };
    }
    if (text.startsWith('INSERT INTO chasterstrike.garrys_lock_participants')) {
      const set = state.participants.get(params[0]) || new Set();
      set.add(params[1]);
      state.participants.set(params[0], set);
      return { rows: [] };
    }
    if (text.startsWith('DELETE FROM chasterstrike.garrys_lock_participants')) {
      state.participants.get(params[0])?.delete(params[1]);
      return { rows: [] };
    }
    if (text.startsWith('SELECT rules FROM')) {
      const rules = state.rules.get(params[0]);
      return { rows: rules ? [{ rules }] : [] };
    }
    if (text.startsWith('INSERT INTO chasterstrike.garrys_lock_rules')) {
      state.rules.set(params[0], JSON.parse(params[1]));
      return { rows: [] };
    }
    if (text.startsWith('SELECT c.action, c.minutes')) {
      const row = [...state.consequences].reverse().find(item => item.session_id === params[0] && ['applied', 'pending_approval', 'processing', 'failed'].includes(item.status));
      return { rows: row ? [{ action: row.action, minutes: row.minutes, status: row.status, event_name: row.event_name }] : [] };
    }
    if (text.startsWith('INSERT INTO chasterstrike.garrys_lock_events')) {
      const key = `${params[0]}|${params[1]}`;
      if (state.events.has(key)) return { rows: [] };
      const id = ++state.eventSeq;
      const payload = JSON.parse(params[6]);
      state.events.set(key, { id, name: params[2], steam: params[3], payload, gamemode: params[4] });
      state.eventNames.set(id, params[2]);
      return { rows: [{ id }] };
    }
    if (text.startsWith('SELECT 1 FROM chasterstrike.garrys_lock_consequences')) {
      const cutoff = Date.now() - params[3] * 1000;
      const hit = state.consequences.some(row => row.session_id === params[0] && row.rule_id === params[1]
        && (row.steam_id || '') === params[2]
        && ['applied', 'processing', 'pending_approval'].includes(row.status)
        && row.created_at.getTime() > cutoff);
      return { rows: hit ? [{ '?column?': 1 }] : [] };
    }
    if (text.startsWith('SELECT COUNT(*)')) {
      const cutoff = Date.now() - 60 * 60 * 1000;
      const count = state.consequences.filter(row => row.session_id === params[0] && row.rule_id === params[1]
        && ['applied', 'processing', 'pending_approval'].includes(row.status)
        && row.created_at.getTime() > cutoff).length;
      return { rows: [{ count }] };
    }
    if (text.startsWith('SELECT COALESCE(SUM(minutes)')) {
      const cutoff = Date.now() - 60 * 60 * 1000;
      const minutes = state.consequences.filter(row => row.session_id === params[0] && row.action === params[1]
        && ['applied', 'processing', 'pending_approval'].includes(row.status)
        && row.created_at.getTime() > cutoff)
        .reduce((sum, row) => sum + row.minutes, 0);
      return { rows: [{ minutes }] };
    }
    if (text.startsWith('INSERT INTO chasterstrike.garrys_lock_consequences')) {
      const row = {
        id: `00000000-0000-4000-8000-${String(state.consequences.length + 1).padStart(12, '0')}`,
        session_id: params[0],
        event_id: params[1],
        rule_id: params[2],
        action: params[3],
        minutes: params[4],
        seconds: params[5],
        status: params[6],
        reason: params[7],
        steam_id: params[8],
        event_name: state.eventNames.get(params[1]) || '',
        created_at: new Date(),
        updated_at: new Date()
      };
      state.consequences.push(row);
      return { rows: [{ id: row.id, status: row.status }] };
    }
    if (text.includes("SET status = 'rejected'")) {
      const row = state.consequences.find(item => item.id === params[0] && item.session_id === params[1] && item.status === 'pending_approval');
      if (!row) return { rows: [] };
      row.status = 'rejected';
      row.updated_at = new Date();
      return { rows: [{ id: row.id, status: 'rejected' }] };
    }
    if (text.includes("SET status = 'processing'")) {
      const row = state.consequences.find(item => item.id === params[0] && item.session_id === params[1] && item.status === 'pending_approval');
      if (!row) return { rows: [] };
      row.status = 'processing';
      row.decided_by = params[2];
      row.updated_at = new Date();
      return { rows: [{ ...row }] };
    }
    if (text.startsWith('UPDATE chasterstrike.garrys_lock_consequences')) {
      const row = state.consequences.find(item => item.id === params[0] && item.status === 'processing');
      if (!row) return { rows: [] };
      row.status = params[1];
      row.reason = params[2];
      row.updated_at = new Date();
      return { rows: [{ id: row.id }] };
    }
    if (text.startsWith('SELECT c.id, c.action')) {
      return {
        rows: state.consequences.filter(row => row.session_id === params[0]).map(row => ({
          id: row.id,
          action: row.action,
          minutes: row.minutes,
          status: row.status,
          reason: row.reason,
          rule_id: row.rule_id,
          created_at: row.created_at,
          event_name: row.event_name
        }))
      };
    }
    if (text.startsWith('SELECT * FROM chasterstrike.garrys_lock_consequences')) {
      return { rows: state.consequences.filter(row => row.id === params[0] && row.session_id === params[1]) };
    }
    if (text.includes('FROM auth_identities') && text.includes('account_id = $1')) {
      return { rows: state.identities.has(`${params[0]}|${params[1]}`) ? [{ '?column?': 1 }] : [] };
    }
    if (text.includes('FROM auth_identities')) {
      const linked = [...state.identities].some(entry => entry.endsWith(`|${params[0]}`));
      return { rows: linked ? [{ '?column?': 1 }] : [] };
    }
    if (text.includes('OR EXISTS')) {
      const rows = [...state.sessions.values()].filter(row => row.game_id === 'gmod' && ['created', 'active'].includes(row.status)
        && (row.account_id === params[0] || state.participants.get(row.id)?.has(params[0])));
      return { rows: rows.slice(0, 1).map(row => ({ id: row.id })) };
    }
    if (text.includes("game_id = 'gmod'") && text.includes('account_id = $1')) {
      const rows = [...state.sessions.values()].filter(row => row.account_id === params[0] && row.game_id === 'gmod' && ['created', 'active'].includes(row.status));
      return { rows: rows.slice(0, 1).map(row => ({ id: row.id })) };
    }
    if (text.includes('jsonb_array_length')) {
      const rules = state.rules.get(params[0]) || [];
      return { rows: [{ count: rules.length }] };
    }
    if (text.includes('account_id = $2')) {
      const row = state.sessions.get(params[0]);
      return { rows: row && row.account_id === params[1] ? [row] : [] };
    }
    if (text.startsWith('SELECT * FROM locked_launch_sessions')) {
      const row = state.sessions.get(params[0]);
      return { rows: row ? [row] : [] };
    }
    throw new Error(`Unexpected SQL: ${text}`);
  }
  const client = { query, release() {} };
  const pool = { query, async connect() { return client; } };
  const service = createGarrysLockService({
    pool,
    applyAction: async (...args) => {
      if (state.applyError) throw new Error(state.applyError);
      state.applied.push(args);
    },
    findExtensionSession: async () => state.extension,
    isAdmin: async steamId => state.admins.has(steamId),
    recordAudit: async (...args) => { state.audits.push(args); }
  });
  return { state, service, pool };
}

function death(id = 'death-0001', steamId = owner) {
  return {
    gamemode: 'darkrp',
    variant: 'starwarsrp',
    events: [{ id, event: 'player.died', steamId, payload: { weapon: 'weapon_crowbar', attacker: other } }]
  };
}

function res() {
  return {
    statusCode: 200,
    body: null,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; }
  };
}

test('opted-in penalties apply once and a forged or duplicate event does not', async () => {
  const { state, service } = harness();
  state.rules.set('session-1', [{
    id: 'death', event: 'player.died', action: 'add_time', minutes: 5,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  }]);
  const first = await service.ingest(session(), death(), {});
  assert.equal(first.status, 200);
  assert.equal(first.body.results[0].disposition, 'recorded');
  assert.equal(first.body.results[0].consequences[0].status, 'applied');
  assert.equal(state.applied.length, 1);
  assert.deepEqual(state.applied[0][2], { name: 'add_time', seconds: 300 });
  assert.equal(state.events.get(`session-1|death-0001`).payload.attacker, '');
  const again = await service.ingest(session(), death(), {});
  assert.equal(again.body.results[0].disposition, 'duplicate');
  assert.equal(state.applied.length, 1);
  const forged = await service.ingest(session(), death('death-0002', other), {});
  assert.equal(forged.body.results[0].disposition, 'ignored');
  assert.equal(state.events.has('session-1|death-0002'), false);
  assert.equal(state.applied.length, 1);
});

test('time removal waits for a keyholder unless an admin verified the server', async () => {
  const { state, service } = harness();
  state.rules.set('session-1', [{
    id: 'relief', event: 'player.died', action: 'remove_time', minutes: 2,
    cooldown_s: 0, cap_per_hour: 0, requires_approval: false, gamemode: 'darkrp', conditions: {}
  }]);
  const pending = await service.ingest(session(), death(), { serverKey: 'bad' });
  assert.equal(pending.body.results[0].consequences[0].status, 'pending_approval');
  assert.equal(state.applied.length, 0);
  assert.equal(state.servers.has('bad'), false);
  state.servers.set('verified-server', { verified: true });
  const applied = await service.ingest(session(), death('death-0002'), { serverKey: 'verified-server', hostname: 'lock-box' });
  assert.equal(applied.body.results[0].consequences[0].status, 'applied');
  assert.equal(state.applied[0][2].name, 'remove_time');
  assert.equal(state.servers.get('verified-server').verified, true);
  state.rules.set('session-1', [{
    id: 'held', event: 'player.died', action: 'remove_time', minutes: 2,
    cooldown_s: 0, cap_per_hour: 0, requires_approval: true, gamemode: '', conditions: {}
  }]);
  const held = await service.ingest(session(), death('death-0003'), { serverKey: 'verified-server' });
  assert.equal(held.body.results[0].consequences[0].status, 'pending_approval');
});

test('a wearer cannot approve removal and a linked keyholder can', async () => {
  const { state, service } = harness();
  state.rules.set('session-1', [{
    id: 'relief', event: 'round.ended', action: 'remove_time', minutes: 2,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  }]);
  const pending = await service.ingest(session(), { events: [{ id: 'round-0001', event: 'round.ended' }] }, {});
  const consequenceId = pending.body.results[0].consequences[0].id;
  assert.equal(pending.body.results[0].consequences[0].status, 'pending_approval');
  const denied = res();
  await service.httpApprove({ steamId: owner, params: { id: 'session-1', consequenceId } }, denied);
  assert.equal(denied.statusCode, 403);
  assert.equal(state.applied.length, 0);
  state.extension = { session_id: 'ext-1' };
  const approved = res();
  await service.httpApprove({ steamId: holder, params: { id: 'session-1', consequenceId } }, approved);
  assert.equal(approved.body.consequence.status, 'applied');
  assert.equal(state.applied[0][0], owner);
  assert.equal(state.applied[0][3], 'ext-1');
});

test('only an admin can mark a server verified', async () => {
  const { state, service } = harness();
  const denied = res();
  await service.httpVerifyServer({ steamId: owner, params: { serverKey: 'server-key' }, body: { verified: true } }, denied);
  assert.equal(denied.statusCode, 403);
  assert.equal(state.servers.has('server-key'), false);
  state.admins.add(owner);
  const allowed = res();
  await service.httpVerifyServer({ steamId: owner, params: { serverKey: 'server-key' }, body: { verified: true } }, allowed);
  assert.equal(allowed.body.verified, true);
  assert.equal(state.servers.get('server-key').verified, true);
});

test('missing rules tables fail closed on the bridge and refuse new events', async () => {
  const { state, service } = harness();
  state.missing = true;
  const extras = await service.bridgeExtras(session(), { serverKey: 'server-key' });
  assert.deepEqual(extras, { optedIn: [], rules: [], lastConsequence: null });
  const outcome = await service.ingest(session(), death(), {});
  assert.equal(outcome.status, 503);
  assert.equal(state.applied.length, 0);
  await assert.doesNotReject(() => service.seedParticipant({ query: async sql => {
    if (sql.includes('chasterstrike.')) throw Object.assign(new Error('missing'), { code: '42P01' });
    return { rows: [] };
  } }, 'session-1', owner));
});

test('cooldown, hourly cap, and the server backstop skip without calling Chaster', async () => {
  const { state, service } = harness();
  state.rules.set('session-1', [{
    id: 'death', event: 'player.died', action: 'add_time', minutes: 5,
    cooldown_s: 60, cap_per_hour: 1, requires_approval: false, gamemode: '', conditions: {}
  }]);
  const first = await service.ingest(session(), death(), {});
  assert.equal(first.body.results[0].consequences[0].status, 'applied');
  const cooled = await service.ingest(session(), death('death-0002'), {});
  assert.equal(cooled.body.results[0].consequences[0].status, 'skipped');
  assert.equal(cooled.body.results[0].consequences[0].status === 'skipped' && state.consequences.at(-1).reason, 'cooldown');
  state.consequences[0].created_at = new Date(Date.now() - 120000);
  const capped = await service.ingest(session(), death('death-0003'), {});
  assert.equal(state.consequences.at(-1).reason, 'hourly cap');
  state.rules.get('session-1')[0].cap_per_hour = 0;
  state.rules.get('session-1')[0].cooldown_s = 0;
  const previous = process.env.GARRYS_LOCK_HOUR_CAP_MINUTES;
  process.env.GARRYS_LOCK_HOUR_CAP_MINUTES = '6';
  try {
    const backed = await service.ingest(session(), death('death-0004'), {});
    assert.equal(backed.body.results[0].consequences[0].status, 'skipped');
    assert.equal(state.consequences.at(-1).reason, 'server hourly backstop');
  } finally {
    if (previous == null) delete process.env.GARRYS_LOCK_HOUR_CAP_MINUTES;
    else process.env.GARRYS_LOCK_HOUR_CAP_MINUTES = previous;
  }
  assert.equal(state.applied.length, 1);
});

test('a Chaster timeout is not retried, and a legacy event still gets its own id', async () => {
  const { state, service } = harness();
  state.applyError = 'Chaster timed out';
  state.rules.set('session-1', [{
    id: 'death', event: 'player.died', action: 'add_time', minutes: 1,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  }]);
  const failed = await service.ingest(session(), { eventType: 'player.died', steamId: owner, payload: { weapon: 'crowbar' } }, {});
  assert.equal(failed.body.results[0].disposition, 'recorded');
  assert.equal(failed.body.results[0].consequences[0].status, 'failed');
  assert.match(state.consequences[0].reason, /timed out/);
  const retry = await service.ingest(session(), { events: [{ id: failed.body.results[0].id, event: 'player.died', steamId: owner }] }, {});
  assert.equal(retry.body.results[0].disposition, 'duplicate');
  assert.equal(state.consequences.filter(row => row.status === 'failed').length, 1);
  assert.equal(state.applied.length, 0);
});

test('bridge summaries omit conditions and status can see an opted-in player', async () => {
  const { state, service } = harness();
  state.rules.set('session-1', [{
    id: 'death', event: 'player.died', action: 'add_time', minutes: 5, conditions: { headshot: true }
  }]);
  state.consequences.push({
    id: '00000000-0000-4000-8000-000000000099',
    session_id: 'session-1',
    action: 'add_time',
    minutes: 5,
    status: 'applied',
    event_name: 'player.died',
    steam_id: owner,
    created_at: new Date(),
    updated_at: new Date()
  });
  const extras = await service.bridgeExtras(session(), {});
  assert.deepEqual(extras.rules, [{ event: 'player.died', action: 'add_time', minutes: 5 }]);
  assert.equal(extras.lastConsequence.steamId, undefined);
  assert.equal(extras.lastConsequence.status, 'applied');
  assert.deepEqual(await service.statusForSteam(owner), { active: true, ruleCount: 1 });
  state.participants.get('session-1').add(other);
  assert.deepEqual(await service.statusForSteam(other), { active: true, ruleCount: 1 });
  assert.equal(await service.statusForSteam('76561198000000009'), null);
});

test('approving the same consequence twice applies it once', async () => {
  const { state, service } = harness();
  state.rules.set('session-1', [{
    id: 'relief', event: 'round.ended', action: 'remove_time', minutes: 2,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  }]);
  const pending = await service.ingest(session(), { events: [{ id: 'round-0009', event: 'round.ended' }] }, {});
  const consequenceId = pending.body.results[0].consequences[0].id;
  assert.equal(pending.body.results[0].consequences[0].status, 'pending_approval');
  const first = res();
  await service.httpApprove({ steamId: holder, params: { id: 'session-1', consequenceId } }, first);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.consequence.status, 'applied');
  const second = res();
  await service.httpApprove({ steamId: holder, params: { id: 'session-1', consequenceId } }, second);
  assert.equal(second.statusCode, 409);
  assert.equal(state.applied.length, 1);
  const rejected = res();
  await service.httpReject({ steamId: holder, params: { id: 'session-1', consequenceId } }, rejected);
  assert.equal(rejected.statusCode, 409);
  assert.equal(state.consequences[0].status, 'applied');
});

function reliefRule() {
  return {
    id: 'relief', event: 'round.ended', action: 'remove_time', minutes: 2,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  };
}

test('a wearer cannot self-approve a keyholder lock, staff can, and a self-lock wearer can', async () => {
  const { state, service } = harness();
  state.sessions.set('session-1', session({
    metadata: {
      chaster: {
        role: 'wearer',
        canRemoveTime: true,
        wearerProfile: { id: 'wearer-1' },
        keyholderProfile: { id: 'kh-1' }
      }
    }
  }));
  state.rules.set('session-1', [reliefRule()]);
  const pending = await service.ingest(session(state.sessions.get('session-1')), { events: [{ id: 'round-0011', event: 'round.ended' }] }, {});
  const consequenceId = pending.body.results[0].consequences[0].id;
  assert.equal(pending.body.results[0].consequences[0].status, 'pending_approval');
  const wearer = res();
  await service.httpApprove({ steamId: owner, params: { id: 'session-1', consequenceId } }, wearer);
  assert.equal(wearer.statusCode, 403);
  assert.equal(state.applied.length, 0);
  const wearerRules = res();
  await service.httpPutRules({
    steamId: owner,
    params: { id: 'session-1' },
    body: { rules: [{ event: 'player.died', action: 'remove_time', minutes: 5 }] }
  }, wearerRules);
  assert.equal(wearerRules.statusCode, 403);
  assert.equal(state.rules.get('session-1')[0].id, 'relief');
  state.admins.add(other);
  const staffRules = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: 'session-1' },
    body: { rules: [reliefRule()] }
  }, staffRules);
  assert.equal(staffRules.statusCode, 200);
  const staff = res();
  await service.httpApprove({ steamId: other, params: { id: 'session-1', consequenceId } }, staff);
  assert.equal(staff.statusCode, 200);
  assert.equal(staff.body.consequence.status, 'applied');
  assert.equal(state.applied.length, 1);

  const selfLock = harness();
  selfLock.state.sessions.set('session-1', session({
    metadata: { chaster: { role: 'wearer', canRemoveTime: true, wearerProfile: { id: 'wearer-1' } } }
  }));
  selfLock.state.identities.clear();
  selfLock.state.rules.set('session-1', [reliefRule()]);
  const selfPending = await selfLock.service.ingest(selfLock.state.sessions.get('session-1'), { events: [{ id: 'round-0012', event: 'round.ended' }] }, {});
  assert.equal(selfPending.body.results[0].consequences[0].status, 'pending_approval');
  const selfRules = res();
  await selfLock.service.httpPutRules({
    steamId: owner,
    params: { id: 'session-1' },
    body: { rules: [{ event: 'round.ended', action: 'remove_time', minutes: 1 }] }
  }, selfRules);
  assert.equal(selfRules.statusCode, 200);
  const selfApproved = res();
  await selfLock.service.httpApprove({
    steamId: owner,
    params: { id: 'session-1', consequenceId: selfPending.body.results[0].consequences[0].id }
  }, selfApproved);
  assert.equal(selfApproved.statusCode, 200);
  assert.equal(selfApproved.body.consequence.status, 'applied');
  assert.equal(selfLock.state.applied.length, 1);
});

test('relief from an unverified server is not applied when the keyholder is not linked', async () => {
  const { state, service } = harness();
  state.sessions.set('session-1', session({
    metadata: {
      chaster: {
        role: 'wearer',
        canRemoveTime: true,
        wearerProfile: { id: 'wearer-1' },
        keyholderProfile: { id: 'kh-unlinked' }
      }
    }
  }));
  state.identities.clear();
  state.rules.set('session-1', [reliefRule()]);
  const recorded = await service.ingest(state.sessions.get('session-1'), { events: [{ id: 'round-0013', event: 'round.ended' }] }, {});
  assert.equal(recorded.body.results[0].consequences[0].status, 'skipped');
  assert.equal(state.consequences[0].reason, 'keyholder identity could not be verified');
  assert.equal(state.applied.length, 0);
  state.admins.add(other);
  const staff = res();
  await service.httpApprove({
    steamId: other,
    params: { id: 'session-1', consequenceId: state.consequences[0].id }
  }, staff);
  assert.equal(staff.statusCode, 409);
  assert.equal(state.applied.length, 0);
  assert.equal(state.consequences[0].status, 'skipped');
});

test('processing rows older than ten minutes are failed and not sent to Chaster again', async () => {
  const { state, service } = harness();
  state.consequences.push({
    id: '00000000-0000-4000-8000-000000000077',
    session_id: 'session-1',
    action: 'add_time',
    minutes: 5,
    status: 'processing',
    reason: 'penalty',
    event_name: 'player.died',
    created_at: new Date(Date.now() - 11 * 60 * 1000),
    updated_at: new Date(Date.now() - 11 * 60 * 1000)
  });
  await service.ingest(session(), { events: [] }, {});
  assert.equal(state.consequences[0].status, 'failed');
  assert.match(state.consequences[0].reason, /timed out before Chaster confirmed/);
  assert.equal(state.applied.length, 0);
  const again = res();
  await service.httpApprove({
    steamId: holder,
    params: { id: 'session-1', consequenceId: '00000000-0000-4000-8000-000000000077' }
  }, again);
  assert.equal(again.statusCode, 409);
  assert.equal(state.applied.length, 0);
  assert.equal(state.consequences[0].status, 'failed');
});
