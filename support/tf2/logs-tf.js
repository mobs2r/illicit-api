'use strict';

const { toSteamId3, toSteamId64 } = require('./steam-id');

const CLASS_ALIASES = {
  scout: 'scout',
  sniper: 'sniper',
  soldier: 'soldier',
  pyro: 'pyro',
  demoman: 'demoman',
  demo: 'demoman',
  heavy: 'heavy',
  heavyweapons: 'heavy',
  hwguy: 'heavy',
  medic: 'medic',
  engineer: 'engineer',
  engy: 'engineer',
  spy: 'spy'
};

function count(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(1_000_000, Math.floor(number));
}

function className(value) {
  return CLASS_ALIASES[String(value || '').trim().toLowerCase()] || null;
}

function emptyClass() {
  return { seconds: 0, spawns: 0, played: false, kills: 0, deaths: 0, assists: 0, damage: 0, heals: 0 };
}

function emptyStats(source) {
  return {
    source,
    map: '',
    playedAt: null,
    durationSeconds: 0,
    name: '',
    kills: 0,
    deaths: 0,
    assists: 0,
    damage: 0,
    damageTaken: 0,
    heals: 0,
    healsReceived: 0,
    airshots: 0,
    ubers: 0,
    uberDrops: 0,
    backstabs: 0,
    headshots: 0,
    caps: 0,
    medkits: 0,
    dominations: 0,
    revenges: 0,
    buildingsDestroyed: 0,
    buildingsLost: 0,
    sentriesBuilt: 0,
    killstreak: 0,
    rounds: 0,
    classes: {
      scout: emptyClass(), soldier: emptyClass(), pyro: emptyClass(), demoman: emptyClass(),
      heavy: emptyClass(), engineer: emptyClass(), medic: emptyClass(), sniper: emptyClass(), spy: emptyClass()
    },
    weaponDeaths: {},
    weaponKills: {},
    chat: [],
    deathTimeline: []
  };
}

function playerEntry(body, steamId) {
  const steam3 = toSteamId3(steamId);
  const players = body?.players && typeof body.players === 'object' ? body.players : {};
  const direct = players[steam3] || players[steamId] || null;
  if (direct) return { key: steam3 || steamId, player: direct };
  for (const [key, player] of Object.entries(players)) {
    if (toSteamId64(key) === steamId) return { key, player };
  }
  return null;
}

function addWeapon(target, name, weapon) {
  const key = String(name || '').trim().toLowerCase().slice(0, 80);
  if (!key || !weapon || typeof weapon !== 'object') return;
  const current = target[key] || { kills: 0, damage: 0, shots: 0, hits: 0 };
  current.kills += count(weapon.kills);
  current.damage += count(weapon.dmg ?? weapon.damage);
  current.shots += count(weapon.shots);
  current.hits += count(weapon.hits);
  target[key] = current;
}

