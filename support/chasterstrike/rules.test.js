'use strict';

const assert = require('assert/strict');
const { buildPunishmentPlan, normalizeContract, contractIsTighter, classifyGameMode } = require('./rules');
const { buildRoundTape, modeSignals } = require('./parse-demo-worker.cjs');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const base = {
  mapName: 'de_mirage', playerName: 'Player', playerSteamId: '76561198000000000',
  kills: 20, deaths: 15, assists: 5, headshots: 10, headshotPercent: 50,
  kdRatio: 1.33, roundsWon: 13, roundsLost: 10, mvps: 3, result: 'win', gameMode: 'competitive'
};

test('healthy wins earn relief, while stinkers still add time', () => {
  for (const preset of ['merciful', 'balanced']) {
    const plan = buildPunishmentPlan(base, preset);
    assert.ok(plan.netSeconds < 0);
    assert.equal(plan.actions[0].name, 'remove_time');
    assert.equal(plan.breakdown.reduce((sum, line) => sum + line.seconds, 0), plan.netSeconds);
  }
  const stinker = buildPunishmentPlan({ ...base, kills: 2, deaths: 7, assists: 0, headshots: 0, mvps: 0, result: 'loss' }, 'merciful');
  assert.ok(stinker.netSeconds > 0);
});

const reward = buildPunishmentPlan({ ...base, deaths: 2, kills: 20, kdRatio: 10, mvps: 5 }, 'merciful');
assert.ok(reward.netSeconds < 0);
assert.equal(reward.actions[0].name, 'remove_time');

const severe = buildPunishmentPlan({ ...base, deaths: 20, kills: 8, kdRatio: 0.4, result: 'loss', roundsWon: 5, roundsLost: 13 }, 'strict');
assert.ok(severe.actions.some(action => action.name === 'freeze'));

test('round tape credits clutch wins and multi-kills, taxes first deaths', () => {
  const plan = buildPunishmentPlan({ ...base, rounds: [
    { n: 1, won: true, kills: 3, assists: 1, clutchWon: true },
    { n: 2, won: false, kills: 0, deaths: 1, firstDeath: true }
  ] });
  const lines = plan.breakdown.filter(row => row.label.startsWith('ROUND'));
  assert.equal(lines.length, 2);
  assert.ok(lines[0].seconds < 0);
  assert.ok(lines[1].seconds > 0);
});

test('lost 1v3 clutch requires match point, match loss, and freeze opt-in', () => {
  const stats = { ...base, result: 'loss', rounds: [{ n: 24, won: false, clutchAlive: 3, clutchWon: false, matchPoint: true }] };
  const freezes = (s, preset, contract) => buildPunishmentPlan(s, preset, contract).actions.some(a => a.name === 'freeze');
  assert.equal(freezes(stats, 'balanced'), true);
  assert.equal(freezes(stats, 'merciful'), false);
  assert.equal(freezes(stats, 'strict', { clutchFreeze: false }), false);
  assert.equal(freezes({ ...stats, result: 'win' }, 'strict'), false);
  assert.equal(freezes({ ...stats, rounds: [{ ...stats.rounds[0], matchPoint: false }] }, 'strict'), false);
});

test('unknown and casual modes never silently grant relief', () => {
  for (const gameMode of [undefined, 'casual', 'deathmatch', '0']) {
    const plan = buildPunishmentPlan({ ...base, gameMode }, 'merciful');
    assert.equal(plan.confidence, 'low');
    assert.equal(plan.netSeconds, 0);
    assert.ok(plan.modeWarning);
    assert.ok(buildPunishmentPlan({ ...base, gameMode }, 'merciful', { officialOnly: false }).netSeconds < 0);
  }
  assert.equal(buildPunishmentPlan(base, 'merciful', { dailyReliefCapSeconds: 60 }).netSeconds, -60);
  assert.throws(() => buildPunishmentPlan(base, 'bogus'), /Unknown/);
  assert.throws(() => normalizeContract({ killCredit: Infinity }), /Invalid/);
  assert.throws(() => normalizeContract({ clutchFreeze: 'true' }), /Invalid/);
});

