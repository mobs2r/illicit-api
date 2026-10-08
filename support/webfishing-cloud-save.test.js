'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sanitizeWebfishingProgress,
  normalizeSaveSource,
  webfishingCloudSaveSummary,
  MAX_SNAPSHOT_BYTES
} = require('./webfishing-cloud-save');

test('keeps progression and drops economy fields', () => {
  const { progress, dropped } = sanitizeWebfishingProgress({
    badge_level: 12.7,
    badge_xp: 340,
    journal_logs: { lake: { bluegill: { count: 3, record: 21.5, quality: [0, 1] } } },
    rod_power_level: 999,
    bait_selected: 'worms',
    cosmetics_equipped: { species: 'species_cat', accessory: ['acc_hat'] },
    money: 1e9,
    inventory: [{ id: 'fish_lake_bluegill' }],
    saved_aqua_fish: { id: 'fish_rare' },
    hotbar: { 0: 1 }
  });
  assert.equal(progress.badge_level, 12);
  assert.equal(progress.rod_power_level, 100);
  assert.equal(progress.bait_selected, 'worms');
  assert.deepEqual(progress.journal_logs.lake.bluegill.quality, [0, 1]);
  assert.deepEqual(progress.cosmetics_equipped.accessory, ['acc_hat']);
  for (const key of ['money', 'inventory', 'saved_aqua_fish', 'hotbar']) {
    assert.equal(key in progress, false);
    assert.ok(dropped.includes(key));
  }
});

test('rejects non-objects, oversized snapshots and bad scalars', () => {
  assert.throws(() => sanitizeWebfishingProgress(null), /must be an object/);
  assert.throws(() => sanitizeWebfishingProgress([]), /must be an object/);
  const huge = { journal_logs: { blob: 'x'.repeat(MAX_SNAPSHOT_BYTES) } };
  assert.throws(() => sanitizeWebfishingProgress(huge), error => error.statusCode === 413);
  const { progress, dropped } = sanitizeWebfishingProgress({ badge_level: 'lots', bait_selected: 5 });
  assert.deepEqual(progress, {});
  assert.deepEqual(dropped.sort(), ['badge_level', 'bait_selected']);
});

test('ignores prototype keys inside trees', () => {
  const input = JSON.parse('{"saved_tags":{"__proto__":{"polluted":true},"ok":1}}');
  const { progress } = sanitizeWebfishingProgress(input);
  assert.deepEqual(Object.keys(progress.saved_tags), ['ok']);
  assert.equal({}.polluted, undefined);
});

test('normalizes save sources', () => {
  assert.equal(normalizeSaveSource('native_import'), 'native_import');
  assert.equal(normalizeSaveSource('NATIVE_IMPORT'), 'native_import');
  assert.equal(normalizeSaveSource('anything'), 'cloud');
});

test('summarizes a cloud save for the inventory page', () => {
  assert.deepEqual(webfishingCloudSaveSummary(null), { exists: false, revision: 0 });
  const summary = webfishingCloudSaveSummary({
    revision: '4',
    source: 'native_import',
    progress: {
      badge_level: 9,
      journal_logs: { lake: { a: {}, b: {} }, ocean: { a: {}, c: {} } },
      completed_quests: ['q1', 'q2'],
      rod_luck_level: 2
    }
  });
  assert.equal(summary.revision, 4);
  assert.equal(summary.level, 9);
  assert.equal(summary.species_logged, 3);
  assert.equal(summary.quests_completed, 2);
  assert.equal(summary.rod_levels.luck, 2);
});
