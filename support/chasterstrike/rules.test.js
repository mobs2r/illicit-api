'use strict';

const assert = require('assert/strict');
const { buildPunishmentPlan } = require('./rules');

const base = {
  mapName: 'de_mirage', playerName: 'Player', playerSteamId: '76561198000000000',
  kills: 20, deaths: 15, assists: 5, headshots: 10, headshotPercent: 50,
  kdRatio: 1.33, roundsWon: 13, roundsLost: 10, mvps: 3, result: 'win'
};

const balanced = buildPunishmentPlan(base, 'balanced');
assert.deepEqual(balanced.breakdown[0], { label: '15 deaths', seconds: 2700 });
assert.equal(balanced.actions.length, 1);
assert.equal(balanced.actions[0].name, 'add_time');

const reward = buildPunishmentPlan({ ...base, deaths: 2, kills: 20, kdRatio: 10, mvps: 5 }, 'merciful');
assert.ok(reward.netSeconds < 0);
assert.equal(reward.actions[0].name, 'remove_time');

const severe = buildPunishmentPlan({ ...base, deaths: 20, kills: 8, kdRatio: 0.4, result: 'loss', roundsWon: 5, roundsLost: 13 }, 'strict');
assert.ok(severe.actions.some(action => action.name === 'freeze'));

console.log('Chaster-Strike rules ok');
