'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGarrysLockService, hashServerSecret } = require('./service');

const owner = '76561198000000001';
const other = '76561198000000002';
const holder = '76561198000000003';
const serverOwner = '76561198000000009';
const serverSecret = 'community-server-secret';

function session(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    account_id: owner,
    game_id: 'gmod',
    status: 'active',
    chaster_lock_id: 'lock-1',
    started_at: '2026-10-18T00:00:00Z',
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
    participants: new Map([['11111111-1111-4111-8111-111111111111', new Set([owner])]]),
    rules: new Map(),
    snapshots: new Map(),
    keyholders: new Map(),
    accountRules: null,
    lockConfig: null,
    staleSnapshotWrite: false,
    events: new Map(),
    eventNames: new Map(),
    eventSeq: 0,
    consequences: [],
    servers: new Map([[hashServerSecret(serverSecret), {
      server_key: 'community-server',
      account_id: serverOwner,
      secret_hash: hashServerSecret(serverSecret),
      verified: false,
      hostname: ''
    }]]),
    sessions: new Map([['11111111-1111-4111-8111-111111111111', session()]]),
    identities: new Set([`${owner}|wearer-chaster`, `${holder}|kh-1`]),
    lock: { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: { _id: 'kh-1' } },
    lockError: null,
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
      if (text.startsWith('BEGIN')) {
        state.trace = state.trace || [];
        state.trace.push('begin');
      }
      return { rows: [] };
    }
    failMissing(text);
    if (text.includes('timed out before Chaster')) {
      state.expireCalls = (state.expireCalls || 0) + 1;
      const cutoff = Date.now() - 5 * 60 * 1000;
      for (const row of state.consequences) {
        if (row.status === 'applying' && row.updated_at.getTime() < cutoff) {
          row.status = 'apply_unknown';
          row.reason = 'timed out before Chaster confirmed';
          row.updated_at = new Date();
        }
      }
      return { rows: [] };
    }
    if (text.startsWith('INSERT INTO chasterstrike.garrys_lock_servers')) {
      state.servers.set(params[2], {
        server_key: params[0],
        account_id: params[1],
        secret_hash: params[2],
        verified: false,
        hostname: params[3] || ''
      });
      return { rows: [] };
    }
    if (text.startsWith('UPDATE chasterstrike.garrys_lock_servers') && text.includes('verified = $2')) {
      const row = [...state.servers.values()].find(item => item.server_key === params[0]);
      if (!row) return { rows: [] };
      row.verified = params[1] === true;
      row.verified_by = params[2];
      return { rows: [{ server_key: row.server_key, account_id: row.account_id, verified: row.verified }] };
    }
    if (text.startsWith('UPDATE chasterstrike.garrys_lock_servers')) {
      const row = [...state.servers.values()].find(item => item.server_key === params[0]);
      if (row) row.hostname = params[1] || row.hostname || '';
      return { rows: [] };
    }
    if (text.includes('secret_hash = $1')) {
      const row = state.servers.get(params[0]);
      return { rows: row ? [{ ...row }] : [] };
    }
    if (text.startsWith('SELECT server_key, account_id') && text.includes('server_key = $1')) {
      const row = [...state.servers.values()].find(item => item.server_key === params[0]);
      return { rows: row ? [{ ...row }] : [] };
    }
    if (text.includes('garrys-lock-server-count')) {
      const count = [...state.servers.values()].filter(row => row.account_id === params[0]).length;
      return { rows: [{ count }] };
    }
    if (text.includes('garrys-lock-confirm-participant')) {
      const pending = state.pending?.get(params[0]);
      const set = state.participants.get(params[0]) || new Set();
      if (pending?.has(params[1])) {
        pending.delete(params[1]);
        set.add(params[1]);
        state.participants.set(params[0], set);
        return { rows: [{ steam_id: params[1] }] };
      }
      if (set.has(params[1])) return { rows: [{ steam_id: params[1] }] };
      return { rows: [] };
    }
    if (text.includes('garrys-lock-pending-invites')) {
      const rows = [];
      for (const [sessionId, steamIds] of state.pending || []) {
        const row = state.sessions.get(sessionId);
        if (!row || row.game_id !== 'gmod' || !['created', 'active'].includes(row.status)) continue;
        if (steamIds.has(params[0])) rows.push({ session_id: sessionId });
      }
      return { rows: rows.slice(0, 5) };
    }
    if (text.includes('garrys-lock-remember-keyholder')) {
      if (params[1] && !state.keyholders.get(params[0])) state.keyholders.set(params[0], params[1]);
      return { rows: [] };
    }
    if (text.includes('garrys-lock-session-lock')) {
      const row = state.sessions.get(params[0]);
      return { rows: row ? [{ chaster_lock_id: row.chaster_lock_id }] : [] };
    }
    if (text.includes('garrys-lock-keyholder-snapshot')) {
      const rows = [...state.sessions.values()].filter(row => row.account_id === params[0]
        && row.game_id === 'gmod'
        && row.id !== params[2]
        && state.snapshots.has(row.id)
        && (state.keyholders.get(row.id) === params[1]
          || state.consequences.some(item => item.session_id === row.id && item.keyholder_chaster_id === params[1])));
      rows.sort((left, right) => new Date(right.started_at || 0) - new Date(left.started_at || 0));
      const row = rows[0];
      if (!row) return { rows: [] };
      return { rows: [{ snapshot: state.snapshots.get(row.id), keyholder_chaster_id: state.keyholders.get(row.id) || params[1] }] };
    }
    if (text.includes('garrys-lock-newest-keyholder')) {
      const rows = [...state.sessions.values()].filter(row => row.account_id === params[0]
        && row.game_id === 'gmod'
        && row.id !== params[1]
        && state.snapshots.has(row.id)
        && (state.keyholders.get(row.id)
          || state.consequences.some(item => item.session_id === row.id && item.keyholder_chaster_id)));
      rows.sort((left, right) => new Date(right.started_at || 0) - new Date(left.started_at || 0));
      const row = rows[0];
      if (!row) return { rows: [] };
      const fromConsequence = state.consequences.find(item => item.session_id === row.id && item.keyholder_chaster_id);
      return {
        rows: [{
          snapshot: state.snapshots.get(row.id),
          keyholder_chaster_id: state.keyholders.get(row.id) || fromConsequence?.keyholder_chaster_id || null
        }]
      };
    }
    if (text.includes('garrys-lock-any-keyholder')) {
      if (state.anyKeyholderError) throw new Error('keyholder lookup failed');
      const hit = [...state.sessions.values()].some(row => row.account_id === params[0] && row.game_id === 'gmod'
        && (state.keyholders.get(row.id)
          || state.consequences.some(item => item.session_id === row.id && item.keyholder_chaster_id)));
      return { rows: hit ? [{ '?column?': 1 }] : [] };
    }
    if (text.includes('garrys-lock-copy-prior')) {
      if (!state.snapshots.has(params[0])) {
        const parsed = JSON.parse(params[1]);
        state.rules.set(params[0], parsed);
        state.snapshots.set(params[0], JSON.parse(params[1]));
      }
      if (params[2] && !state.keyholders.get(params[0])) state.keyholders.set(params[0], params[2]);
      return { rows: [] };
    }
    if (text.includes('garrys-lock-fill-account')) {
      if (!state.snapshots.has(params[0])) {
        const parsed = JSON.parse(params[1]);
        state.rules.set(params[0], parsed);
        state.snapshots.set(params[0], JSON.parse(params[1]));
      }
      if (params[2] && !state.keyholders.get(params[0])) state.keyholders.set(params[0], params[2]);
      return { rows: [] };
    }
    if (text.includes('garrys-lock-cas-rules')) {
      const next = JSON.parse(params[1]);
      if (!state.rules.has(params[0]) && !state.snapshots.has(params[0])) {
        state.rules.set(params[0], next);
        state.snapshots.set(params[0], JSON.parse(params[1]));
        return { rows: [{ session_id: params[0] }] };
      }
      if (state.staleSnapshotWrite) return { rows: [] };
      const expected = params[2] == null ? null : JSON.parse(params[2]);
      const current = state.snapshots.has(params[0]) ? state.snapshots.get(params[0]) : null;
      if (JSON.stringify(current) !== JSON.stringify(expected)) return { rows: [] };
      state.rules.set(params[0], next);
      state.snapshots.set(params[0], JSON.parse(params[1]));
      return { rows: [{ session_id: params[0] }] };
    }
    if (text.includes('garrys-lock-save-account')) {
      state.accountRules = JSON.parse(params[1]);
      return { rows: [] };
    }
    if (text.includes('garrys-lock-keyholder-session')) {
      const rows = [...state.sessions.values()].filter(row => row.game_id === 'gmod' && ['created', 'active'].includes(row.status)
        && (state.keyholders.get(row.id) === params[0]
          || state.consequences.some(item => item.session_id === row.id && item.keyholder_chaster_id === params[0])));
      rows.sort((left, right) => new Date(right.started_at || 0) - new Date(left.started_at || 0));
      return { rows: rows.slice(0, 1).map(row => ({ id: row.id })) };
    }
    if (text.includes('earlier.chaster_lock_id = current.chaster_lock_id')) {
      const current = state.sessions.get(params[0]);
      if (!current?.chaster_lock_id) return { rows: [] };
      const earlier = [...state.sessions.values()].filter(row => row.id !== current.id
        && row.account_id === current.account_id
        && row.game_id === current.game_id
        && row.chaster_lock_id === current.chaster_lock_id);
      earlier.sort((left, right) => new Date(right.started_at || 0) - new Date(left.started_at || 0));
      const row = earlier.find(item => state.snapshots.has(item.id));
      if (!row) return { rows: [] };
      return {
        rows: [{
          session_id: row.id,
          rules: state.rules.has(row.id) ? state.rules.get(row.id) : null,
          snapshot: state.snapshots.has(row.id) ? state.snapshots.get(row.id) : null,
          keyholder_chaster_id: state.keyholders.get(row.id)
            || state.consequences.find(item => item.session_id === row.id && item.keyholder_chaster_id)?.keyholder_chaster_id
            || null
        }]
      };
    }
    if (text.includes('FROM chasterstrike.garrys_lock_account_rules')) {
      return { rows: state.accountRules == null ? [] : [{ rules: state.accountRules }] };
    }
    if (text.includes('FROM locked_launch_configs')) {
      return { rows: state.lockConfig ? [{ chaster_lock_id: state.lockConfig }] : [] };
    }
    if (text.includes('keyholder_chaster_id IS NOT NULL')) {
      const keyholderId = state.keyholders.get(params[0])
        || state.consequences.find(row => row.session_id === params[0] && row.keyholder_chaster_id)?.keyholder_chaster_id
        || null;
      return { rows: keyholderId ? [{ keyholder_chaster_id: keyholderId }] : [] };
    }
    if (text.includes('keyholder_chaster_id = $2')) {
      const hit = state.consequences.some(row => row.session_id === params[0] && row.keyholder_chaster_id === params[1])
        || state.keyholders.get(params[0]) === params[1];
      return { rows: hit ? [{ '?column?': 1 }] : [] };
    }
    if (text.startsWith('SELECT steam_id FROM chasterstrike.garrys_lock_participants')) {
      return { rows: [...(state.participants.get(params[0]) || [])].map(steam_id => ({ steam_id })) };
    }
    if (text.startsWith('SELECT steam_id, opted_in')) {
      const opted = [...(state.participants.get(params[0]) || [])].map(steam_id => ({ steam_id, opted_in: true, created_at: new Date() }));
      const waiting = [...(state.pending?.get(params[0]) || [])].map(steam_id => ({ steam_id, opted_in: false, created_at: new Date() }));
      return { rows: [...opted, ...waiting] };
    }
    if (text.startsWith('INSERT INTO chasterstrike.garrys_lock_participants')) {
      const optedIn = params.length < 3 || params[2] === true;
      const set = state.participants.get(params[0]) || new Set();
      const pending = state.pending?.get(params[0]) || new Set();
      if (optedIn || set.has(params[1])) {
        set.add(params[1]);
        pending.delete(params[1]);
        state.participants.set(params[0], set);
      } else {
        pending.add(params[1]);
      }
      state.pending = state.pending || new Map();
      state.pending.set(params[0], pending);
      return { rows: [] };
    }
    if (text.startsWith('DELETE FROM chasterstrike.garrys_lock_participants')) {
      state.participants.get(params[0])?.delete(params[1]);
      state.pending?.get(params[0])?.delete(params[1]);
      return { rows: [] };
    }
    if (text.startsWith('SELECT rules')) {
      const hasRules = state.rules.has(params[0]);
      const hasSnapshot = state.snapshots.has(params[0]);
      if (!hasRules && !hasSnapshot) return { rows: [] };
      return {
        rows: [{
          rules: hasRules ? state.rules.get(params[0]) : [],
          snapshot: hasSnapshot ? state.snapshots.get(params[0]) : null
        }]
      };
    }
    if (text.startsWith('SELECT c.action, c.minutes')) {
      const row = [...state.consequences].reverse().find(item => item.session_id === params[0] && ['applied', 'pending_approval', 'applying', 'apply_unknown', 'failed'].includes(item.status));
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
        && ['applied', 'applying', 'apply_unknown', 'pending_approval'].includes(row.status)
        && row.created_at.getTime() > cutoff);
      return { rows: hit ? [{ '?column?': 1 }] : [] };
    }
    if (text.startsWith('SELECT COUNT(*)')) {
      const cutoff = Date.now() - 60 * 60 * 1000;
      const count = state.consequences.filter(row => row.session_id === params[0] && row.rule_id === params[1]
        && ['applied', 'applying', 'apply_unknown', 'pending_approval'].includes(row.status)
        && row.created_at.getTime() > cutoff).length;
      return { rows: [{ count }] };
    }
    if (text.startsWith('SELECT COALESCE(SUM(minutes)')) {
      const cutoff = Date.now() - 60 * 60 * 1000;
      const minutes = state.consequences.filter(row => row.session_id === params[0] && row.action === params[1]
        && ['applied', 'applying', 'apply_unknown', 'pending_approval'].includes(row.status)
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
        keyholder_chaster_id: params[9] || null,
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
    if (text.includes("SET status = 'applying'")) {
      const live = state.sessions.get(params[1]);
      const currentLockId = state.liveLockId || live?.chaster_lock_id;
      const row = state.consequences.find(item => item.id === params[0] && item.session_id === params[1] && item.status === 'pending_approval');
      if (!row || !live || currentLockId !== params[3]) return { rows: [] };
      row.status = 'applying';
      row.decided_by = params[2];
      row.updated_at = new Date();
      return { rows: [{ ...row }] };
    }
    if (text.startsWith('UPDATE chasterstrike.garrys_lock_consequences')) {
      if (state.finishMiss) return { rows: [] };
      const row = state.consequences.find(item => item.id === params[0] && item.status === 'applying');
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
    if (text.includes('auth_identities') && text.includes('provider_user_id = $2')) {
      return {
        rows: [...state.identities]
          .filter(entry => entry.startsWith(`${params[0]}|`) && entry.endsWith(`|${params[1]}`))
          .slice(0, 2)
          .map(entry => ({ account_id: entry.split('|')[0] }))
      };
    }
    if (text.includes('auth_identities')) {
      return {
        rows: [...state.identities]
          .filter(entry => entry.startsWith(`${params[0]}|`))
          .slice(0, 2)
          .map(entry => ({ provider_user_id: entry.split('|')[1] }))
      };
    }
    if (text.includes('FROM public.players') || text.includes('FROM players')) {
      return { rows: [{ is_admin: state.admins.has(params[0]) }] };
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
      const rules = state.snapshots.has(params[0]) ? state.snapshots.get(params[0]) : (state.rules.get(params[0]) || []);
      return { rows: [{ count: Array.isArray(rules) ? rules.length : 0 }] };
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
      if (state.applyError) throw (state.applyError instanceof Error ? state.applyError : new Error(state.applyError));
      state.applied.push(args);
    },
    findExtensionSession: async () => state.extension,
    isAdmin: async steamId => {
      state.trace = state.trace || [];
      state.trace.push('admin');
      return state.admins.has(steamId);
    },
    chasterClient: {
      async getLock(accountId, lockId) {
        state.trace = state.trace || [];
        state.trace.push('lock');
        state.lockCalls = state.lockCalls || [];
        state.lockCalls.push({ accountId, lockId });
        if (typeof state.onLock === 'function') state.onLock();
        if (state.lockError) throw new Error(state.lockError);
        return state.lock;
      }
    },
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

function authed(extra = {}) {
  return { serverSecret, ...extra };
}

test('a malformed session id is rejected before lookup', async () => {
  const { state, service } = harness();
  const response = res();
  await service.httpGetRules({ steamId: owner, params: { id: 'not-a-uuid' } }, response);
  assert.equal(response.statusCode, 400);
  assert.equal(state.trace?.includes('lock') || false, false);
});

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
  state.rules.set('11111111-1111-4111-8111-111111111111', [{
    id: 'death', event: 'player.died', action: 'add_time', minutes: 5,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  }]);
  const first = await service.ingest(session(), death(), authed());
  assert.equal(first.status, 200);
  assert.ok(state.trace.indexOf('lock') < state.trace.indexOf('begin'));
  assert.equal(first.body.results[0].disposition, 'recorded');
  assert.equal(first.body.results[0].consequences[0].status, 'applied');
  assert.equal(state.applied.length, 1);
  assert.deepEqual(state.applied[0][2], { name: 'add_time', seconds: 300 });
  assert.equal(state.events.get(`11111111-1111-4111-8111-111111111111|death-0001`).payload.attacker, '');
  const again = await service.ingest(session(), death(), authed());
  assert.equal(again.body.results[0].disposition, 'duplicate');
  assert.equal(state.applied.length, 1);
  const forged = await service.ingest(session(), death('death-0002', other), authed());
  assert.equal(forged.body.results[0].disposition, 'ignored');
  assert.equal(state.events.has('11111111-1111-4111-8111-111111111111|death-0002'), false);
  assert.equal(state.applied.length, 1);
});

test('keyholder locks never auto-apply relief and a server secret cannot be invented', async () => {
  const { state, service } = harness();
  state.rules.set('11111111-1111-4111-8111-111111111111', [{
    id: 'relief', event: 'player.died', action: 'remove_time', minutes: 2,
    cooldown_s: 0, cap_per_hour: 0, requires_approval: false, gamemode: 'darkrp', conditions: {}
  }]);
  const forged = await service.ingest(session(), death(), { serverSecret: 'bad' });
  assert.equal(forged.status, 401);
  assert.equal(state.applied.length, 0);
  assert.equal(state.servers.size, 1);
  const community = [...state.servers.values()][0];
  community.verified = true;
  const pending = await service.ingest(session(), death(), authed({ hostname: 'lock-box' }));
  assert.equal(pending.body.results[0].consequences[0].status, 'pending_approval');
  assert.equal(state.applied.length, 0);
  assert.equal(community.hostname, 'lock-box');
  const self = harness();
  const selfServer = [...self.state.servers.values()][0];
  selfServer.verified = true;
  self.state.lock = { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: null };
  self.state.rules.set('11111111-1111-4111-8111-111111111111', [{
    id: 'relief', event: 'player.died', action: 'remove_time', minutes: 2,
    cooldown_s: 0, cap_per_hour: 0, requires_approval: false, gamemode: 'darkrp', conditions: {}
  }]);
  const applied = await self.service.ingest(session(), death('death-0002'), authed());
  assert.equal(applied.body.results[0].consequences[0].status, 'applied');
  assert.equal(self.state.applied[0][0], owner);
  assert.equal(self.state.applied[0][2].name, 'remove_time');
  selfServer.account_id = owner;
  const ownLock = await self.service.ingest(session(), death('death-0003'), authed());
  assert.equal(ownLock.body.results[0].consequences[0].status, 'pending_approval');
  selfServer.account_id = serverOwner;
  selfServer.verified_by = owner;
  const verifierWears = await self.service.ingest(session(), death('death-0004'), authed());
  assert.equal(verifierWears.body.results[0].consequences[0].status, 'pending_approval');
  assert.equal(self.state.applied.length, 1);
  assert.equal(self.state.consequences[0].keyholder_chaster_id, null);
});

test('a wearer cannot approve removal and a linked keyholder can', async () => {
  const { state, service } = harness();
  state.rules.set('11111111-1111-4111-8111-111111111111', [{
    id: 'relief', event: 'round.ended', action: 'remove_time', minutes: 2,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  }]);
  const pending = await service.ingest(session(), { events: [{ id: 'round-0001', event: 'round.ended' }] }, authed());
  const consequenceId = pending.body.results[0].consequences[0].id;
  assert.equal(pending.body.results[0].consequences[0].status, 'pending_approval');
  const denied = res();
  await service.httpApprove({ steamId: owner, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, denied);
  assert.equal(denied.statusCode, 403);
  assert.equal(state.applied.length, 0);
  state.extension = { session_id: 'ext-1' };
  const approved = res();
  await service.httpApprove({ steamId: holder, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, approved);
  assert.equal(approved.body.consequence.status, 'applied');
  assert.equal(state.applied[0][0], holder);
  assert.equal(state.applied[0][3], null);
  assert.equal(state.lockCalls.at(-1).accountId, owner);
});

test('only an admin can mark a registered server verified', async () => {
  const { state, service } = harness();
  state.admins.add(owner);
  const missing = res();
  await service.httpVerifyServer({ steamId: owner, params: { serverKey: 'missing-server-id' }, body: { verified: true } }, missing);
  assert.equal(missing.statusCode, 404);
  state.admins.delete(owner);
  const denied = res();
  await service.httpVerifyServer({ steamId: owner, params: { serverKey: 'community-server' }, body: { verified: true } }, denied);
  assert.equal(denied.statusCode, 403);
  assert.equal([...state.servers.values()][0].verified, false);
  state.admins.add(owner);
  const wearing = res();
  await service.httpVerifyServer({ steamId: owner, params: { serverKey: 'community-server' }, body: { verified: true } }, wearing);
  assert.equal(wearing.statusCode, 403);
  assert.equal([...state.servers.values()][0].verified, false);
  state.admins.add(serverOwner);
  const owns = res();
  await service.httpVerifyServer({ steamId: serverOwner, params: { serverKey: 'community-server' }, body: { verified: true } }, owns);
  assert.equal(owns.statusCode, 403);
  state.admins.add(other);
  const allowed = res();
  await service.httpVerifyServer({ steamId: other, params: { serverKey: 'community-server' }, body: { verified: true } }, allowed);
  assert.equal(allowed.body.verified, true);
  assert.equal(allowed.body.accountId, serverOwner);
  assert.equal([...state.servers.values()][0].verified, true);
  assert.equal([...state.servers.values()][0].verified_by, other);
});

test('a non-gmod bridge event keeps the old audit path', async () => {
  const { state, service } = harness();
  const sessionId = '22222222-2222-4222-8222-222222222222';
  for (const gameId of ['tf2', 'css']) {
    const outcome = await service.dispatchBridgeEvent(
      session({ id: sessionId, game_id: gameId }),
      { eventType: 'Round_Win!', payload: { map: 'pl_upward' } },
      authed()
    );
    assert.equal(outcome.status, 200);
    assert.deepEqual(outcome.body, { success: true });
  }
  assert.equal(state.events.size, 0);
  assert.equal(state.consequences.length, 0);
  assert.equal(state.lockCalls, undefined);
  assert.equal(state.audits.length, 2);
  assert.equal(state.audits[0][1], sessionId);
  assert.equal(state.audits[0][2], 'round_win');
  assert.deepEqual(state.audits[0][3], { map: 'pl_upward' });
  assert.equal(state.audits[1][2], 'round_win');
  const gmod = await service.dispatchBridgeEvent(session(), { eventType: 'player.died' }, {});
  assert.equal(gmod.status, 401);
  assert.equal(state.audits.length, 2);
  assert.equal(state.events.size, 0);
});

test('registration shows the server secret once and stores only its hash', async () => {
  const { state, service } = harness();
  const created = res();
  await service.httpRegisterServer({ steamId: owner, body: { hostname: 'gm_construct' } }, created);
  assert.equal(created.statusCode, 200);
  assert.match(created.body.secret, /^[A-Za-z0-9_-]{20,}$/);
  const row = state.servers.get(hashServerSecret(created.body.secret));
  assert.equal(row.account_id, owner);
  assert.equal(row.secret_hash, hashServerSecret(created.body.secret));
  assert.equal(JSON.stringify(row).includes(created.body.secret), false);
  assert.equal(row.verified, false);
});

test('server registration is rate limited and capped per account', async () => {
  const { state, service } = harness();
  for (let index = 0; index < 5; index += 1) {
    const created = res();
    await service.httpRegisterServer({ steamId: owner, body: { hostname: 'gm_construct' } }, created);
    assert.equal(created.statusCode, 200);
  }
  const cooled = res();
  await service.httpRegisterServer({ steamId: owner, body: { hostname: 'gm_construct' } }, cooled);
  assert.equal(cooled.statusCode, 429);
  assert.match(cooled.body.error, /cooling down/);
  assert.equal([...state.servers.values()].filter(row => row.account_id === owner).length, 5);

  const capped = harness();
  for (let index = 0; index < 8; index += 1) {
    capped.state.servers.set(`hash-${index}`, {
      server_key: `server-${index}-key`,
      account_id: owner,
      secret_hash: `hash-${index}`,
      verified: false
    });
  }
  const full = res();
  await capped.service.httpRegisterServer({ steamId: owner, body: { hostname: 'gm_construct' } }, full);
  assert.equal(full.statusCode, 409);
  assert.match(full.body.error, /maximum/);
  assert.equal([...capped.state.servers.values()].filter(row => row.account_id === owner).length, 8);
});

test('an added SteamID stays pending until that account confirms', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const { state, service } = harness();
  const penalty = {
    id: 'death', event: 'player.died', action: 'add_time', minutes: 5,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  };
  state.rules.set(sessionId, [penalty]);
  state.snapshots.set(sessionId, [penalty]);
  const invited = res();
  await service.httpPostParticipant({
    steamId: owner,
    params: { id: sessionId },
    body: { steamId: other }
  }, invited);
  assert.equal(invited.statusCode, 200);
  assert.equal(invited.body.optedIn, false);
  assert.equal(invited.body.pending, true);
  assert.equal(state.participants.get(sessionId).has(other), false);
  const waiting = res();
  await service.httpStatus({ steamId: other }, waiting);
  assert.deepEqual(waiting.body.pendingInvites, [{ sessionId }]);
  const ignored = await service.ingest(session(), death('death-invite', other), authed());
  assert.equal(ignored.body.results[0].disposition, 'ignored');
  assert.equal(state.consequences.length, 0);
  const stranger = res();
  await service.httpConfirmParticipant({ steamId: holder, params: { id: sessionId } }, stranger);
  assert.equal(stranger.statusCode, 404);
  assert.equal(state.participants.get(sessionId).has(other), false);
  const confirmed = res();
  await service.httpConfirmParticipant({ steamId: other, params: { id: sessionId } }, confirmed);
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.body.optedIn, true);
  const scored = await service.ingest(session(), death('death-invite-2', other), authed());
  assert.equal(scored.body.results[0].consequences[0].status, 'applied');
  const cleared = res();
  await service.httpStatus({ steamId: other }, cleared);
  assert.deepEqual(cleared.body.pendingInvites, []);
  const self = res();
  await service.httpPostParticipant({
    steamId: owner,
    params: { id: sessionId },
    body: { steamId: owner }
  }, self);
  assert.equal(self.statusCode, 200);
  assert.equal(self.body.optedIn, true);
  assert.equal(self.body.pending, false);
});

test('missing rules tables fail closed on the bridge and refuse new events', async () => {
  const { state, service } = harness();
  state.missing = true;
  const extras = await service.bridgeExtras(session(), authed());
  assert.deepEqual(extras, { optedIn: [], rules: [], lastConsequence: null });
  const outcome = await service.ingest(session(), death(), authed());
  assert.equal(outcome.status, 503);
  assert.equal(state.applied.length, 0);
  await assert.doesNotReject(() => service.seedParticipant({ query: async sql => {
    if (sql.includes('chasterstrike.')) throw Object.assign(new Error('missing'), { code: '42P01' });
    return { rows: [] };
  } }, '11111111-1111-4111-8111-111111111111', owner));
});

test('cooldown, hourly cap, and the server backstop skip without calling Chaster', async () => {
  const { state, service } = harness();
  state.rules.set('11111111-1111-4111-8111-111111111111', [{
    id: 'death', event: 'player.died', action: 'add_time', minutes: 5,
    cooldown_s: 60, cap_per_hour: 1, requires_approval: false, gamemode: '', conditions: {}
  }]);
  const first = await service.ingest(session(), death(), authed());
  assert.equal(first.body.results[0].consequences[0].status, 'applied');
  const cooled = await service.ingest(session(), death('death-0002'), authed());
  assert.equal(cooled.body.results[0].consequences[0].status, 'skipped');
  assert.equal(cooled.body.results[0].consequences[0].status === 'skipped' && state.consequences.at(-1).reason, 'cooldown');
  state.consequences[0].created_at = new Date(Date.now() - 120000);
  const capped = await service.ingest(session(), death('death-0003'), authed());
  assert.equal(state.consequences.at(-1).reason, 'hourly cap');
  state.rules.get('11111111-1111-4111-8111-111111111111')[0].cap_per_hour = 0;
  state.rules.get('11111111-1111-4111-8111-111111111111')[0].cooldown_s = 0;
  const previous = process.env.GARRYS_LOCK_HOUR_CAP_MINUTES;
  process.env.GARRYS_LOCK_HOUR_CAP_MINUTES = '6';
  try {
    const backed = await service.ingest(session(), death('death-0004'), authed());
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
  state.rules.set('11111111-1111-4111-8111-111111111111', [{
    id: 'death', event: 'player.died', action: 'add_time', minutes: 1,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  }]);
  const failed = await service.ingest(session(), { eventType: 'player.died', steamId: owner, payload: { weapon: 'crowbar' } }, authed());
  assert.equal(failed.body.results[0].disposition, 'recorded');
  assert.equal(failed.body.results[0].consequences[0].status, 'apply_unknown');
  assert.match(state.consequences[0].reason, /timed out/);
  const retry = await service.ingest(session(), { events: [{ id: failed.body.results[0].id, event: 'player.died', steamId: owner }] }, authed());
  assert.equal(retry.body.results[0].disposition, 'duplicate');
  assert.equal(state.consequences.filter(row => row.status === 'apply_unknown').length, 1);
  assert.equal(state.applied.length, 0);
  state.applyError = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
  const reset = await service.ingest(session(), death('death-0091'), authed());
  assert.equal(reset.body.results[0].consequences[0].status, 'apply_unknown');
  state.applyError = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const aborted = await service.ingest(session(), death('death-0092'), authed());
  assert.equal(aborted.body.results[0].consequences[0].status, 'apply_unknown');
  state.applyError = 'lock rejected the change';
  const definite = await service.ingest(session(), death('death-0093'), authed());
  assert.equal(definite.body.results[0].consequences[0].status, 'failed');
  state.applyError = null;
  state.finishMiss = true;
  const missed = await service.ingest(session(), death('death-0094'), authed());
  assert.equal(missed.body.results[0].consequences[0].status, 'apply_unknown');
  assert.equal(state.consequences.at(-1).status, 'applying');
});

test('bridge summaries omit conditions and status can see an opted-in player', async () => {
  const { state, service } = harness();
  state.rules.set('11111111-1111-4111-8111-111111111111', [{
    id: 'death', event: 'player.died', action: 'add_time', minutes: 5, conditions: { headshot: true }
  }]);
  state.consequences.push({
    id: '00000000-0000-4000-8000-000000000099',
    session_id: '11111111-1111-4111-8111-111111111111',
    action: 'add_time',
    minutes: 5,
    status: 'applied',
    event_name: 'player.died',
    steam_id: owner,
    created_at: new Date(),
    updated_at: new Date()
  });
  const hidden = await service.bridgeExtras(session(), {});
  assert.deepEqual(hidden, { optedIn: [], rules: [], lastConsequence: null });
  const wrong = await service.bridgeExtras(session(), { serverSecret: 'not-the-server-secret' });
  assert.deepEqual(wrong, { optedIn: [], rules: [], lastConsequence: null });
  const extras = await service.bridgeExtras(session(), authed());
  assert.deepEqual(extras.rules, [{ event: 'player.died', action: 'add_time', minutes: 5 }]);
  assert.equal(extras.lastConsequence.steamId, undefined);
  assert.equal(extras.lastConsequence.status, 'applied');
  assert.deepEqual(await service.statusForSteam(owner), { active: true, ruleCount: 1 });
  state.participants.get('11111111-1111-4111-8111-111111111111').add(other);
  assert.deepEqual(await service.statusForSteam(other), { active: true, ruleCount: 1 });
  assert.equal(await service.statusForSteam('76561198000000009'), null);
});

test('approving the same consequence twice applies it once', async () => {
  const { state, service } = harness();
  state.rules.set('11111111-1111-4111-8111-111111111111', [{
    id: 'relief', event: 'round.ended', action: 'remove_time', minutes: 2,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  }]);
  const pending = await service.ingest(session(), { events: [{ id: 'round-0009', event: 'round.ended' }] }, authed());
  const consequenceId = pending.body.results[0].consequences[0].id;
  assert.equal(pending.body.results[0].consequences[0].status, 'pending_approval');
  const first = res();
  await service.httpApprove({ steamId: holder, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, first);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.consequence.status, 'applied');
  const callsAfterFirst = state.lockCalls.length;
  const second = res();
  await service.httpApprove({ steamId: holder, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, second);
  assert.equal(second.statusCode, 409);
  assert.equal(state.lockCalls.length, callsAfterFirst + 1);
  assert.equal(state.applied.length, 1);
  const hidden = res();
  await service.httpReject({ steamId: other, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, hidden);
  assert.equal(hidden.statusCode, 404);
  const rejected = res();
  await service.httpReject({ steamId: holder, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, rejected);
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
  state.sessions.set('11111111-1111-4111-8111-111111111111', session({
    metadata: {
      chaster: {
        role: 'wearer',
        canRemoveTime: true,
        wearerProfile: { id: 'wearer-1' },
        keyholderProfile: { id: 'kh-1' }
      }
    }
  }));
  state.rules.set('11111111-1111-4111-8111-111111111111', [reliefRule()]);
  const pending = await service.ingest(session(state.sessions.get('11111111-1111-4111-8111-111111111111')), { events: [{ id: 'round-0011', event: 'round.ended' }] }, authed());
  const consequenceId = pending.body.results[0].consequences[0].id;
  assert.equal(pending.body.results[0].consequences[0].status, 'pending_approval');
  state.admins.add(owner);
  const wearer = res();
  await service.httpApprove({ steamId: owner, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, wearer);
  assert.equal(wearer.statusCode, 403);
  assert.equal(state.applied.length, 0);
  const callsBeforeRules = state.lockCalls.length;
  state.trace = [];
  const wearerRules = res();
  await service.httpPutRules({
    steamId: owner,
    params: { id: '11111111-1111-4111-8111-111111111111' },
    body: { rules: [{ event: 'player.died', action: 'remove_time', minutes: 5 }] }
  }, wearerRules);
  assert.equal(wearerRules.statusCode, 403);
  assert.equal(state.rules.get('11111111-1111-4111-8111-111111111111')[0].id, 'relief');
  assert.equal(state.lockCalls.length, callsBeforeRules);
  assert.equal(state.trace.includes('admin'), false);
  state.admins.add(other);
  const staffRules = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: '11111111-1111-4111-8111-111111111111' },
    body: { rules: [reliefRule()] }
  }, staffRules);
  assert.equal(staffRules.statusCode, 200);
  const staff = res();
  await service.httpApprove({ steamId: other, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, staff);
  assert.equal(staff.statusCode, 200);
  assert.equal(staff.body.consequence.status, 'applied');
  assert.equal(state.applied[0][0], owner);
  assert.equal(state.applied.length, 1);

  const selfLock = harness();
  selfLock.state.lock = { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: null };
  selfLock.state.rules.set('11111111-1111-4111-8111-111111111111', [reliefRule()]);
  const selfPending = await selfLock.service.ingest(selfLock.state.sessions.get('11111111-1111-4111-8111-111111111111'), { events: [{ id: 'round-0012', event: 'round.ended' }] }, authed());
  assert.equal(selfPending.body.results[0].consequences[0].status, 'pending_approval');
  const selfRules = res();
  await selfLock.service.httpPutRules({
    steamId: owner,
    params: { id: '11111111-1111-4111-8111-111111111111' },
    body: { rules: [{ event: 'round.ended', action: 'remove_time', minutes: 1 }] }
  }, selfRules);
  assert.equal(selfRules.statusCode, 200);
  const selfApproved = res();
  await selfLock.service.httpApprove({
    steamId: owner,
    params: { id: '11111111-1111-4111-8111-111111111111', consequenceId: selfPending.body.results[0].consequences[0].id }
  }, selfApproved);
  assert.equal(selfApproved.statusCode, 200);
  assert.equal(selfApproved.body.consequence.status, 'applied');
  assert.equal(selfLock.state.applied[0][0], owner);
  assert.equal(selfLock.state.applied.length, 1);
});

test('a live lock that does not match the wearer is recorded and never applied', async () => {
  const { state, service } = harness();
  state.lock = { _id: 'lock-1', user: { _id: 'someone-else' }, keyholder: null };
  state.rules.set('11111111-1111-4111-8111-111111111111', [reliefRule()]);
  const recorded = await service.ingest(session(), { events: [{ id: 'round-0013', event: 'round.ended' }] }, authed());
  assert.equal(recorded.body.results[0].consequences[0].status, 'skipped');
  assert.equal(state.consequences[0].reason, 'wearer_mismatch');
  assert.equal(state.applied.length, 0);
  state.admins.add(other);
  const staff = res();
  await service.httpApprove({
    steamId: other,
    params: { id: '11111111-1111-4111-8111-111111111111', consequenceId: state.consequences[0].id }
  }, staff);
  assert.equal(staff.statusCode, 403);
  assert.equal(state.applied.length, 0);
  assert.equal(state.consequences[0].status, 'skipped');
});

test('applying rows older than five minutes become apply_unknown and are not sent again', async () => {
  const { state, service } = harness();
  state.consequences.push({
    id: '00000000-0000-4000-8000-000000000077',
    session_id: '11111111-1111-4111-8111-111111111111',
    action: 'add_time',
    minutes: 5,
    status: 'applying',
    reason: 'penalty',
    event_name: 'player.died',
    keyholder_chaster_id: 'kh-1',
    created_at: new Date(Date.now() - 6 * 60 * 1000),
    updated_at: new Date(Date.now() - 6 * 60 * 1000)
  }, {
    id: '00000000-0000-4000-8000-000000000078',
    session_id: '11111111-1111-4111-8111-111111111111',
    action: 'add_time',
    minutes: 1,
    status: 'applying',
    reason: 'penalty',
    keyholder_chaster_id: 'kh-1',
    event_name: 'player.died',
    created_at: new Date(Date.now() - 4 * 60 * 1000),
    updated_at: new Date(Date.now() - 4 * 60 * 1000)
  });
  await service.ingest(session(), { events: [] }, authed());
  assert.equal(state.consequences[0].status, 'apply_unknown');
  assert.match(state.consequences[0].reason, /timed out before Chaster confirmed/);
  assert.equal(state.consequences[1].status, 'applying');
  assert.equal(state.applied.length, 0);
  const again = res();
  await service.httpApprove({
    steamId: holder,
    params: { id: '11111111-1111-4111-8111-111111111111', consequenceId: '00000000-0000-4000-8000-000000000077' }
  }, again);
  assert.equal(again.statusCode, 409);
  assert.equal(state.applied.length, 0);
  assert.equal(state.consequences[0].status, 'apply_unknown');
});

test('the stale applying sweep runs at most once a minute', async () => {
  const { state, service } = harness();
  await service.ingest(session(), { events: [] }, authed());
  assert.equal(state.expireCalls, 1);
  state.consequences.push({
    id: '00000000-0000-4000-8000-000000000081',
    session_id: '11111111-1111-4111-8111-111111111111',
    action: 'add_time',
    minutes: 5,
    status: 'applying',
    reason: 'penalty',
    event_name: 'player.died',
    keyholder_chaster_id: 'kh-1',
    created_at: new Date(Date.now() - 6 * 60 * 1000),
    updated_at: new Date(Date.now() - 6 * 60 * 1000)
  });
  await service.ingest(session(), { events: [] }, authed());
  const response = res();
  await service.httpApprove({
    steamId: holder,
    params: { id: '11111111-1111-4111-8111-111111111111', consequenceId: '00000000-0000-4000-8000-000000000081' }
  }, response);
  assert.equal(state.expireCalls, 1);
  assert.equal(response.statusCode, 409);
  assert.equal(state.consequences[0].status, 'applying');
});

test('reject checks the actor before Chaster, and staff authority is not cached', async () => {
  const { state, service } = harness();
  state.rules.set('11111111-1111-4111-8111-111111111111', [reliefRule()]);
  const pending = await service.ingest(session(), { events: [{ id: 'round-0018', event: 'round.ended' }] }, authed());
  const consequenceId = pending.body.results[0].consequences[0].id;
  const afterIngest = state.lockCalls.length;
  state.lockError = 'down';
  const wearer = res();
  await service.httpReject({ steamId: owner, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, wearer);
  assert.equal(wearer.statusCode, 503);
  assert.equal(state.lockCalls.length, afterIngest + 1);
  assert.equal(state.consequences[0].status, 'pending_approval');
  state.lockError = null;
  state.trace = [];
  state.admins.add(other);
  const staff = res();
  await service.httpReject({ steamId: other, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, staff);
  assert.equal(staff.statusCode, 200);
  assert.equal(state.trace[0], 'admin');
  assert.ok(state.trace.indexOf('admin') < state.trace.indexOf('lock'));
  assert.equal(state.consequences[0].status, 'rejected');
  const staffCalls = state.lockCalls.length;
  const again = res();
  await service.httpApprove({ steamId: other, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, again);
  assert.equal(again.statusCode, 409);
  assert.equal(state.lockCalls.length, staffCalls + 1);
});

test('a lock fetch failure returns 503 and leaves the relief pending', async () => {
  const { state, service } = harness();
  state.rules.set('11111111-1111-4111-8111-111111111111', [reliefRule()]);
  const pending = await service.ingest(session(), { events: [
    { id: 'round-0015', event: 'round.ended' },
    { id: 'round-0016', event: 'round.ended' }
  ] }, authed());
  assert.equal(pending.status, 200);
  assert.equal(state.lockCalls.length, 1);
  assert.equal(pending.body.results[0].consequences[0].status, 'pending_approval');
  state.lockError = 'Chaster down';
  const response = res();
  await service.httpApprove({
    steamId: holder,
    params: { id: '11111111-1111-4111-8111-111111111111', consequenceId: pending.body.results[0].consequences[0].id }
  }, response);
  assert.equal(response.statusCode, 503);
  assert.match(response.body.error, /still waiting/);
  assert.equal(state.consequences[0].status, 'pending_approval');
  assert.equal(state.applied.length, 0);
});

test('a claim is refused when the session lock changes after it was checked', async () => {
  const { state, service } = harness();
  state.rules.set('11111111-1111-4111-8111-111111111111', [reliefRule()]);
  const pending = await service.ingest(session(), { events: [{ id: 'round-0017', event: 'round.ended' }] }, authed());
  const consequenceId = pending.body.results[0].consequences[0].id;
  state.onLock = () => { state.liveLockId = 'lock-2'; };
  const response = res();
  await service.httpApprove({ steamId: holder, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, response);
  assert.equal(response.statusCode, 409);
  assert.equal(state.consequences[0].status, 'pending_approval');
  assert.equal(state.applied.length, 0);
});

test('only the wearer, keyholder, or an admin can act on a consequence', async () => {
  const { state, service } = harness();
  state.rules.set('11111111-1111-4111-8111-111111111111', [reliefRule()]);
  const pending = await service.ingest(session(), { events: [{ id: 'round-0014', event: 'round.ended' }] }, authed());
  const consequenceId = pending.body.results[0].consequences[0].id;
  const callsBeforeStranger = state.lockCalls.length;
  const stranger = res();
  await service.httpApprove({ steamId: other, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, stranger);
  assert.equal(stranger.statusCode, 404);
  assert.equal(state.lockCalls.length, callsBeforeStranger);
  assert.equal(state.consequences[0].keyholder_chaster_id, 'kh-1');
  const rejected = res();
  await service.httpReject({ steamId: other, params: { id: '11111111-1111-4111-8111-111111111111', consequenceId } }, rejected);
  assert.equal(rejected.statusCode, 404);
  const hidden = res();
  await service.httpGetConsequences({ steamId: other, params: { id: '11111111-1111-4111-8111-111111111111' } }, hidden);
  assert.equal(hidden.statusCode, 404);
  const wearer = res();
  await service.httpGetConsequences({ steamId: owner, params: { id: '11111111-1111-4111-8111-111111111111' } }, wearer);
  assert.equal(wearer.statusCode, 200);
  assert.equal(wearer.body.consequences.length, 1);
  const keyholder = res();
  await service.httpGetConsequences({ steamId: holder, params: { id: '11111111-1111-4111-8111-111111111111' } }, keyholder);
  assert.equal(keyholder.statusCode, 200);
  state.admins.add(other);
  const admin = res();
  await service.httpGetConsequences({ steamId: other, params: { id: '11111111-1111-4111-8111-111111111111' } }, admin);
  assert.equal(admin.statusCode, 200);
  assert.equal(state.applied.length, 0);
  assert.equal(state.consequences[0].status, 'pending_approval');
});

function penaltyRule(minutes = 5) {
  return {
    id: 'death', event: 'player.died', action: 'add_time', minutes,
    cooldown_s: 0, cap_per_hour: 30, requires_approval: false, gamemode: '', conditions: {}
  };
}

test('the first session on a lock uses account rules, and a restart keeps the old snapshot', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const nextId = '22222222-2222-4222-8222-222222222222';
  const { state, service, pool } = harness();
  state.accountRules = [penaltyRule(5)];
  await service.seedParticipant(await pool.connect(), sessionId, owner);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 5);
  assert.equal(state.keyholders.get(sessionId), 'kh-1');
  state.accountRules = [penaltyRule(1)];
  await service.seedParticipant(await pool.connect(), sessionId, owner);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 5);
  const scored = await service.ingest(session(), death('death-snap-1'), authed());
  assert.equal(scored.body.results[0].consequences[0].minutes, 5);
  assert.equal(state.keyholders.get(sessionId), 'kh-1');

  state.sessions.set(nextId, session({ id: nextId, started_at: '2026-10-18T01:00:00Z' }));
  state.participants.set(nextId, new Set([owner]));
  state.accountRules = [penaltyRule(1)];
  await service.seedParticipant(await pool.connect(), nextId, owner);
  assert.equal(state.snapshots.get(nextId)[0].minutes, 5);
  assert.equal(state.keyholders.get(nextId), 'kh-1');
  const again = await service.ingest(session({ id: nextId }), death('death-snap-restart'), authed());
  assert.equal(again.body.results[0].consequences[0].minutes, 5);
  state.trace = [];
  const calls = state.lockCalls.length;
  const wearer = res();
  await service.httpPutRules({
    steamId: owner,
    params: { id: nextId },
    body: { rules: [penaltyRule(1)] }
  }, wearer);
  assert.equal(wearer.statusCode, 403);
  assert.equal(state.trace.includes('admin'), false);
  assert.equal(state.lockCalls.length, calls);
  assert.equal(state.snapshots.get(nextId)[0].minutes, 5);

  const otherLock = '33333333-3333-4333-8333-333333333333';
  state.lock = { _id: 'lock-2', user: { _id: 'wearer-chaster' }, keyholder: { _id: 'kh-1' } };
  state.sessions.set(otherLock, session({ id: otherLock, chaster_lock_id: 'lock-2', started_at: '2026-10-18T02:00:00Z' }));
  state.accountRules = [penaltyRule(1)];
  await service.seedParticipant(await pool.connect(), otherLock, owner);
  assert.equal(state.snapshots.get(otherLock)[0].minutes, 5);
  assert.equal(state.keyholders.get(otherLock), 'kh-1');
  const lowered = res();
  await service.httpPutRules({
    steamId: owner,
    params: { id: otherLock },
    body: { rules: [penaltyRule(1)] }
  }, lowered);
  assert.equal(lowered.statusCode, 403);
  assert.equal(state.snapshots.get(otherLock)[0].minutes, 5);
  const carried = await service.ingest(session({ id: otherLock, chaster_lock_id: 'lock-2' }), death('death-snap-other'), authed());
  assert.equal(carried.body.results[0].consequences[0].minutes, 5);

  const opted = harness();
  opted.state.accountRules = [penaltyRule(4)];
  const added = res();
  await opted.service.httpPostParticipant({
    steamId: owner,
    params: { id: sessionId },
    body: { steamId: other }
  }, added);
  assert.equal(added.statusCode, 200);
  assert.equal(opted.state.snapshots.get(sessionId)[0].minutes, 4);
  opted.state.accountRules = [penaltyRule(1)];
  await opted.service.httpPostParticipant({
    steamId: owner,
    params: { id: sessionId },
    body: { steamId: holder }
  }, res());
  assert.equal(opted.state.snapshots.get(sessionId)[0].minutes, 4);
});

test('an admin can only tighten a keyholder lock, and loosening needs the keyholder', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const { state, service } = harness();
  state.snapshots.set(sessionId, [penaltyRule(5)]);
  state.rules.set(sessionId, [penaltyRule(5)]);
  state.admins.add(other);
  const loosened = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(1)], approveLoosening: true }
  }, loosened);
  assert.equal(loosened.statusCode, 403);
  assert.match(loosened.body.error, /stricter/);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 5);
  const tightened = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(8)] }
  }, tightened);
  assert.equal(tightened.statusCode, 200);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 8);
  const filtered = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [{ ...penaltyRule(8), gamemode: 'nonexistent', cooldown_s: 86400, cap_per_hour: 1, requires_approval: true }] }
  }, filtered);
  assert.equal(filtered.statusCode, 403);
  assert.match(filtered.body.error, /stricter/);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 8);
  assert.equal(state.snapshots.get(sessionId)[0].gamemode || '', '');
  const scored = await service.ingest(session(), death('death-snap-2'), authed());
  assert.equal(scored.body.results[0].consequences[0].minutes, 8);
  const quiet = res();
  await service.httpPutRules({
    steamId: holder,
    params: { id: sessionId },
    body: { rules: [penaltyRule(2)] }
  }, quiet);
  assert.equal(quiet.statusCode, 403);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 8);
  const approved = res();
  await service.httpPutRules({
    steamId: holder,
    params: { id: sessionId },
    body: { rules: [penaltyRule(2)], approveLoosening: true }
  }, approved);
  assert.equal(approved.statusCode, 200);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 2);
  const after = await service.ingest(session(), death('death-snap-3'), authed());
  assert.equal(after.body.results[0].consequences[0].minutes, 2);
});

