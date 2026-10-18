'use strict';

const { emptyStats } = require('./logs-tf');
const { toSteamId64 } = require('./steam-id');

const CLASS_BY_INDEX = {
  1: 'scout',
  2: 'sniper',
  3: 'soldier',
  4: 'demoman',
  5: 'medic',
  6: 'heavy',
  7: 'pyro',
  8: 'spy',
  9: 'engineer'
};

const CLASS_NAMES = new Set(Object.values(CLASS_BY_INDEX));

function count(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(1_000_000, Math.floor(number));
}

function tickValue(value) {
  if (typeof value === 'number') return count(value);
  if (value && typeof value === 'object') return count(value.value ?? value.tick ?? value[0]);
  return count(value);
}

function classKey(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (CLASS_NAMES.has(text)) return text;
  if (text === 'demo') return 'demoman';
  if (text === 'heavyweapons' || text === 'hwguy') return 'heavy';
  return CLASS_BY_INDEX[Number(text)] || null;
}

function stripAnsi(value) {
  return String(value || '').replace(/\u001b\[[0-9;]*m/g, '');
}

function parseDetailedTable(text) {
  const rows = [];
  for (const line of stripAnsi(text).split(/\r?\n/)) {
    if (!line.includes('|') || /player\s+\|/i.test(line) || /^-+/.test(line.trim())) continue;
    const parts = line.split('|').map(part => part.trim());
    if (parts.length < 18) continue;
    const numbers = parts.slice(-17).map(count);
    if (numbers.some(number => !Number.isFinite(number))) continue;
    const name = parts.slice(0, parts.length - 17).join('|').trim();
    if (!name) continue;
    rows.push({
      name,
      points: numbers[0],
      kills: numbers[1],
      deaths: numbers[2],
      assists: numbers[3],
      buildingsDestroyed: numbers[4],
      captures: numbers[5],
      defenses: numbers[6],
      dominations: numbers[7],
      revenges: numbers[8],
      ubers: numbers[9],
      headshots: numbers[10],
      teleports: numbers[11],
      healing: numbers[12],
      backstabs: numbers[13],
      bonus: numbers[14],
      support: numbers[15],
      damage: numbers[16]
    });
  }
  return rows;
}

function usersFromState(state) {
  const source = state?.users && typeof state.users === 'object' ? state.users : {};
  const users = new Map();
  for (const [key, user] of Object.entries(source)) {
    if (!user || typeof user !== 'object') continue;
    const id = String(user.userId ?? user.user_id ?? key);
    const steamId = toSteamId64(user.steamId ?? user.steam_id);
    users.set(id, {
      id,
      steamId,
      name: String(user.name || '').slice(0, 64),
      team: String(user.team || '').toLowerCase(),
      classes: user.classes && typeof user.classes === 'object' ? user.classes : {}
    });
  }
  return users;
}

function applyClasses(stats, classes) {
  for (const [key, value] of Object.entries(classes || {})) {
    const name = classKey(key);
    if (!name) continue;
    const spawns = count(value);
    stats.classes[name].spawns += spawns;
    if (spawns > 0) stats.classes[name].played = true;
  }
}

function weaponKey(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9_:-]/g, '').slice(0, 80);
}

