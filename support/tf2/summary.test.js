'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeParsedDemo, normalizeParserReport } = require('./summary');

const STEAM = '76561198024494988';
const OTHER = '76561198000000001';

function table(name, kills = 9) {
  const numbers = [10, kills, 4, 2, 1, 3, 0, 1, 1, 2, 5, 0, 400, 1, 0, 0, 1500];
  return `${name} | ${numbers.join(' | ')}\n`;
}

test('stock parser JSON merges a unique scoreboard name and ignores duplicate names', () => {
  const json = {
    header: { map: 'cp_process', duration: 1200, server: 'community' },
    users: {
      1: { userId: 1, steamId: '[U:1:64229260]', name: 'Wearer', team: 'red', classes: { 1: 2, scout: 0 } },
      2: { userId: 2, steamId: '[U:1:5]', name: 'Other', team: 'blue', classes: { 3: 1 } }
    },
    deaths: [
      { victim: 1, killer: 2, weapon: 'tf_rocketlauncher', tick: 10 },
      { victim: 2, killer: 1, assister: 1, weapon: 'tf_rocketlauncher', tick: 20 }
    ],
    chat: [{ from: 'Wearer', text: 'gg' }, { from: 'Other', text: 'secret-name' }]
  };
  const merged = normalizeParsedDemo({ jsonText: json, tableText: table('Wearer', 9), steamId: STEAM, source: 'demos_tf' });
  assert.equal(merged.scoreboardMerged, true);
  assert.equal(merged.stats.kills, 9);
  assert.equal(merged.stats.damage, 1500);
  assert.equal(merged.stats.caps, 3);
  assert.equal(merged.stats.classes.scout.spawns, 2);
  assert.deepEqual(merged.stats.chat, ['gg']);
  assert.equal(JSON.stringify(merged).includes(OTHER), false);
  assert.equal(JSON.stringify(merged).includes('secret-name'), false);

  const duplicate = normalizeParsedDemo({
    jsonText: { ...json, users: { ...json.users, 3: { userId: 3, steamId: '[U:1:9]', name: 'Wearer', team: 'blue', classes: {} } } },
    tableText: table('Wearer', 9),
    steamId: STEAM
  });
  assert.equal(duplicate.scoreboardMerged, false);
  assert.equal(duplicate.stats.kills, 1);
});

test('the first-class parser report keeps class, weapon, and a redacted timeline', () => {
  const summary = normalizeParserReport({
    parser: 'peen-fortress-parse',
    header: { map: 'pl_upward', duration: 600, server: 'src' },
    players: [
      {
        steamId: STEAM, name: 'Wearer', scoreboard: true, kills: 3, deaths: 1, assists: 1,
        damage: 800, healing: 0, captures: 1, dominations: 0, revenges: 0, ubercharges: 0,
        headshots: 0, backstabs: 0, buildingsDestroyed: 0,
        classes: [{ class: 'soldier', spawns: 2, seconds: 400, kills: 3, deaths: 1, assists: 1, damage: 800 }],
        weapons: [{ weapon: 'tf_rocketlauncher', kills: 3, deaths: 1, shots: 12, hits: 6 }]
      },
      { steamId: OTHER, name: 'Other', classes: [], weapons: [] }
    ],
    deaths: [
      { tick: 50, seconds: 1, weapon: 'tf_rocketlauncher', role: 'victim', killerClass: 'scout', victimClass: 'soldier', steamId: OTHER },
      { tick: 80, seconds: 2, weapon: 'knife', role: 'spy', killerClass: 'spy', victimClass: 'soldier' }
    ],
    chat: [{ text: 'gg' }, { text: 'secret-other' }]
  }, STEAM, 'demos_tf');
  assert.equal(summary.stats.classes.soldier.seconds, 400);
  assert.equal(summary.stats.weaponKills.tf_rocketlauncher.kills, 3);
  assert.equal(summary.stats.weaponKills.tf_rocketlauncher.hits, 6);
  assert.equal(summary.stats.weaponDeaths.tf_rocketlauncher, 1);
  assert.equal(summary.stats.deathTimeline.length, 1);
  assert.equal(summary.stats.deathTimeline[0].role, 'victim');
  assert.equal(JSON.stringify(summary.stats.deathTimeline).includes(OTHER), false);
  assert.equal(summary.stats.chat.includes('gg'), true);
  assert.throws(() => normalizeParserReport({ parser: 'peen-fortress-parse', players: [] }, STEAM), error => error.statusCode === 422);
});