test('a self-lock wearer can loosen, and an unverifiable lock does not change rules', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const self = harness();
  self.state.lock = { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: null };
  self.state.snapshots.set(sessionId, [penaltyRule(5)]);
  self.state.rules.set(sessionId, [penaltyRule(5)]);
  const loosened = res();
  await self.service.httpPutRules({
    steamId: owner,
    params: { id: sessionId },
    body: { rules: [reliefRule()] }
  }, loosened);
  assert.equal(loosened.statusCode, 200);
  assert.equal(self.state.snapshots.get(sessionId)[0].action, 'remove_time');
  self.state.rules.set(sessionId, [penaltyRule(1)]);
  const still = await self.service.ingest(session(), { events: [{ id: 'round-snap-1', event: 'round.ended' }] }, authed());
  assert.equal(still.body.results[0].consequences[0].action, 'remove_time');
  assert.equal(still.body.results[0].consequences[0].minutes, 2);

  const closed = harness();
  closed.state.lock = { _id: 'lock-1', user: { _id: 'someone-else' }, keyholder: { _id: 'kh-1' } };
  closed.state.rules.set(sessionId, [penaltyRule(5)]);
  closed.state.snapshots.set(sessionId, [penaltyRule(5)]);
  closed.state.admins.add(other);
  const admin = res();
  await closed.service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(9)] }
  }, admin);
  assert.equal(admin.statusCode, 403);
  assert.match(admin.body.error, /could not be verified/);
  assert.equal(closed.state.snapshots.get(sessionId)[0].minutes, 5);
  const wearer = res();
  await closed.service.httpPutRules({
    steamId: owner,
    params: { id: sessionId },
    body: { rules: [penaltyRule(9)] }
  }, wearer);
  assert.equal(wearer.statusCode, 403);
  closed.state.lockError = 'down';
  const down = res();
  await closed.service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(9)] }
  }, down);
  assert.equal(down.statusCode, 503);
  assert.match(down.body.error, /rules were not changed/);
  assert.equal(closed.state.rules.get(sessionId)[0].minutes, 5);
  const calls = closed.state.lockCalls.length;
  const stranger = res();
  await closed.service.httpPutRules({
    steamId: '76561198000000008',
    params: { id: sessionId },
    body: { rules: [penaltyRule(1)] }
  }, stranger);
  assert.equal(stranger.statusCode, 404);
  assert.equal(closed.state.lockCalls.length, calls);
});

