'use strict';

const assert = require('assert/strict');
const { buildPunishmentPlan, normalizeContract, contractIsTighter } = require('./rules');
const { buildRoundTape } = require('./parse-demo-worker.cjs');
const test = require('node:test');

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
  const [death] = buildRoundTape([{ event_name: 'player_death', tick: 1, user_steamid: 'me' }, { event_name: 'round_end', tick: 2 }], [], 'me');
  assert.equal(death.firstDeath, true);
  assert.equal(death.deaths, 1);
});
