'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadPlayerLog, normalizeLog, normalizeLogList } = require('./logs-tf');
const { toSteamId3: steam3 } = require('./steam-id');

const STEAM = '76561198024494988';

function logBody() {
  const key = steam3(STEAM);
  return {
    success: true,
    info: { map: 'cp_process_final', date: 1700000000, total_length: 900 },
    length: 900,
    names: { [key]: 'Wearer' },
    players: {
      [key]: {
        kills: 8, deaths: 3, assists: 2, dmg: 2400, dt: 900, heal: 100, hr: 40, as: 2,
        ubers: 1, drops: 1, medkits: 4, backstabs: 0, headshots: 1, cpc: 2, ic: 1, lks: 4, sentries: 3,
        class_stats: [{
          type: 'heavyweapons', kills: 8, deaths: 3, assists: 2, dmg: 2400, total_time: 800,
          weapon: { minigun: { kills: 7, dmg: 2000, shots: 100, hits: 40 } }
        }]
      }
    },
    chat: [
      { steamid: key, msg: 'good round' },
      { steamid: '[U:1:1]', msg: 'secret-other' }
    ],
    rounds: [{}, {}],
    killstreaks: [{ steamid: key, streak: 4 }]
  };
}

test('logs.tf keeps the linked player and drops everyone else', () => {
  const stats = normalizeLog(logBody(), STEAM);
  assert.equal(stats.map, 'cp_process_final');
  assert.equal(stats.playedAt, 1700000000);
  assert.equal(stats.kills, 8);
  assert.equal(stats.caps, 3);
  assert.equal(stats.airshots, 2);
  assert.equal(stats.sentriesBuilt, 3);
  assert.equal(stats.buildingsDestroyed, 0);
  assert.equal(stats.classes.heavy.seconds, 800);
  assert.equal(stats.classes.heavy.played, true);
  assert.equal(stats.weaponKills.minigun.hits, 40);
  assert.deepEqual(stats.chat, ['good round']);
  assert.equal(JSON.stringify(stats).includes('secret-other'), false);
  assert.throws(() => normalizeLog(logBody(), '76561198000000000'), /not present/);
});

test('logs.tf list and loader use the player endpoints', async () => {
  const seen = [];
  const fetchImpl = async url => {
    seen.push(String(url));
    if (String(url).includes('/api/v1/log?')) return { ok: true, json: async () => ({ logs: [{ id: 15, date: 1700000000, map: 'koth_bagel' }] }) };
    return { ok: true, json: async () => logBody() };
  };
  const list = await normalizeLogList({ logs: [{ id: 15, date: 1700000000, map: 'koth_bagel' }, { id: 0 }] });
  assert.equal(list.length, 1);
  const loaded = await loadPlayerLog(15, STEAM, { fetchImpl });
  assert.equal(loaded.stats.kills, 8);
  assert.match(seen.at(-1), /\/api\/v1\/log\/15$/);
});
