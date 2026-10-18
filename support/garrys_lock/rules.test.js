'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('./rules');

test('rules default the hourly cap, keep an explicit zero, and reject unsafe values', () => {
  const [death, relief] = rules.normalizeRules([
    { event: 'player.died', action: 'add', minutes: 5 },
    { id: 'relief', event: 'player.killed', action: 'remove_time', minutes: 2, cap_per_hour: 0, gamemode: '*' }
  ]);
  assert.equal(death.cap_per_hour, 30);
  assert.equal(death.action, 'add_time');
  assert.equal(relief.cap_per_hour, 0);
  assert.equal(relief.gamemode, '');
  assert.throws(() => rules.normalizeRules([{ event: 'server-start', action: 'add_time', minutes: 1 }]), /Unsupported event/);
  assert.throws(() => rules.normalizeRules([{ event: 'player.died', action: 'unlock', minutes: 1 }]), /add_time or remove_time/);
  const previous = process.env.GARRYS_LOCK_MAX_MINUTES;
  process.env.GARRYS_LOCK_MAX_MINUTES = '10';
  try {
    assert.throws(() => rules.normalizeRules([{ event: 'player.died', action: 'add_time', minutes: 11 }]), /1 to 10/);
  } finally {
    if (previous == null) delete process.env.GARRYS_LOCK_MAX_MINUTES;
    else process.env.GARRYS_LOCK_MAX_MINUTES = previous;
  }
});

test('penalties apply on their own and time removal waits unless the server is verified', () => {
  const penalty = { action: 'add_time', requires_approval: false };
  const approval = { action: 'add_time', requires_approval: true };
  const relief = { action: 'remove_time', requires_approval: false };
  const held = { action: 'remove_time', requires_approval: true };
  assert.equal(rules.decideStatus(penalty, false).status, 'apply');
  assert.equal(rules.decideStatus(approval, true).status, 'pending_approval');
  assert.equal(rules.decideStatus(relief, false).status, 'pending_approval');
  assert.equal(rules.decideStatus(relief, true).status, 'apply');
  assert.equal(rules.decideStatus(held, true).status, 'pending_approval');
  assert.equal(rules.decideStatus(relief, true, { keyholderHeld: true, keyholderVerified: true }).status, 'pending_approval');
  assert.equal(rules.decideStatus(relief, true, { keyholderVerified: false }).status, 'skipped');
  assert.equal(rules.decideStatus(relief, false, { keyholderVerified: false }).status, 'skipped');
});

test('conditions and gamemode filters match the event the server will store', () => {
  const rule = rules.normalizeRules([{
    event: 'player.died',
    action: 'add_time',
    minutes: 5,
    gamemode: 'darkrp',
    conditions: { headshot: true, weapon: 'weapon_crowbar' }
  }])[0];
  const hit = { name: 'player.died', gamemode: 'darkrp', payload: { headshot: true, weapon: 'weapon_crowbar' } };
  assert.equal(rules.ruleMatches(rule, hit), true);
  assert.equal(rules.ruleMatches(rule, { ...hit, gamemode: 'ttt' }), false);
  assert.equal(rules.ruleMatches(rule, { ...hit, payload: { headshot: false, weapon: 'weapon_crowbar' } }), false);
  assert.deepEqual(rules.summarizeRules([rule]), [{ event: 'player.died', action: 'add_time', minutes: 5 }]);
  assert.equal('conditions' in rules.summarizeRules([rule])[0], false);
});

test('stricter rules compare penalty and relief minutes per event', () => {
  const penalty = { id: 'death', event: 'player.died', action: 'add_time', minutes: 5, cooldown_s: 10, cap_per_hour: 30 };
  const relief = { id: 'relief', event: 'round.ended', action: 'remove_time', minutes: 2, cooldown_s: 10, cap_per_hour: 4, requires_approval: true, gamemode: 'ttt', conditions: { headshot: true } };
  assert.equal(rules.rulesLoosen([penalty, relief], [penalty, relief]), false);
  assert.equal(rules.rulesLoosen([{ ...penalty, minutes: 8 }], [penalty]), false);
  assert.equal(rules.rulesLoosen([{ ...penalty, minutes: 4 }], [penalty]), true);
  assert.equal(rules.rulesLoosen([penalty], [penalty, relief]), false);
  assert.equal(rules.rulesLoosen([relief], []), true);
  assert.equal(rules.rulesLoosen([], [penalty]), true);
  assert.equal(rules.rulesLoosen([{ ...relief, minutes: 3 }], [relief]), true);
  assert.equal(rules.rulesLoosen([
    { ...penalty, id: 'a', minutes: 5 },
    { ...penalty, id: 'b', minutes: 5 }
  ], [penalty]), false);
  assert.equal(rules.rulesLoosen([
    { ...penalty, id: 'a', minutes: 2 },
    { ...penalty, id: 'b', minutes: 2 }
  ], [penalty]), true);
  assert.equal(rules.rulesLoosen([
    penalty,
    { id: 'hurt', event: 'player.hurt', action: 'add_time', minutes: 1 }
  ], [penalty]), false);
  assert.equal(rules.rulesLoosen('not-rules', [penalty]), true);
  assert.equal(rules.rulesLoosen([
    { id: 'covered-slow', event: 'player.died', action: 'add_time', minutes: 10, cooldown_s: 50 },
    { id: 'covered-fast', event: 'player.died', action: 'add_time', minutes: 10, cooldown_s: 5 }
  ], [
    { id: 'slow', event: 'player.died', action: 'add_time', minutes: 10, cooldown_s: 100 },
    { id: 'fast', event: 'player.died', action: 'add_time', minutes: 5, cooldown_s: 10 }
  ]), false);
});

