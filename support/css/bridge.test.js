'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClassicService, createMemoryStore, hashToken } = require('./service');

function harness(options = {}) {
  const store = createMemoryStore();
  const applied = [];
  const recorded = [];
  let sequence = 0;
  const service = createClassicService({
    store,
    now: options.now || (() => Date.parse('2026-10-18T00:00:00Z')),
    randomId: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`,
    autoPenaltiesEnabled: () => options.autoPenalties !== false,
    penaltyCaps: options.penaltyCaps,
    applyLockTime: options.applyLockTime || (async (...args) => {
      if (options.failApply) throw new Error('Chaster rejected the action');
      applied.push(args);
    }),
    recordEvent: async (...args) => recorded.push(args),
    resolveReliefAuthority: options.resolveReliefAuthority,
    linkedChasterId: options.linkedChasterId,
    isAdmin: options.isAdmin
  });
  return { store, service, applied, recorded };
}

function session(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    account_id: '76561197960290419',
    game_id: 'css',
    status: 'active',
    chaster_lock_id: 'lock-1',
    chaster_required: true,
    ends_at: null,
    bridge_token_hash: hashToken('personal-token'),
    steam_id: '76561197960290419',
    ...overrides
  };
}

test('a server token reports only players who opted into that server', async () => {
  const { store, service, applied } = harness();
  const registered = await service.registerServer('admin', { gameId: 'css', label: 'Public CS:S' });
  const other = await service.registerServer('admin', { gameId: 'css', label: 'Other' });
  store.sessions.push(session(), session({
    id: '22222222-2222-4222-8222-222222222222',
    account_id: '76561198000000000',
    steam_id: '76561198000000000',
    bridge_token_hash: hashToken('other-personal')
  }));
  await service.optIn('76561197960290419', { sessionId: session().id, serverId: registered.serverId });
  await service.optIn('76561198000000000', { sessionId: '22222222-2222-4222-8222-222222222222', serverId: other.serverId });
  const roster = await service.roster(registered.bridgeToken);
  assert.equal(roster.verified, false);
  assert.ok(roster.ids.includes('STEAM_0:1:12345'));
  assert.equal(roster.ids.includes('76561198000000000'), false);
  const result = await service.ingest(registered.bridgeToken, { events: [
    { eventId: 'css-death-victim-1', type: 'player_death', steamId: 'STEAM_0:1:12345', payload: { role: 'victim', headshot: true, weapon: 'ak47' } },
    { eventId: 'css-death-stranger', type: 'player_death', steamId: '76561198000000000', payload: { role: 'victim' } }
  ] });
  assert.deepEqual(result, { accepted: 1, ignored: 1, duplicates: 0 });
  assert.equal(applied.length, 0);
  assert.equal(store.judgements[0].disposition, 'pending_approval');
  assert.equal(store.judgements[0].seconds, 195);
  const again = await service.ingest(registered.bridgeToken, { events: [
    { eventId: 'css-death-victim-1', type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim' } }
  ] });
  assert.equal(again.duplicates, 1);
  assert.equal(applied.length, 0);
});

function selfLockAuthority(approverAccountId) {
  const wearerId = session().account_id;
  const allowed = approverAccountId === wearerId;
  return {
    ok: true,
    authorized: allowed,
    reason: approverAccountId ? (allowed ? null : 'approver_not_authorized') : 'no_approver',
    selfLock: true,
    keyholderId: null,
    wearerChasterId: 'wearer-chaster',
    wearerAccountId: wearerId,
    approverRole: allowed ? 'wearer' : null,
    tokenAccountId: allowed ? wearerId : null,
    staffPath: false
  };
}

test('verified-server relief auto-applies only for a self-lock', async () => {
  const waiting = harness();
  const registered = await waiting.service.registerServer('admin', { gameId: 'cs16', label: '1.6' });
  waiting.store.sessions.push(session({ game_id: 'cs16' }));
  await waiting.service.optIn(session().account_id, { sessionId: session().id, serverId: registered.serverId });
  await waiting.service.ingest(registered.bridgeToken, { events: [
    { eventId: 'cs16-plant-0001', type: 'bomb_planted', steamId: '[U:1:24691]', payload: { role: 'planter' } }
  ] });
  assert.equal(waiting.applied.length, 0);
  assert.equal(waiting.store.judgements[0].disposition, 'recorded');
  assert.equal(waiting.store.judgements[0].seconds, -60);

  const { store, service, applied } = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => selfLockAuthority(approverAccountId)
  });
  const verifiedServer = await service.registerServer('admin', { gameId: 'cs16', label: '1.6 verified' });
  await service.verifyServer(verifiedServer.serverId, true, 'staff');
  assert.equal(store.servers[0].verified, true);
  store.sessions.push(session({ game_id: 'cs16' }));
  await service.optIn(session().account_id, { sessionId: session().id, serverId: verifiedServer.serverId });
  await service.ingest(verifiedServer.bridgeToken, { events: [
    { eventId: 'cs16-defuse-0001', type: 'bomb_defused', steamId: 'STEAM_1:1:12345', payload: { role: 'defuser' } }
  ] });
  assert.equal(applied.at(-1)[2].name, 'remove_time');
  assert.equal(applied.at(-1)[2].seconds, 90);

  const held = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => heldAuthority(approverAccountId)
  });
  const heldServer = await held.service.registerServer('admin', { gameId: 'css', label: 'Held' });
  await held.service.verifyServer(heldServer.serverId, true, 'staff');
  held.store.sessions.push(session());
  await held.service.optIn(session().account_id, { sessionId: session().id, serverId: heldServer.serverId });
  await held.service.ingest(heldServer.bridgeToken, { events: [
    { eventId: 'css-defuse-held-verified', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } }
  ] });
  assert.equal(held.applied.length, 0);
  assert.equal(held.store.judgements[0].disposition, 'pending_approval');
  assert.equal(held.store.judgements[0].keyholder_chaster_id, 'holder-chaster');
});

test('a personal bridge token cannot report another player, and approval uses the opt-in account', async () => {
  const { store, service, applied } = harness({ autoPenalties: false });
  store.sessions.push(session());
  const roster = await service.roster('personal-token');
  assert.deepEqual(roster.ids[0], '76561197960290419');
  const ignored = await service.ingest('personal-token', { events: [
    { eventId: 'css-round-loss-1', type: 'round_end', steamId: '76561198000000002', payload: { won: false, winner: 'T' } }
  ] });
  assert.equal(ignored.ignored, 1);
  await service.ingest('personal-token', { events: [
    { eventId: 'css-round-loss-2', type: 'round_end', steamId: '76561197960290419', payload: { won: false, winner: 'T' } }
  ] });
  assert.equal(applied.length, 0);
  assert.equal(store.judgements[0].disposition, 'pending_approval');
  const decision = await service.decide(session().account_id, store.judgements[0].id, 'approve');
  assert.equal(decision.disposition, 'applied');
  assert.equal(applied[0][2].name, 'add_time');
  await assert.rejects(service.decide('someone-else', store.judgements[0].id, 'approve'), /not found/);
  await assert.rejects(service.roster('nope'), /Invalid Locked Launch bridge token/);
});

test('a second approve cannot apply the same judgement again', async () => {
  const store = createMemoryStore();
  const applied = [];
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const service = createClassicService({
    store,
    now: () => Date.parse('2026-10-18T00:00:00Z'),
    randomId: () => '00000000-0000-4000-8000-000000000099',
    autoPenaltiesEnabled: () => false,
    applyLockTime: async (...args) => {
      applied.push(args);
      entered();
      await hold;
    }
  });
  store.sessions.push(session());
  await service.ingest('personal-token', { events: [
    { eventId: 'css-round-loss-3', type: 'round_end', steamId: '76561197960290419', payload: { won: false, winner: 'CT' } }
  ] });
  const id = store.judgements[0].id;
  const first = service.decide(session().account_id, id, 'approve');
  await started;
  assert.equal(store.judgements[0].disposition, 'applying');
  await assert.rejects(service.decide(session().account_id, id, 'approve'), /no longer/);
  await assert.rejects(service.decide(session().account_id, id, 'reject'), /no longer/);
  release();
  assert.equal((await first).disposition, 'applied');
  assert.equal(applied.length, 1);
  await assert.rejects(service.decide(session().account_id, id, 'approve'), /no longer/);
  assert.equal(applied.length, 1);
});

function heldAuthority(approverAccountId) {
  const base = {
    ok: true,
    selfLock: false,
    keyholderId: 'holder-chaster',
    wearerChasterId: 'wearer-chaster',
    wearerAccountId: session().account_id,
    staffPath: false
  };
  if (!approverAccountId) return { ...base, authorized: false, approverRole: null, tokenAccountId: null, reason: 'no_approver' };
  if (approverAccountId === 'holder-omerta') {
    return { ...base, authorized: true, approverRole: 'keyholder', tokenAccountId: 'holder-omerta', reason: null };
  }
  if (approverAccountId === 'staff-admin') {
    return { ...base, authorized: true, approverRole: 'staff', tokenAccountId: session().account_id, reason: null };
  }
  return { ...base, authorized: false, approverRole: null, tokenAccountId: null, reason: 'approver_not_authorized' };
}

test('the wearer cannot approve relief on a keyholder lock, staff can, and a self-lock wearer can', async () => {
  const holder = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => heldAuthority(approverAccountId),
    linkedChasterId: async accountId => accountId === 'holder-omerta' ? 'holder-chaster' : null,
    isAdmin: async accountId => accountId === 'staff-admin'
  });
  holder.store.sessions.push(session());
  await holder.service.ingest('personal-token', { events: [
    { eventId: 'css-defuse-holder', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } }
  ] });
  const id = holder.store.judgements[0].id;
  assert.equal(holder.store.judgements[0].disposition, 'pending_approval');
  assert.equal(holder.store.judgements[0].keyholder_chaster_id, 'holder-chaster');
  const wearerStatus = await holder.service.status(session().account_id, 'css');
  assert.equal(wearerStatus.pending.some(item => item.id === id), false);
  const holderStatus = await holder.service.status('holder-omerta', 'css');
  assert.equal(holderStatus.pending.some(item => item.id === id), true);
  await assert.rejects(holder.service.decide(session().account_id, id, 'approve'), /keyholder/);
  assert.equal(holder.applied.length, 0);
  assert.equal(holder.store.judgements[0].disposition, 'pending_approval');
  await assert.rejects(holder.service.decide('stranger', id, 'approve'), /not found/);
  const byHolder = await holder.service.decide('holder-omerta', id, 'approve');
  assert.equal(byHolder.disposition, 'applied');
  assert.equal(holder.applied[0][0], 'holder-omerta');
  assert.equal(holder.applied[0][2].name, 'remove_time');
  await holder.service.ingest('personal-token', { events: [
    { eventId: 'css-plant-holder', type: 'bomb_planted', steamId: '76561197960290419', payload: { role: 'planter' } }
  ] });
  const staffId = holder.store.judgements[1].id;
  const byStaff = await holder.service.decide('staff-admin', staffId, 'approve');
  assert.equal(byStaff.disposition, 'applied');
  assert.equal(holder.applied.at(-1)[0], session().account_id);
  assert.equal(holder.applied.at(-1)[2].name, 'remove_time');
  assert.equal(holder.applied.length, 2);

  const self = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => ({
      ok: true,
      authorized: approverAccountId === session().account_id,
      reason: approverAccountId ? null : 'no_approver',
      selfLock: true,
      keyholderId: null,
      wearerChasterId: 'wearer-chaster',
      wearerAccountId: session().account_id,
      approverRole: approverAccountId === session().account_id ? 'wearer' : null,
      tokenAccountId: approverAccountId === session().account_id ? session().account_id : null,
      staffPath: false
    })
  });
  self.store.sessions.push(session());
  await self.service.ingest('personal-token', { events: [
    { eventId: 'css-defuse-self', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } }
  ] });
  assert.equal(self.store.judgements[0].disposition, 'pending_approval');
  assert.equal(self.store.judgements[0].keyholder_chaster_id, null);
  const own = await self.service.decide(session().account_id, self.store.judgements[0].id, 'approve');
  assert.equal(own.disposition, 'applied');
  assert.equal(self.applied[0][0], session().account_id);
  assert.equal(self.applied[0][2].name, 'remove_time');
});

test('relief stays recorded when the lock keyholder cannot be verified', async () => {
  const { store, service, applied } = harness();
  store.sessions.push(session());
  await service.ingest('personal-token', { events: [
    { eventId: 'css-defuse-unknown', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } }
  ] });
  assert.equal(store.judgements[0].disposition, 'recorded');
  await assert.rejects(service.decide(session().account_id, store.judgements[0].id, 'approve'), /could not be verified|no longer/);
  assert.equal(applied.length, 0);
  assert.notEqual(store.judgements[0].disposition, 'applied');
});

test('a Chaster timeout is not retried, and a wearer cannot verify their own server', async () => {
  let calls = 0;
  const timed = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => heldAuthority(approverAccountId === 'staff-admin' ? 'holder-omerta' : approverAccountId),
    linkedChasterId: async accountId => accountId === 'holder-omerta' ? 'holder-chaster' : null,
    applyLockTime: async () => {
      calls += 1;
      const error = new Error('The operation was aborted due to timeout');
      error.name = 'TimeoutError';
      throw error;
    }
  });
  timed.store.sessions.push(session());
  await timed.service.ingest('personal-token', { events: [
    { eventId: 'css-defuse-timeout', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } }
  ] });
  const id = timed.store.judgements[0].id;
  const first = await timed.service.decide('holder-omerta', id, 'approve');
  assert.equal(first.disposition, 'apply_unknown');
  assert.equal(calls, 1);
  await assert.rejects(timed.service.decide('holder-omerta', id, 'approve'), /no longer/);
  assert.equal(calls, 1);
  assert.equal(timed.store.judgements[0].disposition, 'apply_unknown');

  const { store, service, applied } = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => selfLockAuthority(approverAccountId)
  });
  const registered = await service.registerServer(session().account_id, { gameId: 'css', label: 'Mine' });
  store.sessions.push(session(), session({
    id: '44444444-4444-4444-8444-444444444444',
    account_id: '76561198000000000',
    steam_id: '76561198000000000',
    bridge_token_hash: hashToken('guest')
  }));
  await assert.rejects(service.verifyServer(registered.serverId, true, session().account_id), /verifier/);
  await service.optIn(session().account_id, { sessionId: session().id, serverId: registered.serverId });
  await assert.rejects(service.verifyServer(registered.serverId, true, session().account_id), /verifier/);
  await service.verifyServer(registered.serverId, true, 'staff-admin');
  await service.optIn('76561198000000000', { sessionId: '44444444-4444-4444-8444-444444444444', serverId: registered.serverId });
  await service.ingest(registered.bridgeToken, { events: [
    { eventId: 'css-defuse-owner', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } },
    { eventId: 'css-defuse-guest', type: 'bomb_defused', steamId: '76561198000000000', payload: { role: 'defuser' } }
  ] });
  assert.equal(store.judgements[0].disposition, 'pending_approval');
  assert.equal(store.judgements[0].server_verified, false);
  assert.equal(applied.length, 1);
  assert.equal(applied[0][2].name, 'remove_time');
  assert.equal(store.judgements[1].disposition, 'applied');
});

test('staff approval does not use the keyholder token when the wearer token is missing', async () => {
  const calls = [];
  const { store, service } = harness({
    resolveReliefAuthority: async () => ({
      ...heldAuthority('staff-admin'),
      staffPath: true
    }),
    isAdmin: async accountId => accountId === 'staff-admin',
    applyLockTime: async (...args) => {
      calls.push(args[0]);
      throw new Error('Chaster is not linked with API access');
    }
  });
  store.sessions.push(session());
  await service.ingest('personal-token', { events: [
    { eventId: 'css-defuse-staff', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } }
  ] });
  const decision = await service.decide('staff-admin', store.judgements[0].id, 'approve');
  assert.equal(decision.disposition, 'recorded');
  assert.deepEqual(calls, [session().account_id]);
  assert.equal(store.judgements[0].disposition, 'recorded');
});

test('a stranger cannot freeze a pending relief, and a lock fetch failure stays pending', async () => {
  const id = '00000000-0000-4000-8000-000000000088';
  const { store, service } = harness({
    resolveReliefAuthority: async () => ({ ok: false, reason: 'lock_fetch_failed' }),
    linkedChasterId: async () => null,
    isAdmin: async () => false
  });
  store.sessions.push(session());
  store.judgements.push({
    id,
    session_id: session().id,
    disposition: 'pending_approval',
    seconds: -90,
    kind: 'relief',
    game_id: 'css',
    keyholder_chaster_id: 'holder-chaster'
  });
  await assert.rejects(service.decide('stranger', id, 'approve'), error => error.statusCode === 404);
  assert.equal(store.judgements[0].disposition, 'pending_approval');
  await assert.rejects(service.decide(session().account_id, id, 'approve'), error => error.statusCode === 503);
  assert.equal(store.judgements[0].disposition, 'pending_approval');
});

test('applying rows older than five minutes become apply_unknown', async () => {
  const { store, service } = harness();
  store.sessions.push(session());
  store.judgements.push({
    id: '00000000-0000-4000-8000-000000000077',
    session_id: session().id,
    disposition: 'applying',
    seconds: -90,
    decided_at: '2026-10-17T23:50:00.000Z',
    kind: 'relief',
    game_id: 'css'
  }, {
    id: '00000000-0000-4000-8000-000000000078',
    session_id: session().id,
    disposition: 'applying',
    seconds: 30,
    decided_at: '2026-10-17T23:56:00.000Z',
    kind: 'penalty',
    game_id: 'css'
  });
  await service.ingest('personal-token', { events: [
    { eventId: 'css-round-start-sweep', type: 'round_start', steamId: '76561197960290419', payload: {} }
  ] });
  assert.equal(store.judgements[0].disposition, 'apply_unknown');
  assert.equal(store.judgements[0].action_error, 'apply_timeout');
  assert.equal(store.judgements[1].disposition, 'applying');
});

test('one request fetches a lock once for repeated relief on the same session', async () => {
  let calls = 0;
  const { store, service, applied } = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => {
      calls += 1;
      return selfLockAuthority(approverAccountId);
    }
  });
  store.sessions.push(session());
  await service.ingest('personal-token', { events: [
    { eventId: 'css-defuse-cache-1', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } },
    { eventId: 'css-defuse-cache-2', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } }
  ] });
  assert.equal(calls, 1);
  assert.equal(applied.length, 0);
  assert.equal(store.judgements[0].disposition, 'pending_approval');
  assert.equal(store.judgements[1].disposition, 'pending_approval');
});

test('a stranger reject does not fetch the lock', async () => {
  let calls = 0;
  const id = '00000000-0000-4000-8000-000000000066';
  const { store, service } = harness({
    resolveReliefAuthority: async () => {
      calls += 1;
      return { ok: false, reason: 'lock_fetch_failed' };
    },
    linkedChasterId: async () => null,
    isAdmin: async () => false
  });
  store.sessions.push(session());
  store.judgements.push({
    id,
    session_id: session().id,
    disposition: 'pending_approval',
    seconds: -90,
    kind: 'relief',
    game_id: 'css',
    keyholder_chaster_id: 'holder-chaster'
  });
  await assert.rejects(service.decide('stranger', id, 'reject'), error => error.statusCode === 404);
  assert.equal(calls, 0);
  assert.equal(store.judgements[0].disposition, 'pending_approval');
});

test('staff relief approval is not served from the lock cache', async () => {
  let calls = 0;
  const { store, service } = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => {
      calls += 1;
      return heldAuthority(approverAccountId);
    },
    linkedChasterId: async accountId => accountId === 'holder-omerta' ? 'holder-chaster' : null,
    isAdmin: async accountId => accountId === 'staff-admin'
  });
  store.sessions.push(session());
  await service.ingest('personal-token', { events: [
    { eventId: 'css-defuse-staff-cache-1', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } }
  ] });
  await service.decide('staff-admin', store.judgements[0].id, 'approve');
  await service.ingest('personal-token', { events: [
    { eventId: 'css-defuse-staff-cache-2', type: 'bomb_defused', steamId: '76561197960290419', payload: { role: 'defuser' } }
  ] });
  await service.decide('staff-admin', store.judgements[1].id, 'approve');
  assert.equal(calls, 3);
});

test('the applying sweep runs at most once a minute', async () => {
  let clock = Date.parse('2026-10-18T00:00:00Z');
  const { store, service } = harness({ now: () => clock });
  store.sessions.push(session());
  const stale = (id) => ({
    id,
    session_id: session().id,
    disposition: 'applying',
    seconds: -90,
    decided_at: '2026-10-17T23:50:00.000Z',
    kind: 'relief',
    game_id: 'css'
  });
  store.judgements.push(stale('00000000-0000-4000-8000-000000000071'));
  await service.status(session().account_id, 'css');
  assert.equal(store.judgements[0].disposition, 'apply_unknown');
  store.judgements.push(stale('00000000-0000-4000-8000-000000000072'));
  clock += 30 * 1000;
  await service.status(session().account_id, 'css');
  assert.equal(store.judgements[1].disposition, 'applying');
  clock += 31 * 1000;
  await service.status(session().account_id, 'css');
  assert.equal(store.judgements[1].disposition, 'apply_unknown');
});

test('a keyholder lock freezes the wearer rules, and the snapshot survives a later edit', async () => {
  const held = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => heldAuthority(approverAccountId),
    linkedChasterId: async accountId => accountId === 'holder-omerta' ? 'holder-chaster' : null,
    isAdmin: async () => true
  });
  const registered = await held.service.registerServer('admin', { gameId: 'css', label: 'Held rules' });
  held.store.sessions.push(session());
  await held.service.optIn(session().account_id, { sessionId: session().id, serverId: registered.serverId });
  assert.equal(held.store.sessions[0].classic_rules.preset, 'balanced');
  await assert.rejects(
    held.service.saveRules(session().account_id, { gameId: 'css', preset: 'merciful', deathEnabled: false }),
    error => error.statusCode === 403
  );
  await assert.rejects(
    held.service.saveRules(session().account_id, { gameId: 'css', sessionId: session().id, preset: 'merciful' }),
    error => error.statusCode === 403
  );
  await held.store.saveRules(session().account_id, 'css', { preset: 'merciful', deathEnabled: false });
  await held.service.ingest('personal-token', { events: [
    { eventId: 'css-death-snapshot', type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim' } }
  ] });
  assert.equal(held.store.judgements[0].seconds, 180);

  const self = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => selfLockAuthority(approverAccountId)
  });
  const selfServer = await self.service.registerServer('admin', { gameId: 'css', label: 'Self rules' });
  self.store.sessions.push(session());
  await self.service.optIn(session().account_id, { sessionId: session().id, serverId: selfServer.serverId });
  await self.service.saveRules(session().account_id, { gameId: 'css', preset: 'merciful' });
  await self.service.ingest('personal-token', { events: [
    { eventId: 'css-death-self-snapshot', type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim' } }
  ] });
  assert.equal(self.store.sessions[0].classic_rules.preset, 'balanced');
  assert.equal(self.store.judgements[0].seconds, 180);
  const loosened = await self.service.saveRules(session().account_id, { gameId: 'css', sessionId: session().id, preset: 'merciful' });
  assert.equal(loosened.rules.preset, 'merciful');
  assert.equal(self.store.sessions[0].classic_rules.preset, 'merciful');
});

test('the keyholder can tighten a session, and an admin non-wearer cannot loosen it', async () => {
  const { store, service } = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => heldAuthority(approverAccountId),
    linkedChasterId: async accountId => accountId === 'holder-omerta' ? 'holder-chaster' : null,
    isAdmin: async accountId => accountId === 'staff-admin'
  });
  store.sessions.push(session());
  store.sessions[0].classic_rules = {
    preset: 'balanced',
    deathEnabled: true,
    headshotDeathEnabled: true,
    bombEnabled: true,
    hostageEnabled: true,
    roundLossEnabled: true,
    mvpEnabled: true,
    autoPenalties: true
  };
  const tightened = await service.saveRules('holder-omerta', { gameId: 'css', sessionId: session().id, preset: 'strict' });
  assert.equal(tightened.rules.preset, 'strict');
  await assert.rejects(
    service.saveRules('holder-omerta', { gameId: 'css', sessionId: session().id, preset: 'merciful' }),
    error => error.statusCode === 403
  );
  await assert.rejects(
    service.saveRules('staff-admin', { gameId: 'css', sessionId: session().id, preset: 'merciful', approveLoosening: true }),
    error => error.statusCode === 403
  );
  assert.equal(store.sessions[0].classic_rules.preset, 'strict');
  const approved = await service.saveRules('holder-omerta', {
    gameId: 'css',
    sessionId: session().id,
    preset: 'merciful',
    approveLoosening: true
  });
  assert.equal(approved.rules.preset, 'merciful');
  await service.ingest('personal-token', { events: [
    { eventId: 'css-death-loosened', type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim' } }
  ] });
  assert.equal(store.judgements[0].seconds, 120);
});

test('an unverifiable lock fails closed and a malformed session id is rejected', async () => {
  const unverified = harness({
    resolveReliefAuthority: async () => ({ ok: false, reason: 'keyholder_unverified' })
  });
  unverified.store.sessions.push(session());
  await assert.rejects(
    unverified.service.saveRules(session().account_id, { gameId: 'css', preset: 'merciful' }),
    error => error.statusCode === 403
  );
  const down = harness({
    resolveReliefAuthority: async () => ({ ok: false, reason: 'lock_fetch_failed' })
  });
  down.store.sessions.push(session());
  await assert.rejects(
    down.service.saveRules(session().account_id, { gameId: 'css', preset: 'strict' }),
    error => error.statusCode === 503
  );
  await assert.rejects(
    unverified.service.saveRules(session().account_id, { gameId: 'css', sessionId: 'not-a-session' }),
    error => error.statusCode === 400
  );
});

test('ending a keyholder session cannot replace its snapshot with looser account rules', async () => {
  const { normalizeRules } = require('./rules');
  const strict = normalizeRules({ preset: 'strict' });
  const accountId = session().account_id;
  const held = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => heldAuthority(approverAccountId),
    linkedChasterId: async accountId => accountId === 'holder-omerta' ? 'holder-chaster' : null
  });
  held.store.sessions.push(session({
    status: 'ended',
    classic_rules: strict,
    classic_keyholder_id: 'holder-chaster',
    created_at: '2026-10-18T00:00:00.000Z'
  }));
  await held.store.setLockedLaunchConfig(accountId, 'css', { chaster_lock_id: 'lock-1', chaster_required: true });
  await assert.rejects(
    held.service.saveRules(accountId, { gameId: 'css', preset: 'merciful' }),
    error => error.statusCode === 403
  );
  await held.store.saveRules(accountId, 'css', normalizeRules({ preset: 'merciful' }));
  const next = await held.service.nextSessionSnapshot(accountId, 'css');
  assert.equal(next.carried, true);
  assert.equal(next.rules.preset, 'strict');
  assert.equal(next.keyholderId, 'holder-chaster');
  const between = await held.service.status(accountId, 'css');
  assert.equal(between.sessionId, null);
  assert.equal(between.snapshot.preset, 'strict');

  const lookingSelf = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => selfLockAuthority(approverAccountId)
  });
  lookingSelf.store.sessions.push(session({
    status: 'ended',
    classic_rules: strict,
    classic_keyholder_id: 'holder-chaster'
  }));
  await lookingSelf.store.setLockedLaunchConfig(accountId, 'css', { chaster_lock_id: 'lock-1', chaster_required: true });
  await assert.rejects(
    lookingSelf.service.saveRules(accountId, { gameId: 'css', preset: 'merciful' }),
    error => error.statusCode === 403
  );
  const stillHeld = await lookingSelf.service.nextSessionSnapshot(accountId, 'css');
  assert.equal(stillHeld.carried, true);
  assert.equal(stillHeld.rules.preset, 'strict');
  assert.equal(stillHeld.keyholderId, 'holder-chaster');

  const fresh = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => selfLockAuthority(approverAccountId)
  });
  await fresh.store.setLockedLaunchConfig(accountId, 'css', { chaster_lock_id: 'lock-new', chaster_required: true });
  await fresh.store.saveRules(accountId, 'css', normalizeRules({ preset: 'merciful' }));
  const first = await fresh.service.nextSessionSnapshot(accountId, 'css');
  assert.equal(first.carried, false);
  assert.equal(first.rules.preset, 'merciful');
  assert.equal(first.keyholderId, null);

  const unverified = harness({
    resolveReliefAuthority: async () => ({ ok: false, reason: 'keyholder_unverified' })
  });
  await unverified.store.setLockedLaunchConfig(accountId, 'css', { chaster_lock_id: 'lock-1', chaster_required: true });
  await assert.rejects(
    unverified.service.saveRules(accountId, { gameId: 'css', preset: 'merciful' }),
    error => error.statusCode === 403
  );
  const down = harness({
    resolveReliefAuthority: async () => ({ ok: false, reason: 'lock_fetch_failed' })
  });
  await down.store.setLockedLaunchConfig(accountId, 'css', { chaster_lock_id: 'lock-1', chaster_required: true });
  await assert.rejects(
    down.service.saveRules(accountId, { gameId: 'css', preset: 'strict' }),
    error => error.statusCode === 503
  );
});

test('a session rules edit conflicts when the snapshot changed', async () => {
  const { normalizeRules } = require('./rules');
  const { store, service } = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => heldAuthority(approverAccountId),
    linkedChasterId: async accountId => accountId === 'holder-omerta' ? 'holder-chaster' : null
  });
  store.sessions.push(session({ classic_rules: normalizeRules({ preset: 'balanced' }) }));
  store.setSessionRules = async () => null;
  await assert.rejects(
    service.saveRules('holder-omerta', { gameId: 'css', sessionId: session().id, preset: 'strict' }),
    error => error.statusCode === 409
  );
  assert.equal(store.sessions[0].classic_rules.preset, 'balanced');
});

test('status shows the snapshot and the sessions a keyholder holds', async () => {
  const { normalizeRules } = require('./rules');
  const { store, service } = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => heldAuthority(approverAccountId),
    linkedChasterId: async accountId => accountId === 'holder-omerta' ? 'holder-chaster' : null
  });
  store.sessions.push(session({ classic_rules: normalizeRules({ preset: 'strict' }) }));
  const wearer = await service.status(session().account_id, 'css');
  assert.equal(wearer.sessionId, session().id);
  assert.equal(wearer.snapshot.preset, 'strict');
  assert.equal(store.sessions[0].classic_keyholder_id, 'holder-chaster');
  const holder = await service.status('holder-omerta', 'css');
  assert.equal(holder.heldSessions.length, 1);
  assert.equal(holder.heldSessions[0].sessionId, session().id);
  assert.equal(holder.heldSessions[0].lockId, 'lock-1');
  assert.equal(holder.heldSessions[0].status, 'active');
  assert.equal(holder.heldSessions[0].rules.preset, 'strict');
  assert.equal(Object.hasOwn(holder.heldSessions[0], 'steam_id'), false);
  assert.equal(Object.hasOwn(holder.heldSessions[0], 'account_id'), false);
});

test('a cleared lock config cannot seed a new lock or game from looser account rules', async () => {
  const { normalizeRules } = require('./rules');
  const accountId = session().account_id;
  const strict = normalizeRules({ preset: 'strict' });
  const merciful = normalizeRules({ preset: 'merciful', deathEnabled: false });
  const { store, service } = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => heldAuthority(approverAccountId),
    linkedChasterId: async id => id === 'holder-omerta' ? 'holder-chaster' : null
  });
  store.sessions.push(session({
    status: 'ended',
    classic_rules: strict,
    classic_keyholder_id: 'holder-chaster',
    created_at: '2026-10-18T00:00:00.000Z'
  }));
  await store.setLockedLaunchConfig(accountId, 'css', { chaster_lock_id: null, chaster_required: false });
  await assert.rejects(
    service.saveRules(accountId, { gameId: 'css', preset: 'merciful', deathEnabled: false }),
    error => error.statusCode === 403
  );
  await store.saveRules(accountId, 'css', merciful);
  await store.saveRules(accountId, 'cs16', merciful);
  const newLock = await service.nextSessionSnapshot(accountId, 'css', {
    lockId: 'lock-2',
    keyholderId: 'holder-chaster'
  });
  assert.equal(newLock.carried, true);
  assert.equal(newLock.rules.preset, 'strict');
  assert.equal(newLock.keyholderId, 'holder-chaster');
  const newGame = await service.nextSessionSnapshot(accountId, 'cs16', {
    lockId: 'lock-1',
    keyholderId: 'holder-chaster'
  });
  assert.equal(newGame.carried, true);
  assert.equal(newGame.rules.preset, 'strict');
  assert.equal(newGame.keyholderId, 'holder-chaster');
  store.sessions.push(session({
    id: '33333333-3333-4333-8333-333333333333',
    game_id: 'cs16',
    chaster_lock_id: 'lock-1',
    status: 'active',
    classic_rules: newGame.rules,
    classic_keyholder_id: newGame.keyholderId
  }));
  const holder = await service.status('holder-omerta', 'cs16');
  assert.equal(holder.heldSessions.length, 1);
  assert.equal(holder.heldSessions[0].sessionId, '33333333-3333-4333-8333-333333333333');
  assert.equal(holder.heldSessions[0].rules.preset, 'strict');
  assert.equal(Object.hasOwn(holder.heldSessions[0], 'steam_id'), false);

  store.sessions.push(session({
    id: '55555555-5555-4555-8555-555555555555',
    chaster_lock_id: 'lock-9',
    status: 'ended',
    classic_rules: merciful,
    classic_keyholder_id: null,
    created_at: '2026-10-18T02:00:00.000Z'
  }));
  const kept = await service.nextSessionSnapshot(accountId, 'css', {
    lockId: 'lock-9',
    keyholderId: 'holder-chaster'
  });
  assert.equal(kept.rules.preset, 'strict');
  assert.equal(kept.keyholderId, 'holder-chaster');

  const onlySelf = harness({
    resolveReliefAuthority: async ({ approverAccountId }) => selfLockAuthority(approverAccountId)
  });
  onlySelf.store.sessions.push(session({
    status: 'ended',
    classic_rules: strict,
    classic_keyholder_id: null,
    created_at: '2026-10-18T00:00:00.000Z'
  }));
  await onlySelf.store.saveRules(accountId, 'css', merciful);
  const selfHistory = await onlySelf.service.nextSessionSnapshot(accountId, 'css', {
    lockId: 'lock-1',
    keyholderId: 'holder-chaster'
  });
  assert.equal(selfHistory.carried, true);
  assert.equal(selfHistory.rules.preset, 'strict');
  assert.equal(selfHistory.keyholderId, 'holder-chaster');

  const unverified = await service.nextSessionSnapshot(accountId, 'css', {
    lockId: 'lock-3',
    keyholderUnverified: true
  });
  assert.equal(unverified.carried, true);
  assert.equal(unverified.rules.preset, 'strict');
  assert.equal(unverified.keyholderId, 'holder-chaster');

  const open = harness();
  await open.store.setLockedLaunchConfig(accountId, 'css', { chaster_lock_id: null, chaster_required: false });
  const saved = await open.service.saveRules(accountId, { gameId: 'css', preset: 'merciful' });
  assert.equal(saved.rules.preset, 'merciful');
  open.store.latestKeyholderSession = async () => { throw new Error('db down'); };
  await open.store.setLockedLaunchConfig(accountId, 'css', { chaster_lock_id: null, chaster_required: false });
  await assert.rejects(
    open.service.saveRules(accountId, { gameId: 'css', preset: 'strict' }),
    error => error.statusCode === 503
  );
  assert.equal((await open.store.rulesFor(accountId, 'css')).preset, 'merciful');
});

test('verified servers auto-apply penalties only inside the hour and session caps', async () => {
  const tight = { hourSeconds: 240, sessionSeconds: 180 * 60 };
  const { store, service, applied } = harness({ penaltyCaps: () => tight });
  const registered = await service.registerServer('admin', { gameId: 'css', label: 'Verified' });
  await service.verifyServer(registered.serverId, true, 'staff');
  store.sessions.push(session());
  await service.optIn(session().account_id, { sessionId: session().id, serverId: registered.serverId });
  await service.ingest(registered.bridgeToken, { events: [
    { eventId: 'css-death-cap-1', type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim' } }
  ] });
  assert.equal(applied.length, 1);
  assert.equal(applied[0][2].name, 'add_time');
  assert.equal(applied[0][2].seconds, 180);
  assert.equal(store.judgements[0].disposition, 'applied');
  await service.ingest(registered.bridgeToken, { events: [
    { eventId: 'css-death-cap-2', type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim' } }
  ] });
  assert.equal(applied.length, 1);
  assert.equal(store.judgements[1].disposition, 'pending_approval');
  assert.equal(store.judgements[1].seconds, 180);

  const sessionCap = harness({ penaltyCaps: () => ({ hourSeconds: 60 * 60, sessionSeconds: 200 }) });
  const capped = await sessionCap.service.registerServer('admin', { gameId: 'css', label: 'Session cap' });
  await sessionCap.service.verifyServer(capped.serverId, true, 'staff');
  sessionCap.store.sessions.push(session());
  await sessionCap.service.optIn(session().account_id, { sessionId: session().id, serverId: capped.serverId });
  await sessionCap.service.ingest(capped.bridgeToken, { events: [
    { eventId: 'css-death-session-1', type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim' } },
    { eventId: 'css-death-session-2', type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim', headshot: true } }
  ] });
  assert.equal(sessionCap.applied.length, 1);
  assert.equal(sessionCap.store.judgements[0].disposition, 'applied');
  assert.equal(sessionCap.store.judgements[1].disposition, 'pending_approval');
});

test('parallel auto-penalties stay within the hour and session caps', async () => {
  const caps = { hourSeconds: 360, sessionSeconds: 360 };
  const { store, service, applied } = harness({ penaltyCaps: () => caps });
  const registered = await service.registerServer('admin', { gameId: 'css', label: 'Race' });
  await service.verifyServer(registered.serverId, true, 'staff');
  store.sessions.push(session());
  await service.optIn(session().account_id, { sessionId: session().id, serverId: registered.serverId });
  await Promise.all(Array.from({ length: 6 }, (_, index) => service.ingest(registered.bridgeToken, { events: [
    { eventId: `css-death-race-${index}`, type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim' } }
  ] })));
  const counted = store.judgements.filter(row => ['pending_apply', 'applying', 'applied', 'apply_unknown'].includes(row.disposition));
  const total = counted.reduce((sum, row) => sum + row.seconds, 0);
  assert.equal(store.judgements.length, 6);
  assert.equal(total, 360);
  assert.ok(total <= caps.hourSeconds);
  assert.ok(total <= caps.sessionSeconds);
  assert.equal(applied.length, 2);
  assert.equal(store.judgements.filter(row => row.disposition === 'pending_approval').length, 4);
  assert.equal(store.judgements.filter(row => row.disposition === 'applied').length, 2);
});

test('a classic bridge event reaches the classic handler', async () => {
  const express = require('express');
  const http = require('node:http');
  const fs = require('node:fs');
  const path = require('node:path');
  const { registerClassicCounterStrike } = require('./routes');
  const serverSource = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const classicAt = serverSource.indexOf('registerClassicCounterStrike(app');
  const genericAt = serverSource.indexOf("app.post('/api/locked-launch/bridge/:id/events'");
  assert.ok(classicAt > 0 && classicAt < genericAt);

  function post(app, token) {
    return new Promise((resolve, reject) => {
      const server = app.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        const body = JSON.stringify({ events: [
          { eventId: 'css-death-route-1', type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim' } }
        ] });
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/api/locked-launch/bridge/classic/events',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
            'x-locked-launch-token': token
          }
        }, res => {
          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
          });
        });
        req.on('error', reject);
        req.end(body);
      });
    });
  }

  function mount(order) {
    const { store, service } = harness();
    store.sessions.push(session());
    const app = express();
    app.use(express.json());
    const generic = (req, res, next) => {
      if (order === 'skip' && req.params.id === 'classic') return next();
      res.status(401).json({ error: 'Invalid Locked Launch bridge token' });
    };
    const classic = () => registerClassicCounterStrike(app, {
      service,
      pool: {},
      requireUser: (_req, _res, next) => next(),
      requireAdultAccess: (_req, _res, next) => next(),
      requireStaffOperator: (_req, _res, next) => next(),
      rateLimit: () => true,
      setNoStore: () => {},
      getRequestAuthToken: req => req.get('x-locked-launch-token') || '',
      requestClientIp: () => '127.0.0.1',
      isReliefAdmin: async () => false
    });
    if (order === 'classic-first') {
      classic();
      app.post('/api/locked-launch/bridge/:id/events', generic);
    } else {
      app.post('/api/locked-launch/bridge/:id/events', generic);
      classic();
    }
    return { app, store };
  }

  const reached = mount('classic-first');
  const ok = await post(reached.app, 'personal-token');
  assert.equal(ok.status, 200);
  assert.equal(ok.json.accepted, 1);
  assert.equal(reached.store.judgements.length, 1);
  assert.equal(reached.store.judgements[0].event_key, 'css-death-route-1');

  const shadowed = mount('generic-first');
  const blocked = await post(shadowed.app, 'personal-token');
  assert.equal(blocked.status, 401);
  assert.equal(shadowed.store.judgements.length, 0);

  const skipped = mount('skip');
  const recovered = await post(skipped.app, 'personal-token');
  assert.equal(recovered.status, 200);
  assert.equal(recovered.json.accepted, 1);
  assert.equal(skipped.store.judgements[0].event_key, 'css-death-route-1');
});

test('an account cannot register a sixth Counter-Strike server', async () => {
  const { service } = harness();
  for (let index = 0; index < 5; index += 1) {
    await service.registerServer('admin', { gameId: 'css', label: `Server ${index}` });
  }
  await assert.rejects(service.registerServer('admin', { gameId: 'cs16', label: 'Sixth' }), /five Counter-Strike servers/);
});
