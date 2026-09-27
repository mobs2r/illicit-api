'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeDemoDetails, normalizeSteamId64, safeDemosTfUrl } = require('./demos-tf');

test('accepts SteamID64 and only demos.tf download hosts', () => {
  assert.equal(normalizeSteamId64('76561198024494988'), '76561198024494988');
  assert.throws(() => normalizeSteamId64('STEAM_0:1:2'));
  assert.equal(safeDemosTfUrl('https://freezer.demos.tf/aa/bb/match.dem'), 'https://freezer.demos.tf/aa/bb/match.dem');
  assert.throws(() => safeDemosTfUrl('https://freezer.demos.tf.evil.test/match.dem'));
});

test('requires the linked wearer in full demo details', () => {
  const details = normalizeDemoDetails({
    id: 42, url: 'https://static.demos.tf/match.dem', name: 'match.dem', map: 'cp_process',
    players: [{ steamid: '76561198024494988', name: 'Wearer', team: 'red', class: 'scout', kills: 12, assists: 3, deaths: 8 }]
  }, '76561198024494988');
  assert.equal(details.wearer.kills, 12);
  assert.throws(() => normalizeDemoDetails({ ...details, players: [] }, '76561198024494988'));
});
