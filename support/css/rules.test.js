'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PRESETS } = require('../chasterstrike/rules');
const { scoreClassicEvent, roundLossSeconds, normalizeRules, classicAutoPenaltiesEnabled, classicPenaltyCaps, rulesAreAsStrict, classifyFetchedKeyholder, seedClassicSession } = require('./rules');

test('deaths, headshot deaths, bomb outcomes, and round losses reuse CS2 preset amounts', () => {
  const balanced = { preset: 'balanced' };
  assert.equal(scoreClassicEvent('player_death', { role: 'victim', weapon: 'ak47' }, balanced).seconds, PRESETS.balanced.death);
  const headshot = scoreClassicEvent('player_death', { role: 'victim', headshot: true, weapon: 'deagle' }, balanced);
  assert.equal(headshot.seconds, PRESETS.balanced.death + PRESETS.balanced.headshot);
  assert.equal(headshot.kind, 'penalty');
  const kill = scoreClassicEvent('player_death', { role: 'attacker', headshot: true }, balanced);
  assert.equal(kill.seconds, -(PRESETS.balanced.kill + PRESETS.balanced.headshot));
  assert.equal(kill.kind, 'relief');
  assert.equal(scoreClassicEvent('player_death', { role: 'attacker', teamkill: true }, balanced).seconds, 0);
  assert.equal(scoreClassicEvent('bomb_planted', { role: 'planter' }, balanced).seconds, -60);
  assert.equal(scoreClassicEvent('bomb_defused', { role: 'defuser' }, balanced).seconds, -90);
  assert.equal(scoreClassicEvent('bomb_exploded', { team: 'CT' }, balanced).seconds, 0);
  assert.equal(scoreClassicEvent('hostage_rescued', { role: 'rescuer' }, balanced).seconds, -90);
  assert.equal(scoreClassicEvent('round_end', { won: false, winner: 'T' }, balanced).seconds, roundLossSeconds('balanced'));
  assert.equal(roundLossSeconds('balanced'), Math.round(PRESETS.balanced.loss / 16));
  assert.equal(scoreClassicEvent('round_end', { won: false, winner: 'draw' }, balanced).seconds, 0);
  assert.equal(scoreClassicEvent('round_mvp', { role: 'player' }, balanced).seconds, PRESETS.balanced.mvp);
  assert.equal(scoreClassicEvent('player_death', { role: 'victim' }, { preset: 'strict' }).seconds, PRESETS.strict.death);
});

test('keyholder toggles remove the matching CS2 consequence', () => {
  const rules = normalizeRules({
    preset: 'merciful',
    deathEnabled: false,
    headshotDeathEnabled: false,
    bombEnabled: false,
    hostageEnabled: false,
    roundLossEnabled: false,
    mvpEnabled: false,
    autoPenalties: false
  });
  assert.equal(rules.autoPenalties, false);
  for (const [type, payload] of [
    ['player_death', { role: 'victim', headshot: true }],
    ['player_death', { role: 'attacker', headshot: true }],
    ['bomb_planted', { role: 'planter' }],
    ['bomb_defused', { role: 'defuser' }],
    ['hostage_rescued', { role: 'rescuer' }],
    ['round_end', { won: false, winner: 'CT' }],
    ['round_mvp', {}]
  ]) assert.equal(scoreClassicEvent(type, payload, rules).seconds, 0, type);
  assert.throws(() => normalizeRules({ preset: 'cruel' }), /preset/);
  assert.equal(classicAutoPenaltiesEnabled({ CLASSIC_CS_AUTO_PENALTIES: 'off' }), false);
  assert.equal(classicAutoPenaltiesEnabled({}), true);
  assert.deepEqual(classicPenaltyCaps({}), { hourSeconds: 60 * 60, sessionSeconds: 180 * 60 });
  assert.deepEqual(classicPenaltyCaps({ CLASSIC_CS_HOUR_CAP_MINUTES: '0', CLASSIC_CS_SESSION_CAP_MINUTES: '15' }), {
    hourSeconds: 0,
    sessionSeconds: 15 * 60
  });
  assert.equal(classicPenaltyCaps({ CLASSIC_CS_HOUR_CAP_MINUTES: 'nope' }).hourSeconds, 60 * 60);
  assert.equal(rulesAreAsStrict({ preset: 'strict' }, { preset: 'balanced' }), true);
  assert.equal(rulesAreAsStrict({ preset: 'merciful' }, { preset: 'balanced' }), false);
  assert.equal(rulesAreAsStrict({ deathEnabled: false }, { deathEnabled: true }), false);
  assert.equal(rulesAreAsStrict({ bombEnabled: true }, { bombEnabled: false }), false);
  assert.equal(rulesAreAsStrict({ autoPenalties: false }, { autoPenalties: true }), false);
});

test('stricter rules compare event seconds, so added relief is rejected', () => {
  const mercifulKill = scoreClassicEvent('player_death', { role: 'attacker' }, { preset: 'merciful' }).seconds;
  const balancedKill = scoreClassicEvent('player_death', { role: 'attacker' }, { preset: 'balanced' }).seconds;
  assert.equal(mercifulKill, -PRESETS.merciful.kill);
  assert.equal(balancedKill, -PRESETS.balanced.kill);
  assert.ok(balancedKill < mercifulKill);
  assert.equal(rulesAreAsStrict({ preset: 'balanced' }, { preset: 'merciful' }), false);
  assert.equal(rulesAreAsStrict(
    { deathEnabled: true, headshotDeathEnabled: false },
    { deathEnabled: false, headshotDeathEnabled: false }
  ), false);
  assert.equal(rulesAreAsStrict({ headshotDeathEnabled: true }, { headshotDeathEnabled: false }), false);
  assert.equal(rulesAreAsStrict({ preset: 'strict' }, { preset: 'balanced' }), true);
  assert.equal(rulesAreAsStrict({ preset: 'balanced' }, { preset: 'balanced' }), true);
});

test('a fetched lock names its keyholder, and a seed prefers that keyholder snapshot', () => {
  assert.deepEqual(classifyFetchedKeyholder({ keyholder: null }), { ok: true, selfLock: true, keyholderId: null });
  assert.deepEqual(classifyFetchedKeyholder({ keyholder: { _id: 'holder-chaster' } }), {
    ok: true,
    selfLock: false,
    keyholderId: 'holder-chaster'
  });
  assert.equal(classifyFetchedKeyholder({ title: 'lock' }).ok, false);
  assert.equal(classifyFetchedKeyholder({ keyholder: {} }).ok, false);
  const strict = { preset: 'strict' };
  const seeded = seedClassicSession({
    sameKeyholder: { classic_rules: strict, classic_keyholder_id: 'holder-chaster' },
    accountRules: { preset: 'merciful' },
    keyholderId: 'holder-chaster'
  });
  assert.equal(seeded.carried, true);
  assert.equal(seeded.rules.preset, 'strict');
  assert.equal(seeded.keyholderId, 'holder-chaster');
  const first = seedClassicSession({ accountRules: { preset: 'merciful' }, keyholderId: 'holder-chaster' });
  assert.equal(first.carried, false);
  assert.equal(first.rules.preset, 'merciful');
  assert.equal(first.keyholderId, 'holder-chaster');
});
