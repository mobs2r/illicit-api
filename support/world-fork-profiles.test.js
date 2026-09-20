'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getWorldForkProfile, availableForkAuth, allowedForkEmotes } = require('./world-fork-profiles');

test('Vandam and Vandame keep separate identities and regional languages', () => {
  const ru = getWorldForkProfile('vandambash');
  const uk = getWorldForkProfile('vandamebash');
  assert.equal(ru.locale, 'ru');
  assert.equal(uk.locale, 'uk');
  assert.notEqual(ru.accountNamespace, uk.accountNamespace);
  assert.equal(getWorldForkProfile('unknown'), null);
});

test('fork login order prefers configured Steam, VK and Yandex, without inventing enabled providers', () => {
  const profile = getWorldForkProfile('vandambash');
  assert.deepEqual(availableForkAuth(profile, { steam: { enabled: true }, vk: { enabled: true }, yandex: { enabled: false }, google: { enabled: true } }), ['steam', 'vk', 'local']);
});

test('Russian emote integrations stay disabled pending an explicit regional review', () => {
  const available = { steam: true, twitch: true, kick: true, discord: true };
  assert.deepEqual(allowedForkEmotes(getWorldForkProfile('vandambash'), available), ['steam']);
  assert.deepEqual(allowedForkEmotes(getWorldForkProfile('vandambash'), available, { twitch: true }), ['steam', 'twitch']);
  assert.deepEqual(allowedForkEmotes(getWorldForkProfile('vandamebash'), available), ['steam', 'twitch', 'kick']);
});