test('demo convars, roster and Valve flag decide the mode instead of the header', () => {
  const cvar = (name, value) => ({ event_name: 'server_cvar', name, value });
  const five = ['a', 'b', 'c', 'd', 'e'].flatMap(id => [{ steamid: `t${id}`, team_number: 2 }, { steamid: `c${id}`, team_number: 3 }]);
  const three = five.filter(p => /[abc]$/.test(p.steamid));
  const signals = modeSignals([cvar('game_type', '0'), cvar('game_mode', '1')], five, [{ is_valve_dedicated_server: true }]);
  assert.deepEqual(signals, { gameType: '0', gameModeId: '1', skirmishId: '0', teamSize: 5, valveServer: true });
  assert.deepEqual(classifyGameMode(signals), { gameMode: 'competitive', modeVerified: true });
  assert.deepEqual(classifyGameMode({ gameType: '0', gameModeId: '2' }), { gameMode: 'wingman', modeVerified: true });
  assert.deepEqual(classifyGameMode({ gameType: '1', gameModeId: '2' }), { gameMode: 'deathmatch', modeVerified: true });
  assert.deepEqual(classifyGameMode({ gameType: '9', gameModeId: '9' }), { gameMode: '9:9', modeVerified: false });
  assert.deepEqual(classifyGameMode({}), { gameMode: 'unknown', modeVerified: false });
  // An official 3v3 is RUSH, but unverified until Valve's mode values are known.
  const rush = modeSignals([cvar('game_type', '0'), cvar('game_mode', '0')], three, [{ is_valve_dedicated_server: 1 }]);
  assert.deepEqual(classifyGameMode(rush), { gameMode: 'rush', modeVerified: false });
  assert.equal(classifyGameMode({ ...rush, valveServer: false }).gameMode, 'casual');
  assert.equal(modeSignals([], three.slice(1), []).teamSize, 0, 'Uneven rosters never claim a team size');
  assert.equal(modeSignals([], three, []).valveServer, undefined);
});

test('RUSH scores a short 3v3 match on its own scale', () => {
  const rush = { ...base, gameMode: 'rush', modeVerified: true, valveServer: true, kills: 9, deaths: 7, assists: 2, headshots: 4, mvps: 1, result: 'win', roundsWon: 7, roundsLost: 3 };
  const plan = buildPunishmentPlan(rush);
  assert.equal(plan.confidence, 'high');
  assert.equal(plan.breakdown.find(l => l.label === 'MATCH · Win reward').seconds, -300);
  const loss = buildPunishmentPlan({ ...rush, result: 'loss', kills: 2, deaths: 10, assists: 0, headshots: 0, mvps: 0 }, 'strict');
  assert.equal(loss.breakdown.find(l => l.label === 'MATCH · Loss').seconds, 600);
  assert.ok(loss.netSeconds <= 10800);
  assert.ok(loss.actions.some(a => a.name === 'freeze' && /8\+ deaths/.test(a.reason)), 'Severe-loss cliff scales to 15-round RUSH');
  assert.equal(buildPunishmentPlan({ ...rush, result: 'loss', kills: 2, deaths: 10 }, 'strict', { clutchFreeze: false }).actions.some(a => a.name === 'freeze'), false);
  assert.equal(buildPunishmentPlan({ ...base, result: 'loss', kills: 2, deaths: 10 }, 'strict').actions.some(a => a.name === 'freeze'), false, 'Competitive keeps its 16-death cliff');
  const unverified = buildPunishmentPlan({ ...rush, modeVerified: false });
  assert.equal(unverified.confidence, 'low');
  assert.match(unverified.modeWarning, /unconfirmed/);
  assert.equal(unverified.netSeconds, 0);
  assert.ok(buildPunishmentPlan({ ...rush, modeVerified: false }, 'balanced', { officialOnly: false }).netSeconds < 0);
  assert.equal(buildPunishmentPlan({ ...base, valveServer: false }).confidence, 'low');
});