test('account rules follow the configured lock between sessions and fail closed', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const { state, service } = harness();
  state.sessions.get(sessionId).status = 'completed';
  state.accountRules = [penaltyRule(5)];
  const open = res();
  await service.httpPutAccountRules({
    steamId: owner,
    body: { rules: [penaltyRule(1)] }
  }, open);
  assert.equal(open.statusCode, 200);
  assert.equal(state.accountRules[0].minutes, 1);
  assert.equal(state.lockCalls, undefined);
  state.accountRules = [penaltyRule(5)];
  state.lockConfig = 'lock-1';
  state.admins.add(owner);
  state.trace = [];
  const denied = res();
  await service.httpPutAccountRules({
    steamId: owner,
    body: { rules: [penaltyRule(1)] }
  }, denied);
  assert.equal(denied.statusCode, 403);
  assert.match(denied.body.error, /keyholder or an admin/);
  assert.equal(state.accountRules[0].minutes, 5);
  assert.equal(state.trace.includes('admin'), false);
  state.lockError = 'down';
  const down = res();
  await service.httpPutAccountRules({
    steamId: owner,
    body: { rules: [penaltyRule(9)] }
  }, down);
  assert.equal(down.statusCode, 503);
  assert.match(down.body.error, /rules were not changed/);
  assert.equal(state.accountRules[0].minutes, 5);
  state.lockError = null;
  state.lock = { _id: 'lock-1', user: { _id: 'someone-else' }, keyholder: { _id: 'kh-1' } };
  const unverified = res();
  await service.httpPutAccountRules({
    steamId: owner,
    body: { rules: [penaltyRule(9)] }
  }, unverified);
  assert.equal(unverified.statusCode, 403);
  assert.match(unverified.body.error, /could not be verified/);
  assert.equal(state.accountRules[0].minutes, 5);

  const self = harness();
  self.state.sessions.get(sessionId).status = 'completed';
  self.state.lockConfig = 'lock-1';
  self.state.lock = { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: null };
  self.state.accountRules = [penaltyRule(5)];
  const loosened = res();
  await self.service.httpPutAccountRules({
    steamId: owner,
    body: { rules: [reliefRule()] }
  }, loosened);
  assert.equal(loosened.statusCode, 200);
  assert.equal(self.state.accountRules[0].action, 'remove_time');
});