function normalizeLog(body, requiredSteamId) {
  const steamId = toSteamId64(requiredSteamId);
  if (!steamId) throw new Error('A 17-digit SteamID64 is required.');
  if (!body || body.success === false || typeof body !== 'object') throw new Error('logs.tf returned an invalid log.');
  const found = playerEntry(body, steamId);
  if (!found) throw new Error('The linked Steam account is not present in this logs.tf log.');
  const player = found.player || {};
  const stats = emptyStats('logs_tf');
  const info = body.info && typeof body.info === 'object' ? body.info : {};
  stats.map = String(info.map || body.map || '').slice(0, 120);
  const date = Number(info.date || body.date);
  stats.playedAt = Number.isFinite(date) && date > 0 ? Math.floor(date) : null;
  stats.durationSeconds = count(body.length || info.total_length);
  stats.name = String(body.names?.[found.key] || body.names?.[steamId] || '').slice(0, 64);
  stats.kills = count(player.kills);
  stats.deaths = count(player.deaths);
  stats.assists = count(player.assists);
  stats.damage = count(player.dmg);
  stats.damageTaken = count(player.dt);
  stats.heals = count(player.heal);
  stats.healsReceived = count(player.hr);
  stats.airshots = count(player.as);
  stats.ubers = count(player.ubers);
  stats.uberDrops = count(player.drops);
  stats.backstabs = count(player.backstabs);
  stats.headshots = count(player.headshots);
  stats.caps = count(player.cpc) + count(player.ic);
  stats.medkits = count(player.medkits);
  stats.sentriesBuilt = count(player.sentries);
  stats.killstreak = count(player.lks);
  stats.rounds = Array.isArray(body.rounds) ? Math.min(body.rounds.length, 100) : 0;
  for (const row of Array.isArray(player.class_stats) ? player.class_stats : []) {
    const name = className(row?.type);
    if (!name) continue;
    const bucket = stats.classes[name];
    bucket.seconds += count(row.total_time);
    bucket.kills += count(row.kills);
    bucket.deaths += count(row.deaths);
    bucket.assists += count(row.assists);
    bucket.damage += count(row.dmg);
    bucket.played = bucket.seconds > 0 || bucket.kills > 0 || bucket.deaths > 0;
    const weapons = row.weapon && typeof row.weapon === 'object' ? row.weapon : {};
    for (const [weaponName, weapon] of Object.entries(weapons)) addWeapon(stats.weaponKills, weaponName, weapon);
  }
  const deathsByClass = body.classdeaths?.[found.key];
  if (deathsByClass && typeof deathsByClass === 'object') {
    for (const [raw, value] of Object.entries(deathsByClass)) {
      const name = className(raw);
      if (name) stats.classes[name].deaths = Math.max(stats.classes[name].deaths, count(value));
    }
  }
  for (const message of Array.isArray(body.chat) ? body.chat : []) {
    const speaker = toSteamId64(message?.steamid);
    if (speaker !== steamId) continue;
    const text = String(message?.msg || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
    if (text && stats.chat.length < 20) stats.chat.push(text);
  }
  for (const streak of Array.isArray(body.killstreaks) ? body.killstreaks : []) {
    if (toSteamId64(streak?.steamid) === steamId) stats.killstreak = Math.max(stats.killstreak, count(streak?.streak));
  }
  return stats;
}

function normalizeLogList(body) {
  if (!body || body.success === false || !Array.isArray(body.logs)) throw new Error('logs.tf returned an invalid log list.');
  return body.logs.slice(0, 100).map(row => {
    const id = Math.floor(Number(row?.id));
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const date = Number(row?.date);
    return {
      id,
      map: String(row?.map || '').slice(0, 120),
      title: String(row?.title || '').slice(0, 180),
      playedAt: Number.isFinite(date) && date > 0 ? Math.floor(date) : null,
      players: count(row?.players)
    };
  }).filter(Boolean);
}

async function logsTfJson(pathname, fetchImpl = fetch) {
  const url = new URL(pathname, 'https://logs.tf');
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Illicit-TF2-Log-Discovery/1.0 (+https://illicit.page)' },
    signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined
  });
  if (!response.ok) {
    throw Object.assign(new Error(`logs.tf returned HTTP ${response.status}.`), { statusCode: response.status === 429 ? 429 : 502 });
  }
  return response.json();
}

async function listPlayerLogs(steamId, options = {}) {
  const id = toSteamId64(steamId);
  if (!id) throw new Error('A 17-digit SteamID64 is required.');
  const limit = Math.max(1, Math.min(50, Math.floor(Number(options.limit) || 20)));
  const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
  const body = await logsTfJson(`/api/v1/log?player=${id}&limit=${limit}&offset=${offset}`, options.fetchImpl);
  return normalizeLogList(body);
}

async function loadPlayerLog(logId, steamId, options = {}) {
  const id = Math.floor(Number(logId));
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('A valid logs.tf id is required.');
  const body = await logsTfJson(`/api/v1/log/${id}`, options.fetchImpl);
  const stats = normalizeLog(body, steamId);
  return { id, stats };
}

module.exports = {
  CLASS_ALIASES,
  emptyStats,
  listPlayerLogs,
  loadPlayerLog,
  normalizeLog,
  normalizeLogList
};