test('protected contract comparisons include every adjustable reward', () => {
  const previous = normalizeContract();
  assert.equal(contractIsTighter({ ...previous, deathTax: 240, killCredit: 100 }, previous), true);
  for (const change of [{ preset: 'merciful' }, { killCredit: 151 }, { deathTax: 179 }, { assistFraction: 0.4 }, { clutchFreeze: false }, { officialOnly: false }]) {
    assert.equal(contractIsTighter({ ...previous, ...change }, previous), false);
  }
});

test('synthetic worker rows count combat, objectives and decisive clutch without native bindings', () => {
  const events = [
    { event_name: 'round_start', tick: 1 },
    { event_name: 'player_death', tick: 2, user_steamid: 'friend', attacker_steamid: 'enemy1' },
    { event_name: 'player_death', tick: 3, user_steamid: 'enemy1', attacker_steamid: 'me', headshot: true },
    { event_name: 'player_death', tick: 4, user_steamid: 'enemy2', attacker_steamid: 'me', headshot: '1' },
    { event_name: 'bomb_planted', tick: 5, user_steamid: 'me' },
    { event_name: 'bomb_defused', tick: 6, user_steamid: 'me' },
    { event_name: 'round_end', tick: 7, winner: 2 },
    { event_name: 'cs_win_panel_match', tick: 8 }
  ];
  const ticks = ['me', 'friend', 'enemy1', 'enemy2', 'enemy3'].map(steamid => ({ tick: 1, steamid, team_num: steamid.startsWith('enemy') ? 3 : 2, is_alive: true }));
  const [round] = buildRoundTape(events, ticks, 'me');
  assert.equal(round.kills, 2);
  assert.equal(round.headshots, 2);
  assert.equal(round.multiKill, 2);
  assert.equal(round.clutchAlive, 3);
  assert.equal(round.clutchWon, true);
  assert.equal(round.planted, true);
  assert.equal(round.defused, true);
  assert.equal(round.matchPoint, true);
  assert.equal(round.firstDeath, false);
  const [missing] = buildRoundTape(events, [], 'me');
  assert.equal(missing.won, null);
  assert.equal(missing.clutchAlive, 0);
  const [incompleteRoster] = buildRoundTape(events, ticks, 'me', ['me', 'friend', 'missing-friend']);
  assert.equal(incompleteRoster.clutchAlive, 0);
  const [death] = buildRoundTape([{ event_name: 'player_death', tick: 1, user_steamid: 'me' }, { event_name: 'round_end', tick: 2 }], [], 'me');
  assert.equal(death.firstDeath, false, 'Partial rounds do not invent a first-death tax');
  assert.equal(death.deaths, 1);
});