test('a cleared config cannot loosen account rules once a keyholder snapshot exists', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const { state, service } = harness();
  state.sessions.get(sessionId).status = 'completed';
  state.snapshots.set(sessionId, [penaltyRule(5)]);
  state.rules.set(sessionId, [penaltyRule(5)]);
  state.keyholders.set(sessionId, 'kh-1');
  state.accountRules = [penaltyRule(5)];
  state.admins.add(owner);
  state.trace = [];
  const cleared = res();
  await service.httpPutAccountRules({
    steamId: owner,
    body: { rules: [penaltyRule(1)] }
  }, cleared);
  assert.equal(cleared.statusCode, 403);
  assert.match(cleared.body.error, /keyholder or an admin/);
  assert.equal(state.accountRules[0].minutes, 5);
  assert.equal(state.lockCalls, undefined);
  assert.equal(state.trace.includes('admin'), false);
  state.lockConfig = '   ';
  const blank = res();
  await service.httpPutAccountRules({
    steamId: owner,
    body: { rules: [penaltyRule(9)] }
  }, blank);
  assert.equal(blank.statusCode, 403);
  assert.equal(state.accountRules[0].minutes, 5);
  assert.equal(state.lockCalls, undefined);

  state.keyholders.delete(sessionId);
  state.consequences.push({ session_id: sessionId, keyholder_chaster_id: 'kh-1' });
  const byConsequence = res();
  await service.httpPutAccountRules({
    steamId: owner,
    body: { rules: [penaltyRule(1)] }
  }, byConsequence);
  assert.equal(byConsequence.statusCode, 403);
  assert.equal(state.accountRules[0].minutes, 5);

  state.anyKeyholderError = true;
  const lookup = res();
  await service.httpPutAccountRules({
    steamId: owner,
    body: { rules: [penaltyRule(1)] }
  }, lookup);
  assert.equal(lookup.statusCode, 503);
  assert.match(lookup.body.error, /rules were not changed/);
  assert.equal(state.accountRules[0].minutes, 5);
  state.anyKeyholderError = false;
  state.consequences.length = 0;
  const open = res();
  await service.httpPutAccountRules({
    steamId: owner,
    body: { rules: [penaltyRule(1)] }
  }, open);
  assert.equal(open.statusCode, 200);
  assert.equal(state.accountRules[0].minutes, 1);
  assert.equal(state.lockCalls, undefined);
});

