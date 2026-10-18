'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { toSteamId64, steamAliases } = require('./steamid');

test('STEAM_0, STEAM_1, and Steam3 convert to the same SteamID64', () => {
  const steamId = '76561197960290419';
  assert.equal(toSteamId64('STEAM_0:1:12345'), steamId);
  assert.equal(toSteamId64('STEAM_1:1:12345'), steamId);
  assert.equal(toSteamId64('steam_0:1:12345'), steamId);
  assert.equal(toSteamId64('[U:1:24691]'), steamId);
  assert.equal(toSteamId64(steamId), steamId);
  assert.deepEqual(steamAliases('STEAM_0:1:12345'), [
    steamId,
    'STEAM_0:1:12345',
    'STEAM_1:1:12345',
    '[U:1:24691]'
  ]);
});

test('LAN, pending, and malformed auth ids are rejected', () => {
  for (const value of ['', 'STEAM_ID_LAN', 'STEAM_ID_PENDING', 'VALVE_ID_LAN', 'BOT', 'STEAM_2:1:1', 'STEAM_0:2:1', '[U:0:1]', '7656119', '123']) {
    assert.equal(toSteamId64(value), null, value);
    assert.deepEqual(steamAliases(value), []);
  }
});