test('a penalty gamemode that never matches is looser', () => {
  const penalty = { id: 'death', event: 'player.died', action: 'add_time', minutes: 5 };
  assert.equal(rules.rulesLoosen([{ ...penalty, gamemode: 'nonexistent' }], [penalty]), true);
  assert.equal(rules.rulesLoosen([{ ...penalty, gamemode: 'darkrp' }], [{ ...penalty, gamemode: 'darkrp' }]), false);
});

test('a penalty condition that never matches is looser', () => {
  const penalty = { id: 'death', event: 'player.died', action: 'add_time', minutes: 5 };
  assert.equal(rules.rulesLoosen([{ ...penalty, conditions: { never: 'x' } }], [penalty]), true);
  assert.equal(rules.rulesLoosen([{ ...penalty, conditions: { headshot: true } }], [{ ...penalty, conditions: { headshot: true } }]), false);
});

test('a longer penalty cooldown is looser and a shorter one is not', () => {
  const penalty = { id: 'death', event: 'player.died', action: 'add_time', minutes: 5, cooldown_s: 10 };
  assert.equal(rules.rulesLoosen([{ ...penalty, cooldown_s: 86400 }], [penalty]), true);
  assert.equal(rules.rulesLoosen([{ ...penalty, cooldown_s: 0 }], [penalty]), false);
});

test('a smaller penalty cap is looser and an unlimited cap is not', () => {
  const penalty = { id: 'death', event: 'player.died', action: 'add_time', minutes: 5, cap_per_hour: 30 };
  assert.equal(rules.rulesLoosen([{ ...penalty, cap_per_hour: 1 }], [penalty]), true);
  assert.equal(rules.rulesLoosen([{ ...penalty, cap_per_hour: 0 }], [penalty]), false);
  assert.equal(rules.rulesLoosen([{ ...penalty, cap_per_hour: 40 }], [penalty]), false);
  assert.equal(rules.rulesLoosen([{ ...penalty, cap_per_hour: 1 }], [{ ...penalty, cap_per_hour: 0 }]), true);
});

test('turning penalty approval on is looser and leaving it off is not', () => {
  const penalty = { id: 'death', event: 'player.died', action: 'add_time', minutes: 5, requires_approval: false };
  assert.equal(rules.rulesLoosen([{ ...penalty, requires_approval: true }], [penalty]), true);
  assert.equal(rules.rulesLoosen([penalty], [penalty]), false);
  assert.equal(rules.rulesLoosen([{ ...penalty, requires_approval: true }], [{ ...penalty, requires_approval: true }]), false);
  assert.equal(rules.rulesLoosen([penalty], [{ ...penalty, requires_approval: true }]), false);
});

test('a new relief is looser', () => {
  const penalty = { id: 'death', event: 'player.died', action: 'add_time', minutes: 30 };
  const relief = { id: 'r1', event: 'player.killed', action: 'remove_time', minutes: 5 };
  assert.equal(rules.rulesLoosen([penalty, relief], [penalty]), true);
  assert.equal(rules.rulesLoosen([{ ...penalty, minutes: 60 }, { ...relief, event: 'player.died' }], [penalty]), true);
});

test('more relief minutes are looser and fewer are not', () => {
  const relief = { id: 'r1', event: 'player.killed', action: 'remove_time', minutes: 5, cap_per_hour: 2, cooldown_s: 600 };
  assert.equal(rules.rulesLoosen([{ ...relief, minutes: 8 }], [relief]), true);
  assert.equal(rules.rulesLoosen([{ ...relief, minutes: 2 }], [relief]), false);
});

test('a wider relief filter is looser and a narrower one is not', () => {
  const relief = { id: 'r1', event: 'player.killed', action: 'remove_time', minutes: 5, gamemode: 'ttt', conditions: { headshot: true } };
  assert.equal(rules.rulesLoosen([{ ...relief, gamemode: '' }], [relief]), true);
  assert.equal(rules.rulesLoosen([{ ...relief, gamemode: 'darkrp' }], [relief]), true);
  assert.equal(rules.rulesLoosen([{ ...relief, conditions: {} }], [relief]), true);
  assert.equal(rules.rulesLoosen([{ ...relief, gamemode: 'ttt', conditions: { headshot: true, weapon: 'crowbar' } }], [relief]), false);
  assert.equal(rules.rulesLoosen([{ ...relief, gamemode: 'sandbox' }], [{ ...relief, gamemode: '' }]), false);
});