test('the same keyholder keeps the old snapshot on a new lock, including after a cleared config', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const nextId = '22222222-2222-4222-8222-222222222222';
  const selfId = '33333333-3333-4333-8333-333333333333';
  const { state, service, pool } = harness();
  state.accountRules = [penaltyRule(5)];
  await service.seedParticipant(await pool.connect(), sessionId, owner);
  assert.equal(state.keyholders.get(sessionId), 'kh-1');
  state.sessions.get(sessionId).status = 'completed';
  state.accountRules = [penaltyRule(1)];
  state.lockConfig = null;
  const cleared = res();
  await service.httpPutAccountRules({ steamId: owner, body: { rules: [penaltyRule(1)] } }, cleared);
  assert.equal(cleared.statusCode, 403);
  assert.equal(state.lockCalls.length, 1);

  state.lock = { _id: 'lock-self', user: { _id: 'wearer-chaster' }, keyholder: null };
  state.lockConfig = 'lock-self';
  const selfSave = res();
  await service.httpPutAccountRules({ steamId: owner, body: { rules: [penaltyRule(1)] } }, selfSave);
  assert.equal(selfSave.statusCode, 200);
  assert.equal(state.accountRules[0].minutes, 1);

  state.lock = { _id: 'lock-2', user: { _id: 'wearer-chaster' }, keyholder: { _id: 'kh-1' } };
  state.sessions.set(nextId, session({ id: nextId, chaster_lock_id: 'lock-2', started_at: '2026-10-18T03:00:00Z' }));
  await service.seedParticipant(await pool.connect(), nextId, owner);
  assert.equal(state.snapshots.get(nextId)[0].minutes, 5);
  assert.equal(state.keyholders.get(nextId), 'kh-1');
  const wearer = res();
  await service.httpPutRules({
    steamId: owner,
    params: { id: nextId },
    body: { rules: [penaltyRule(1)] }
  }, wearer);
  assert.equal(wearer.statusCode, 403);
  assert.equal(state.trace?.includes('admin'), false);
  const scored = await service.ingest(session({ id: nextId, chaster_lock_id: 'lock-2' }), death('death-same-kh'), authed());
  assert.equal(scored.body.results[0].consequences[0].minutes, 5);

  state.lock = { _id: 'lock-self-2', user: { _id: 'wearer-chaster' }, keyholder: null };
  state.sessions.set(selfId, session({ id: selfId, chaster_lock_id: 'lock-self-2', started_at: '2026-10-18T04:00:00Z' }));
  await service.seedParticipant(await pool.connect(), selfId, owner);
  assert.equal(state.snapshots.get(selfId)[0].minutes, 1);
  assert.equal(state.keyholders.has(selfId), false);

  const down = harness();
  down.state.accountRules = [penaltyRule(5)];
  await down.service.seedParticipant(await down.pool.connect(), sessionId, owner);
  down.state.accountRules = [penaltyRule(1)];
  down.state.lockError = 'down';
  const failedId = '22222222-2222-4222-8222-222222222222';
  down.state.sessions.set(failedId, session({ id: failedId, chaster_lock_id: 'lock-9', started_at: '2026-10-18T05:00:00Z' }));
  await down.service.seedParticipant(await down.pool.connect(), failedId, owner);
  assert.equal(down.state.snapshots.get(failedId)[0].minutes, 5);
  assert.equal(down.state.keyholders.get(failedId), 'kh-1');
  assert.equal(down.state.accountRules[0].minutes, 1);

  const tagged = harness();
  tagged.state.snapshots.set(sessionId, [penaltyRule(8)]);
  tagged.state.rules.set(sessionId, [penaltyRule(8)]);
  tagged.state.consequences.push({ session_id: sessionId, keyholder_chaster_id: 'kh-1' });
  tagged.state.accountRules = [penaltyRule(1)];
  tagged.state.lock = { _id: 'lock-3', user: { _id: 'wearer-chaster' }, keyholder: { _id: 'kh-1' } };
  const consequenceLock = '22222222-2222-4222-8222-222222222222';
  tagged.state.sessions.set(consequenceLock, session({ id: consequenceLock, chaster_lock_id: 'lock-3', started_at: '2026-10-18T06:00:00Z' }));
  await tagged.service.seedParticipant(await tagged.pool.connect(), consequenceLock, owner);
  assert.equal(tagged.state.snapshots.get(consequenceLock)[0].minutes, 8);
  assert.equal(tagged.state.keyholders.get(consequenceLock), 'kh-1');
});