function normalizeParsedDemo({ jsonText, tableText = '', steamId, source = 'demos_tf' }) {
  const linked = toSteamId64(steamId);
  if (!linked) throw new Error('A 17-digit SteamID64 is required.');
  let parsed;
  try { parsed = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText; }
  catch (_) { throw Object.assign(new Error('The TF2 parser did not return JSON.'), { statusCode: 422 }); }
  if (!parsed || typeof parsed !== 'object') throw Object.assign(new Error('The TF2 parser returned an empty summary.'), { statusCode: 422 });
  const state = parsed.state && typeof parsed.state === 'object' ? { ...parsed, ...parsed.state } : parsed;
  const header = parsed.header && typeof parsed.header === 'object' ? parsed.header : {};
  const users = usersFromState(state);
  const wearer = [...users.values()].find(user => user.steamId === linked);
  if (!wearer) throw Object.assign(new Error('The linked Steam account is not present in this TF2 demo.'), { statusCode: 422 });
  const stats = emptyStats(source);
  stats.map = String(header.map || parsed.map || '').slice(0, 120);
  stats.durationSeconds = count(header.duration || parsed.duration);
  stats.name = wearer.name;
  applyClasses(stats, wearer.classes);
  const names = new Map();
  for (const user of users.values()) {
    if (!user.name) continue;
    const current = names.get(user.name) || [];
    current.push(user);
    names.set(user.name, current);
  }
  const table = parseDetailedTable(tableText);
  const scoreboard = table.find(row => row.name === wearer.name && names.get(wearer.name)?.length === 1) || null;
  const idOf = userId => users.get(String(userId))?.steamId || null;
  for (const death of Array.isArray(state.deaths) ? state.deaths : []) {
    const victim = idOf(death?.victim);
    const killer = idOf(death?.killer);
    const assister = death?.assister == null ? null : idOf(death.assister);
    const weapon = weaponKey(death?.weapon);
    if (victim === linked) {
      stats.deaths += 1;
      if (weapon) stats.weaponDeaths[weapon] = (stats.weaponDeaths[weapon] || 0) + 1;
    }
    if (killer === linked && killer !== victim) stats.kills += 1;
    if (assister === linked && assister !== killer) stats.assists += 1;
  }
  if (scoreboard) {
    stats.kills = scoreboard.kills;
    stats.deaths = scoreboard.deaths;
    stats.assists = scoreboard.assists;
    stats.damage = scoreboard.damage;
    stats.heals = scoreboard.healing;
    stats.ubers = scoreboard.ubers;
    stats.headshots = scoreboard.headshots;
    stats.backstabs = scoreboard.backstabs;
    stats.dominations = scoreboard.dominations;
    stats.revenges = scoreboard.revenges;
    stats.buildingsDestroyed = scoreboard.buildingsDestroyed;
    stats.caps = scoreboard.captures;
  }
  for (const message of Array.isArray(state.chat) ? state.chat : []) {
    const speaker = String(message?.from || '');
    if (speaker !== wearer.name) continue;
    const text = String(message?.text || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
    if (text && stats.chat.length < 20) stats.chat.push(text);
  }
  stats.rounds = Array.isArray(state.rounds) ? Math.min(state.rounds.length, 100) : 0;
  return {
    stats,
    steamId: linked,
    map: stats.map,
    durationSeconds: stats.durationSeconds,
    server: String(header.server || '').slice(0, 180),
    scoreboardMerged: Boolean(scoreboard)
  };
}

function normalizeParserReport(report, steamId, source = 'demos_tf') {
  const linked = toSteamId64(steamId);
  if (!linked) throw Object.assign(new Error('A 17-digit SteamID64 is required.'), { statusCode: 422 });
  if (!report || report.parser !== 'peen-fortress-parse' || !Array.isArray(report.players)) {
    throw Object.assign(new Error('The TF2 parser returned an unrecognized summary.'), { statusCode: 422 });
  }
  const wearer = report.players.find(player => toSteamId64(player?.steamId) === linked);
  if (!wearer) throw Object.assign(new Error('The linked Steam account is not present in this TF2 demo.'), { statusCode: 422 });
  const stats = emptyStats(source);
  const header = report.header && typeof report.header === 'object' ? report.header : {};
  stats.map = String(header.map || '').slice(0, 120);
  stats.durationSeconds = count(header.duration);
  stats.name = String(wearer.name || '').slice(0, 64);
  stats.kills = count(wearer.kills);
  stats.deaths = count(wearer.deaths);
  stats.assists = count(wearer.assists);
  stats.damage = count(wearer.damage);
  stats.heals = count(wearer.healing);
  stats.ubers = count(wearer.ubercharges);
  stats.headshots = count(wearer.headshots);
  stats.backstabs = count(wearer.backstabs);
  stats.dominations = count(wearer.dominations);
  stats.revenges = count(wearer.revenges);
  stats.buildingsDestroyed = count(wearer.buildingsDestroyed);
  stats.caps = count(wearer.captures);
  for (const row of Array.isArray(wearer.classes) ? wearer.classes : []) {
    const name = classKey(row?.class);
    if (!name) continue;
    const bucket = stats.classes[name];
    bucket.spawns += count(row.spawns);
    bucket.seconds += count(row.seconds);
    bucket.kills += count(row.kills);
    bucket.deaths += count(row.deaths);
    bucket.assists += count(row.assists);
    bucket.damage += count(row.damage);
    bucket.played = bucket.seconds > 0 || bucket.spawns > 0 || bucket.kills > 0 || bucket.deaths > 0;
  }
  const weapons = Array.isArray(wearer.weapons) ? wearer.weapons : [];
  for (const row of weapons) {
    const key = weaponKey(row?.weapon);
    if (!key) continue;
    if (count(row.kills) || count(row.damage) || count(row.shots) || count(row.hits)) {
      const current = stats.weaponKills[key] || { kills: 0, damage: 0, shots: 0, hits: 0 };
      current.kills += count(row.kills);
      current.damage += count(row.damage);
      current.shots += count(row.shots);
      current.hits += count(row.hits);
      stats.weaponKills[key] = current;
    }
    if (count(row.deaths)) stats.weaponDeaths[key] = (stats.weaponDeaths[key] || 0) + count(row.deaths);
  }
  for (const death of Array.isArray(report.deaths) ? report.deaths : []) {
    const role = ['victim', 'killer', 'assist'].includes(death?.role) ? death.role : null;
    if (!role) continue;
    const key = weaponKey(death.weapon);
    if (!weapons.length && role === 'victim' && key) stats.weaponDeaths[key] = (stats.weaponDeaths[key] || 0) + 1;
    if (stats.deathTimeline.length < 80) {
      stats.deathTimeline.push({
        tick: count(death.tick),
        seconds: count(death.seconds),
        weapon: key,
        role,
        killerClass: classKey(death.killerClass),
        victimClass: classKey(death.victimClass)
      });
    }
  }
  for (const message of Array.isArray(report.chat) ? report.chat : []) {
    const text = String(message?.text || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
    if (text && stats.chat.length < 20) stats.chat.push(text);
  }
  return {
    stats,
    steamId: linked,
    map: stats.map,
    durationSeconds: stats.durationSeconds,
    server: String(header.server || '').slice(0, 180),
    scoreboardMerged: wearer.scoreboard === true
  };
}

module.exports = {
  CLASS_BY_INDEX,
  normalizeParsedDemo,
  normalizeParserReport,
  parseDetailedTable
};