test('a higher relief cap or an unlimited relief cap is looser', () => {
  const relief = { id: 'r1', event: 'player.killed', action: 'remove_time', minutes: 5, cap_per_hour: 2, cooldown_s: 600 };
  assert.equal(rules.rulesLoosen([{ ...relief, cap_per_hour: 0 }], [relief]), true);
  assert.equal(rules.rulesLoosen([{ ...relief, cap_per_hour: 4 }], [relief]), true);
  assert.equal(rules.rulesLoosen([{ ...relief, cap_per_hour: 1 }], [relief]), false);
  assert.equal(rules.rulesLoosen([{ ...relief, cap_per_hour: 1 }], [{ ...relief, cap_per_hour: 0 }]), false);
});

test('a shorter relief cooldown is looser and a longer one is not', () => {
  const relief = { id: 'r1', event: 'player.killed', action: 'remove_time', minutes: 5, cooldown_s: 600, cap_per_hour: 2 };
  assert.equal(rules.rulesLoosen([{ ...relief, cooldown_s: 0 }], [relief]), true);
  assert.equal(rules.rulesLoosen([{ ...relief, cooldown_s: 1200 }], [relief]), false);
});

test('turning relief approval off is looser and turning it on is not', () => {
  const relief = { id: 'r1', event: 'player.killed', action: 'remove_time', minutes: 5, requires_approval: true };
  assert.equal(rules.rulesLoosen([{ ...relief, requires_approval: false }], [relief]), true);
  assert.equal(rules.rulesLoosen([{ ...relief, requires_approval: true }], [{ ...relief, requires_approval: false }]), false);
});

test('renaming a relief is a new relief because its counters follow the rule id', () => {
  const relief = { id: 'r1', event: 'player.killed', action: 'remove_time', minutes: 5, cooldown_s: 600, cap_per_hour: 2 };
  assert.equal(rules.rulesLoosen([{ ...relief, id: 'r2' }], [relief]), true);
  assert.equal(rules.rulesLoosen([relief], [relief]), false);
  assert.equal(rules.rulesLoosen([{ ...relief, minutes: 2 }], [relief]), false);
});

test('custom events are player-scoped only when they carry a SteamID', () => {
  assert.equal(rules.eventNeedsPlayer('custom.deathrun_finish', '76561198000000001'), true);
  assert.equal(rules.eventNeedsPlayer('custom.zs_wave_changed', ''), false);
  assert.equal(rules.eventNeedsPlayer('darkrp.lockdown_started', '76561198000000001'), false);
  assert.equal(rules.eventNeedsPlayer('round.ended', ''), false);
  assert.equal(rules.eventNeedsPlayer('player.died', '76561198000000001'), true);
  const batch = rules.prepareBatch({ eventType: 'player.died', payload: { weapon: 'crowbar' } });
  assert.equal(batch.events.length, 1);
  assert.match(batch.events[0].id, /^[a-f0-9]{32}$/);
  const previous = process.env.GARRYS_LOCK_EVENT_BATCH;
  process.env.GARRYS_LOCK_EVENT_BATCH = '1';
  try {
    const limited = rules.prepareBatch({ events: [{ id: 'aaaaaaaa', event: 'player.died' }, { id: 'bbbbbbbb', event: 'player.hurt' }] });
    assert.equal(limited.events[0].overflow, false);
    assert.equal(limited.events[1].overflow, true);
  } finally {
    if (previous == null) delete process.env.GARRYS_LOCK_EVENT_BATCH;
    else process.env.GARRYS_LOCK_EVENT_BATCH = previous;
  }
  assert.throws(() => rules.prepareBatch({ events: Array.from({ length: 41 }, () => ({ event: 'player.died' })) }), /40/);
});

test('payload sanitizing drops forged server fields and SteamIDs that are not opted in', () => {
  const clean = rules.sanitizePayload({
    weapon: 'crowbar',
    gamemode: 'sandbox',
    variant: 'darkrp',
    steamid: '76561198000000009',
    nested: { no: true },
    note: 'x'.repeat(200)
  });
  assert.deepEqual(Object.keys(clean), ['weapon', 'note']);
  assert.equal(clean.note.length, 80);
  const stripped = rules.stripForeignSteamIds({
    attacker: '76561198000000002',
    victim: '76561198000000001'
  }, new Set(['76561198000000001']));
  assert.equal(stripped.attacker, '');
  assert.equal(stripped.victim, '76561198000000001');
});