test('a self-lock reading on the same lock keeps the prior keyholder id', async () => {
  const priorId = '11111111-1111-4111-8111-111111111111';
  const nextId = '22222222-2222-4222-8222-222222222222';
  const againId = '33333333-3333-4333-8333-333333333333';
  const { state, service, pool } = harness();
  state.lock = { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: null };
  state.sessions.get(priorId).status = 'completed';
  state.snapshots.set(priorId, [penaltyRule(5)]);
  state.rules.set(priorId, [penaltyRule(5)]);
  state.keyholders.set(priorId, 'kh-1');
  state.sessions.set(nextId, session({ id: nextId, chaster_lock_id: 'lock-1', started_at: '2026-10-18T01:00:00Z' }));
  await service.seedParticipant(await pool.connect(), nextId, owner);
  assert.equal(state.snapshots.get(nextId)[0].minutes, 5);
  assert.equal(state.keyholders.get(nextId), 'kh-1');
  const wearer = res();
  await service.httpPutRules({
    steamId: owner,
    params: { id: nextId },
    body: { rules: [penaltyRule(1)] }
  }, wearer);
  assert.equal(wearer.statusCode, 403);
  assert.equal(state.snapshots.get(nextId)[0].minutes, 5);
  state.lock = { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: { _id: 'kh-1' } };
  state.sessions.get(nextId).status = 'completed';
  state.sessions.set(againId, session({ id: againId, chaster_lock_id: 'lock-1', started_at: '2026-10-18T02:00:00Z' }));
  await service.seedParticipant(await pool.connect(), againId, owner);
  assert.equal(state.snapshots.get(againId)[0].minutes, 5);
  assert.equal(state.keyholders.get(againId), 'kh-1');

  const fromConsequence = harness();
  fromConsequence.state.lock = { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: null };
  fromConsequence.state.sessions.get(priorId).status = 'completed';
  fromConsequence.state.snapshots.set(priorId, [penaltyRule(8)]);
  fromConsequence.state.rules.set(priorId, [penaltyRule(8)]);
  fromConsequence.state.consequences.push({ session_id: priorId, keyholder_chaster_id: 'kh-1' });
  fromConsequence.state.sessions.set(nextId, session({ id: nextId, chaster_lock_id: 'lock-1', started_at: '2026-10-18T03:00:00Z' }));
  await fromConsequence.service.seedParticipant(await fromConsequence.pool.connect(), nextId, owner);
  assert.equal(fromConsequence.state.snapshots.get(nextId)[0].minutes, 8);
  assert.equal(fromConsequence.state.keyholders.get(nextId), 'kh-1');
});

