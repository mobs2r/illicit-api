'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClassicService, createMemoryStore, classifyFetchedLock, hashToken } = require('./service');

function harness(options = {}) {
  const store = createMemoryStore();
  const applied = [];
  const recorded = [];
  let sequence = 0;
  const service = createClassicService({
    store,
    now: () => Date.parse('2026-10-18T00:00:00Z'),
    randomId: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`,
    autoPenaltiesEnabled: () => options.autoPenalties !== false,
    applyLockTime: async (...args) => {
      if (options.failApply) throw new Error('Chaster rejected the action');
      applied.push(args);
    },
    recordEvent: async (...args) => recorded.push(args),
    inspectLock: options.inspectLock,
    chasterUserId: options.chasterUserId,
    isStaffAdmin: options.isStaffAdmin,
    keyholderAccountId: options.keyholderAccountId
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
  assert.equal(applied.length, 1);
  assert.equal(applied[0][2].name, 'add_time');
  assert.equal(applied[0][2].seconds, 195);
  const again = await service.ingest(registered.bridgeToken, { events: [
    { eventId: 'css-death-victim-1', type: 'player_death', steamId: '76561197960290419', payload: { role: 'victim' } }
  ] });
  assert.equal(again.duplicates, 1);
  assert.equal(applied.length, 1);
});

test('time removal waits unless the server is staff-verified', async () => {
  const { store, service, applied } = harness();
  const registered = await service.registerServer('admin', { gameId: 'cs16', label: '1.6' });
  store.sessions.push(session({ game_id: 'cs16' }));
  await service.optIn(session().account_id, { sessionId: session().id, serverId: registered.serverId });
  await service.ingest(registered.bridgeToken, { events: [
    { eventId: 'cs16-plant-0001', type: 'bomb_planted', steamId: '[U:1:24691]', payload: { role: 'planter' } }
  ] });
  assert.equal(applied.length, 0);
  assert.equal(store.judgements[0].disposition, 'recorded');
  assert.equal(store.judgements[0].seconds, -60);
  await service.verifyServer(registered.serverId, true, 'staff');
  const verified = store.servers[0];
  assert.equal(verified.verified, true);
  store.sessions.push(session({
    id: '33333333-3333-4333-8333-333333333333',
    game_id: 'cs16',
    bridge_token_hash: hashToken('second')
  }));
  await service.optIn(session().account_id, { sessionId: '33333333-3333-4333-8333-333333333333', serverId: registered.serverId });
  await service.ingest(registered.bridgeToken, { events: [
    { eventId: 'cs16-defuse-0001', type: 'bomb_defused', steamId: 'STEAM_1:1:12345', payload: { role: 'defuser' } }
  ] });
  assert.equal(applied.at(-1)[2].name, 'remove_time');
  assert.equal(applied.at(-1)[2].seconds, 90);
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

test('the wearer cannot approve relief on a keyholder lock, staff can, and a self-lock wearer can', async () => {
  const holder = harness({
    inspectLock: async () => ({ verified: true, selfLock: false, keyholderId: 'holder-chaster', wearerId: 'wearer-chaster' }),
    chasterUserId: async accountId => {
      if (accountId === session().account_id) return 'wearer-chaster';
      if (accountId === 'holder-omerta') return 'holder-chaster';
      return null;
    },
    isStaffAdmin: async accountId => accountId === 'staff-admin',
    keyholderAccountId: async id => id === 'holder-chaster' ? 'holder-omerta' : null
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
  assert.equal(holder.applied.at(-1)[0], 'holder-omerta');
  assert.equal(holder.applied.at(-1)[2].name, 'remove_time');
  assert.equal(holder.applied.length, 2);

  const self = harness({
    inspectLock: async () => ({ verified: true, selfLock: true, keyholderId: null, wearerId: 'wearer-chaster' }),
    chasterUserId: async accountId => accountId === session().account_id ? 'wearer-chaster' : null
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

test('a fetched Chaster lock names the keyholder only when the wearer token matches', () => {
  const lock = {
    id: 'lock-1',
    wearerProfile: { id: 'wearer-chaster' },
    keyholderProfile: { id: 'holder-chaster' }
  };
  assert.equal(classifyFetchedLock('lock-1', lock, 'wearer-chaster').keyholderId, 'holder-chaster');
  assert.equal(classifyFetchedLock('lock-1', lock, 'wearer-chaster').selfLock, false);
  assert.equal(classifyFetchedLock('lock-1', { ...lock, keyholderProfile: {} }, 'wearer-chaster').selfLock, true);
  assert.equal(classifyFetchedLock('lock-1', lock, 'someone-else').verified, false);
  assert.equal(classifyFetchedLock('lock-1', { id: 'lock-1', wearerProfile: { id: 'wearer-chaster' }, keyholderProfile: { username: 'Holder' } }, 'wearer-chaster').verified, false);
  assert.equal(classifyFetchedLock('other', lock, 'wearer-chaster').verified, false);
});

test('an account cannot register a sixth Counter-Strike server', async () => {
  const { service } = harness();
  for (let index = 0; index < 5; index += 1) {
    await service.registerServer('admin', { gameId: 'css', label: `Server ${index}` });
  }
  await assert.rejects(service.registerServer('admin', { gameId: 'cs16', label: 'Sixth' }), /five Counter-Strike servers/);
});
