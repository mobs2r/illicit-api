'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCommandGuard, abuseLimits } = require('./command-guard');

function guard(overrides = {}) {
  const logs = [];
  let now = 1_000_000;
  const service = createCommandGuard({ now: () => now, log: event => logs.push(event), overrides });
  return { service, logs, advance: ms => { now += ms; }, at: () => now };
}

test('cooldown, duplicates, and unknown commands do not send and unknowns escalate', () => {
  const cooled = guard();
  assert.equal(cooled.service.consider('1', 'ping', cooled.at()).allow, true);
  assert.deepEqual(cooled.service.consider('1', 'status', cooled.at() + 1000), { allow: false, reason: 'cooldown' });
  assert.equal(cooled.logs.at(-1).reason, 'cooldown');
  cooled.advance(3000);
  assert.equal(cooled.service.consider('1', 'status', cooled.at()).allow, true);
  const copied = guard();
  assert.equal(copied.service.consider('1', 'ping', copied.at()).allow, true);
  copied.advance(5000);
  assert.deepEqual(copied.service.consider('1', 'ping', copied.at()), { allow: false, reason: 'duplicate' });
  const muted = guard();
  for (let n = 0; n < 3; n++) assert.equal(muted.service.consider('9', 'unknown', muted.at()).allow, false);
  assert.equal(muted.logs.some(event => event.reason === 'mute' && event.detail === 'level=1'), true);
  assert.equal(muted.logs.some(event => /secret|!nope/.test(JSON.stringify(event))), false);
  assert.deepEqual(muted.service.consider('9', 'ping', muted.at()), { allow: false, reason: 'muted' });
  muted.advance(5 * 60 * 1000 + 1);
  assert.equal(muted.service.consider('9', 'ping', muted.at()).allow, true);
  for (let n = 0; n < 3; n++) muted.service.consider('9', 'unknown', muted.at());
  assert.equal(muted.logs.some(event => event.detail === 'level=2'), true);
  assert.equal(muted.service.consider('9', 'rank', muted.at()).allow, false);
  muted.advance(30 * 60 * 1000 - 1);
  assert.equal(muted.service.consider('9', 'rank', muted.at()).allow, false);
  muted.advance(1);
  assert.equal(muted.service.consider('9', 'rank', muted.at()).allow, true);
});

test('messages during a mute raise the next mute step', () => {
  const { service, logs, at, advance } = guard();
  for (let n = 0; n < 3; n++) service.consider('4', 'unknown', at());
  for (let n = 0; n < 5; n++) assert.equal(service.consider('4', 'ping', at() + 1000).reason, 'muted');
  assert.equal(logs.filter(event => event.reason === 'mute').at(-1).detail, 'level=2');
  advance(30 * 60 * 1000);
  assert.equal(service.consider('4', 'ping', at()).allow, false);
  advance(1000);
  assert.equal(service.consider('4', 'ping', at()).allow, true);
});

test('daily overflow is quiet until every tenth extra command, which is a strike', () => {
  const { service, logs, at } = guard({ dailyCap: 2, cooldownMs: 0, duplicateWindowMs: 0 });
  assert.equal(service.consider('3', 'ping', at()).allow, true);
  assert.equal(service.consider('3', 'status', at()).allow, true);
  for (let n = 0; n < 9; n++) assert.equal(service.consider('3', `cmd${n}`, at()).reason, 'daily');
  assert.equal(logs.some(event => event.reason === 'mute'), false);
  assert.equal(service.consider('3', 'cmd9', at()).reason, 'daily');
  assert.equal(logs.filter(event => event.reason === 'daily').length >= 1, true);
  assert.equal(logs.some(event => event.reason === 'mute'), false);
  for (let n = 0; n < 20; n++) service.consider('3', `more${n}`, at());
  assert.equal(logs.some(event => event.reason === 'mute' && event.detail === 'level=1'), true);
  assert.equal(service.consider('3', 'later', at()).reason, 'muted');
});

test('a global cap and the circuit breaker stop replies without blaming one quiet user', () => {
  const global = guard({ globalPerMinute: 2, cooldownMs: 0 });
  assert.equal(global.service.consider('a', 'ping', global.at()).allow, true);
  assert.equal(global.service.consider('b', 'ping', global.at()).allow, true);
  assert.deepEqual(global.service.consider('c', 'ping', global.at()), { allow: false, reason: 'global' });
  global.advance(60000);
  assert.equal(global.service.consider('c', 'ping', global.at()).allow, true);
  const flood = guard({ breakerThreshold: 5, breakerPauseMs: 10000, breakerWindowMs: 60000, cooldownMs: 0, duplicateWindowMs: 0 });
  for (let n = 0; n < 4; n++) assert.equal(flood.service.consider('z', 'ping', flood.at()).allow, true);
  assert.deepEqual(flood.service.consider('z', 'ping', flood.at()), { allow: false, reason: 'breaker' });
  assert.equal(flood.service.holding(), true);
  assert.equal(flood.logs.some(event => event.reason === 'breaker' && event.detail === 'open'), true);
  flood.advance(10000);
  assert.equal(flood.service.holding(), false);
  flood.advance(50000);
  assert.equal(flood.service.consider('z', 'status', flood.at()).allow, true);
});

test('zero windows disable cooldown and duplicate checks, and env overrides clamp', () => {
  const { service, at } = guard({ cooldownMs: 0, duplicateWindowMs: 0 });
  assert.equal(service.consider('1', 'ping', at()).allow, true);
  assert.equal(service.consider('1', 'ping', at()).allow, true);
  const limits = abuseLimits({
    CHASTERSTRIKE_CMD_PER_MINUTE: '99',
    CHASTERSTRIKE_CMD_COOLDOWN_MS: 'nope',
    CHASTERSTRIKE_CMD_DAILY_CAP: '0'
  }, { dailyCap: 7 });
  assert.equal(limits.perMinute, 30);
  assert.equal(limits.cooldownMs, 3000);
  assert.equal(limits.dailyCap, 7);
  assert.equal(abuseLimits({ CHASTERSTRIKE_CMD_BREAKER: '3' }).breakerThreshold, 5);
  assert.deepEqual(abuseLimits().muteStepsMs, [5 * 60 * 1000, 30 * 60 * 1000, 6 * 60 * 60 * 1000]);
});