test('a stored keyholder id keeps edits strict after Chaster reports a self-lock', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const { state, service } = harness();
  state.lock = { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: null };
  state.snapshots.set(sessionId, [penaltyRule(5)]);
  state.rules.set(sessionId, [penaltyRule(5)]);
  state.keyholders.set(sessionId, 'kh-1');
  state.admins.add(other);
  const loosened = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(1)] }
  }, loosened);
  assert.equal(loosened.statusCode, 403);
  assert.match(loosened.body.error, /stricter/);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 5);
  const tightened = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(8)] }
  }, tightened);
  assert.equal(tightened.statusCode, 200);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 8);
  const quiet = res();
  await service.httpPutRules({
    steamId: holder,
    params: { id: sessionId },
    body: { rules: [penaltyRule(1)] }
  }, quiet);
  assert.equal(quiet.statusCode, 403);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 8);
  const approved = res();
  await service.httpPutRules({
    steamId: holder,
    params: { id: sessionId },
    body: { rules: [penaltyRule(1)], approveLoosening: true }
  }, approved);
  assert.equal(approved.statusCode, 200);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 1);
  assert.equal(state.keyholders.get(sessionId), 'kh-1');
});

test('renaming a relief is refused unless the stored keyholder approves it', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const { state, service } = harness();
  state.lock = { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: null };
  const relief = reliefRule();
  state.snapshots.set(sessionId, [relief]);
  state.rules.set(sessionId, [relief]);
  state.keyholders.set(sessionId, 'kh-1');
  state.admins.add(other);
  const renamed = { ...relief, id: 'relief-renamed' };
  const admin = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [renamed] }
  }, admin);
  assert.equal(admin.statusCode, 403);
  assert.match(admin.body.error, /stricter/);
  assert.equal(state.snapshots.get(sessionId)[0].id, 'relief');
  const quiet = res();
  await service.httpPutRules({
    steamId: holder,
    params: { id: sessionId },
    body: { rules: [renamed] }
  }, quiet);
  assert.equal(quiet.statusCode, 403);
  assert.equal(state.snapshots.get(sessionId)[0].id, 'relief');
  const approved = res();
  await service.httpPutRules({
    steamId: holder,
    params: { id: sessionId },
    body: { rules: [renamed], approveLoosening: true }
  }, approved);
  assert.equal(approved.statusCode, 200);
  assert.equal(state.snapshots.get(sessionId)[0].id, 'relief-renamed');
});

