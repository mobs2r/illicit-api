'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { desktopRedirect, digest, hudFromExtension, normalizeLoopbackCallback, sanitizeTelemetry } = require('./locklink-desktop');

test('LockLink accepts only an exact temporary IPv4 loopback callback', () => {
  assert.equal(normalizeLoopbackCallback('http://127.0.0.1:43123/oauth/callback?ignored=yes'), 'http://127.0.0.1:43123/oauth/callback');
  for (const value of ['https://127.0.0.1:43123/oauth/callback', 'http://localhost:43123/oauth/callback', 'http://127.0.0.1/oauth/callback', 'http://127.0.0.1:43123/other']) {
    assert.throws(() => normalizeLoopbackCallback(value));
  }
});

test('LockLink desktop state and grants are represented only by keyed hashes', () => {
  assert.equal(digest('grant', 'secret'), digest('grant', 'secret'));
  assert.notEqual(digest('grant', 'secret'), digest('other', 'secret'));
  const target = new URL(desktopRedirect({ return_to: 'http://127.0.0.1:43123/oauth/callback', desktop_state: 'abc' }, { grant: 'once' }));
  assert.equal(target.searchParams.get('state'), 'abc');
  assert.equal(target.searchParams.get('grant'), 'once');
});

test('LockLink telemetry is bounded and keeps each valid SteamID64', () => {
  const payload = sanitizeTelemetry({
    matchId: 'a'.repeat(64),
    playerSteamId: '76561198964329986',
    stats: { mapName: 'de_mirage', gameMode: 'Competitive', playerName: 'dev', kills: 9999, deaths: 3, result: 'win' }
  });
  assert.equal(payload.playerSteamId, '76561198964329986');
  assert.equal(payload.stats.kills, 200);
  assert.equal(payload.stats.gameMode, 'competitive');
  assert.equal(payload.stats.automation.provider, 'valve_gsi');
  assert.throws(() => sanitizeTelemetry({ matchId: 'bad', playerSteamId: '1', stats: {} }));
});

test('LockLink HUD exposes timer data only when Omerta received visible Chaster time', () => {
  assert.deepEqual(hudFromExtension({ lock: { title: 'Test lock', timer: { state: 'active' }, endDate: '2099-01-01T00:00:00.000Z' } }), {
    lockTitle: 'Test lock', timerVisible: true, endDate: '2099-01-01T00:00:00.000Z'
  });
  assert.equal(hudFromExtension({ lock: { timer: { state: 'hidden' } } }).timerVisible, false);
});