function applyHarness({ seconds = 60, failRemote = false, confidence = 'high', canRemoveTime = true } = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
  const start = source.indexOf("app.post('/api/chasterstrike/:analysisId/apply',");
  const end = source.indexOf('\n});', start) + 4;
  const logs = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'].map(id => ({
    id, account_id: 'me', action_status: 'pending', chaster_lock_id: 'private-test-lock',
    planned_actions: [{ name: 'remove_time', seconds }], stats: { judgement: { confidence, modeWarning: confidence === 'high' ? '' : 'Unknown mode' } }
  }));
  let route, remoteCalls = 0, lockTail = Promise.resolve();
  const query = async (sql, args = []) => {
    if (/SELECT \* FROM chasterstrike_demo_logs/.test(sql)) return { rows: logs.filter(l => l.id === args[0] && l.account_id === args[1]).map(l => structuredClone(l)) };
    if (/SELECT contract/.test(sql)) return { rows: [{ contract: normalizeContract({ dailyReliefCapSeconds: 60 }) }] };
    if (/SELECT 1 FROM chasterstrike_lock_profiles/.test(sql)) return { rows: [], rowCount: 0 };
    if (/SELECT COALESCE\(SUM/.test(sql)) return { rows: [{ seconds: logs.filter(l => l.reserved).reduce((sum, l) => sum + l.planned_actions[0].seconds, 0) }] };
    if (/SET action_status = 'processing'/.test(sql)) {
      const log = logs.find(l => l.id === args[1] && l.account_id === args[2] && l.action_status === 'pending');
      if (!log) return { rows: [] };
      log.action_status = 'processing'; log.reserved = true;
      return { rows: [structuredClone(log)] };
    }
    if (/SET action_status = \$1/.test(sql)) {
      const log = logs.find(l => l.id === args[4]);
      log.action_status = args[0];
      return { rows: [structuredClone(log)] };
    }
    throw new Error(`Unexpected Strike query: ${sql}`);
  };
  const context = vm.createContext({
    console, rateLimit: () => true, setNoStore() {}, requireUser() {}, requireAdultAccess() {},
    app: { post(_path, ...handlers) { route = handlers.at(-1); } },
    cleanChasterStrikeLockId: value => value || '',
    normalizeChasterStrikeLog: log => log,
    savedChasterStrikePlan: log => log.stats.judgement,
    loadChasterStrikeContract: async () => normalizeContract({ dailyReliefCapSeconds: 60 }),
    contractIsTighter,
    chasterStrikeHttpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
    fetchChasterLocks: async () => [{ id: 'private-test-lock', active: true, canRemoveTime }],
    applyChasterStrikeAction: async () => { remoteCalls++; if (failRemote) throw new Error('Synthetic remote failure'); },
    pool: { query, connect: async () => {
      let unlock;
      return { release() {}, query: async (sql, args) => {
        if (sql === 'BEGIN') return { rows: [] };
        if (sql === 'COMMIT' || sql === 'ROLLBACK') { unlock?.(); return { rows: [] }; }
        if (sql.includes('pg_advisory_xact_lock')) {
          const previous = lockTail;
          lockTail = new Promise(resolve => { unlock = resolve; });
          await previous; return { rows: [] };
        }
        return query(sql, args);
      } };
    } }
  });
  vm.runInContext(source.slice(start, end), context);
  return { logs, remoteCalls: () => remoteCalls, request: async (index = 0, body = {}) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.body = data; return this; } };
    await route({ steamId: 'me', params: { analysisId: logs[index].id }, body }, res);
    return res;
  } };
}

test('concurrent Apply requests cannot exceed daily relief or repeat a judgement', async () => {
  const h = applyHarness();
  const results = await Promise.all([h.request(0), h.request(1)]);
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
  assert.equal(h.remoteCalls(), 1);
  const applied = h.logs.findIndex(l => l.action_status === 'applied');
  assert.equal((await h.request(applied)).statusCode, 409);
  assert.equal(h.remoteCalls(), 1);
});

test('failed remote action is terminal and keeps its relief reservation', async () => {
  const h = applyHarness({ failRemote: true });
  assert.equal((await h.request()).statusCode, 502);
  assert.equal(h.logs[0].action_status, 'failed');
  assert.equal((await h.request()).statusCode, 409);
  assert.equal((await h.request(1)).statusCode, 409);
  assert.equal(h.remoteCalls(), 1);
});

test('mode acknowledgement and grants are checked before claiming or contacting Chaster', async () => {
  const low = applyHarness({ confidence: 'low' });
  assert.equal((await low.request()).statusCode, 400);
  assert.equal((await low.request(0, { acknowledgeLowConfidence: true })).statusCode, 403);
  assert.equal(low.remoteCalls(), 0);
  assert.equal(low.logs[0].action_status, 'pending');
  const denied = applyHarness({ canRemoveTime: false });
  assert.equal((await denied.request()).statusCode, 403);
  assert.equal(denied.remoteCalls(), 0);
  assert.equal(denied.logs[0].action_status, 'pending');
});