test('a linked stranger gets 404 before Chaster, and a missing rules row can be inserted', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const { state, service } = harness();
  state.identities.add(`${other}|stranger-chaster`);
  state.keyholders.set(sessionId, 'kh-1');
  state.snapshots.set(sessionId, [penaltyRule(5)]);
  state.rules.set(sessionId, [penaltyRule(5)]);
  const calls = state.lockCalls?.length || 0;
  const stranger = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(1)] }
  }, stranger);
  assert.equal(stranger.statusCode, 404);
  assert.equal(state.lockCalls?.length || 0, calls);
  state.lockError = 'down';
  const down = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(1)] }
  }, down);
  assert.equal(down.statusCode, 404);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 5);

  const self = harness();
  self.state.lock = { _id: 'lock-1', user: { _id: 'wearer-chaster' }, keyholder: null };
  const created = res();
  await self.service.httpPutRules({
    steamId: owner,
    params: { id: sessionId },
    body: { rules: [penaltyRule(6)] }
  }, created);
  assert.equal(created.statusCode, 200);
  assert.equal(self.state.snapshots.get(sessionId)[0].minutes, 6);

  const preparedOnly = harness();
  preparedOnly.state.accountRules = [penaltyRule(5)];
  preparedOnly.state.lockError = 'down';
  await preparedOnly.service.seedParticipant(await preparedOnly.pool.connect(), sessionId, owner, {
    lockId: 'lock-1',
    authority: { ok: true, selfLock: false, keyholderId: 'kh-1' }
  });
  assert.equal(preparedOnly.state.lockCalls, undefined);
  assert.equal(preparedOnly.state.snapshots.get(sessionId)[0].minutes, 5);
  assert.equal(preparedOnly.state.keyholders.get(sessionId), 'kh-1');
});

test('a session rules update is conditional, and the keyholder can see the snapshot', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const { state, service } = harness();
  state.snapshots.set(sessionId, [penaltyRule(5)]);
  state.rules.set(sessionId, [penaltyRule(5)]);
  state.admins.add(other);
  const stale = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(8)], expected: [penaltyRule(1)] }
  }, stale);
  assert.equal(stale.statusCode, 409);
  assert.match(stale.body.error, /Reload/);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 5);
  const saved = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(8)], expected: [penaltyRule(5)] }
  }, saved);
  assert.equal(saved.statusCode, 200);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 8);
  state.staleSnapshotWrite = true;
  const race = res();
  await service.httpPutRules({
    steamId: other,
    params: { id: sessionId },
    body: { rules: [penaltyRule(9)], expected: [penaltyRule(8)] }
  }, race);
  assert.equal(race.statusCode, 409);
  assert.equal(state.snapshots.get(sessionId)[0].minutes, 8);

  state.keyholders.set(sessionId, 'kh-1');
  const holderStatus = res();
  await service.httpStatus({ steamId: holder }, holderStatus);
  assert.equal(holderStatus.statusCode, 200);
  assert.equal(holderStatus.body.keyholderSessionId, sessionId);
  assert.equal(holderStatus.body.keyholderSnapshot[0].minutes, 8);
  assert.equal(holderStatus.body.sessionId, null);
  const wearerStatus = res();
  await service.httpStatus({ steamId: owner }, wearerStatus);
  assert.equal(wearerStatus.body.sessionId, sessionId);
  assert.equal(wearerStatus.body.snapshot[0].minutes, 8);
  state.sessions.get(sessionId).status = 'completed';
  const ended = res();
  await service.httpStatus({ steamId: holder }, ended);
  assert.equal(ended.body.keyholderSessionId, null);
  assert.deepEqual(await service.statusForSteam(owner), null);
});
