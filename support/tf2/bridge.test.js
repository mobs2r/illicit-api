'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { acceptBridgeEvent } = require('./bridge');

const STEAM = '76561198024494988';

test('bridge events count only the session wearer', () => {
  assert.equal(acceptBridgeEvent({ eventType: 'tf2.death', payload: { steamId: '76561198000000001', weapon: 'knife' } }, STEAM), null);
  const death = acceptBridgeEvent({ eventType: 'tf2.death', payload: { steamId: STEAM, role: 'victim', weapon: 'tf_rocketlauncher', attackerSteamId: '76561198000000001' } }, STEAM);
  assert.equal(death.stats.deaths, 1);
  assert.equal(death.stats.weaponDeaths.tf_rocketlauncher, 1);
  assert.equal(JSON.stringify(death).includes('76561198000000001'), false);
  const stab = acceptBridgeEvent({ eventType: 'tf2.backstab', payload: { steamId: STEAM, role: 'attacker', weapon: 'knife' } }, STEAM);
  assert.equal(stab.stats.kills, 1);
  assert.equal(stab.stats.backstabs, 1);
  const drop = acceptBridgeEvent({ eventType: 'tf2.uber', payload: { steamId: STEAM, role: 'drop' } }, STEAM);
  assert.equal(drop.stats.uberDrops, 1);
  assert.equal(drop.stats.classes.medic.played, true);
  const cap = acceptBridgeEvent({ eventType: 'tf2.cap', payload: { steamId: STEAM } }, STEAM);
  assert.equal(cap.stats.caps, 1);
  const lost = acceptBridgeEvent({ eventType: 'tf2.building', payload: { steamId: STEAM, role: 'lost' } }, STEAM);
  assert.equal(lost.stats.buildingsLost, 1);
  assert.equal(acceptBridgeEvent({ eventType: 'tf2.chat', payload: { steamId: STEAM, text: '   ' } }, STEAM), null);
});
