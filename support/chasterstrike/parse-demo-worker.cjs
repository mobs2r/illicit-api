'use strict';

// Native bindings are loaded only by main(), never by synthetic-row tests.

const { classifyGameMode } = require('./rules');

function asRows(value) {
  return Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];
}

function stringValue(row, ...keys) {
  for (const key of keys) {
    const value = row?.[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return String(value);
  }
  return '';
}

function numberValue(row, ...keys) {
  for (const key of keys) {
    const value = Number(row?.[key]);
    if (Number.isFinite(value)) return value;
  }
  return 0;
}

function boolValue(row, ...keys) {
  return keys.some(key => row?.[key] === true || row?.[key] === 1 || row?.[key] === '1' || row?.[key] === 'true');
}

function eventName(row) {
  return stringValue(row, 'event_name', 'event', 'name').toLowerCase();
}

function findPlayer(players, query) {
  const clean = query.trim();
  const byId = players.find(player => stringValue(player, 'steamid', 'steam_id') === clean);
  if (byId) return byId;
  const exact = players.filter(player => stringValue(player, 'name').localeCompare(clean, undefined, { sensitivity: 'accent' }) === 0);
  if (exact.length > 1) throw new Error('More than one demo player has that name. Use the 17-digit Steam ID instead.');
  if (exact[0]) return exact[0];
  const partial = players.filter(player => stringValue(player, 'name').toLowerCase().includes(clean.toLowerCase()));
  if (partial.length === 1) return partial[0];
  throw new Error('That player was not found in the demo. Check the Steam ID or use the exact in-game name.');
}

function buildRoundTape(events, ticks, steamId, rosterIds = []) {
  const ordered = asRows(events).slice().sort((a, b) => numberValue(a, 'tick') - numberValue(b, 'tick'));
  const snapshots = new Map();
  for (const row of asRows(ticks)) {
    const tick = numberValue(row, 'tick');
    if (!snapshots.has(tick)) snapshots.set(tick, []);
    snapshots.get(tick).push(row);
  }
  const blank = n => ({ n, won: null, kills: 0, deaths: 0, assists: 0, headshots: 0, firstDeath: false, multiKill: 0, clutchAlive: 0, clutchWon: false, planted: false, defused: false, matchPoint: false });
  const rounds = [];
  let round = blank(1), alive = new Map(), team = 0, deathCount = 0, started = false;
  const userId = row => stringValue(row, 'user_steamid', 'userid_steamid', 'user_xuid', 'userid_xuid');
  for (const event of ordered) {
    const name = eventName(event), tick = numberValue(event, 'tick');
    if (name === 'round_start') {
      round = blank(rounds.length + 1);
      started = true;
      deathCount = 0;
      alive = new Map((snapshots.get(tick) || []).filter(row => boolValue(row, 'is_alive')).map(row => [stringValue(row, 'steamid', 'steam_id'), numberValue(row, 'team_num')]));
      team = alive.get(steamId) || 0;
      if (rosterIds.some(id => !alive.has(id))) team = 0;
    } else if (name === 'player_death') {
      const victim = userId(event), attacker = stringValue(event, 'attacker_steamid', 'attacker_xuid');
      if (victim && attacker === steamId && victim !== steamId) {
        round.kills += 1;
        if (boolValue(event, 'headshot')) round.headshots += 1;
      }
      if (victim === steamId) { round.deaths += 1; round.firstDeath = started && deathCount === 0; }
      if (stringValue(event, 'assister_steamid', 'assister_xuid') === steamId) round.assists += 1;
      deathCount += 1;
      alive.delete(victim);
      // Require a complete round-start roster; missing snapshots never invent a clutch.
      if ((team === 2 || team === 3) && alive.has(steamId)) {
        const friends = [...alive.values()].filter(value => value === team).length;
        const enemies = [...alive.values()].filter(value => value === (team === 2 ? 3 : 2)).length;
        if (friends === 1 && enemies > 0) round.clutchAlive = Math.max(round.clutchAlive, enemies);
      }
    } else if (name === 'bomb_planted' && userId(event) === steamId) round.planted = true;
    else if (name === 'bomb_defused' && userId(event) === steamId) round.defused = true;
    else if (name === 'round_end') {
      const player = (snapshots.get(tick) || []).find(row => stringValue(row, 'steamid', 'steam_id') === steamId);
      const endTeam = numberValue(player, 'team_num') || team;
      const winner = numberValue(event, 'winner');
      if ([2, 3].includes(endTeam) && [2, 3].includes(winner)) round.won = endTeam === winner;
      round.multiKill = round.kills >= 2 ? round.kills : 0;
      round.clutchWon = round.clutchAlive > 0 && round.won === true;
      rounds.push(round);
      round = blank(rounds.length + 1);
      alive = new Map(); team = 0; deathCount = 0; started = false;
    } else if (name === 'cs_win_panel_match' && rounds.length) {
      // Only a recorded match-end event proves that the previous round was decisive.
      rounds[rounds.length - 1].matchPoint = true;
    }
  }
  return rounds;
}

// The demo header has no game mode. CS2 replicates game_type/game_mode as
// server convars, and the gamerules entity says whether Valve hosted it.
function modeSignals(events, players, valveRows = []) {
  const convars = new Map();
  for (const event of asRows(events)) {
    if (eventName(event) !== 'server_cvar') continue;
    const name = stringValue(event, 'name').toLowerCase();
    if (name) convars.set(name, stringValue(event, 'value'));
  }
  const teams = new Map();
  for (const player of asRows(players)) {
    const team = numberValue(player, 'team_number', 'team_num');
    if (team === 2 || team === 3) teams.set(team, (teams.get(team) || 0) + 1);
  }
  const valve = asRows(valveRows).find(row => row.is_valve_dedicated_server !== undefined && row.is_valve_dedicated_server !== null);
  return {
    gameType: convars.get('game_type') ?? '',
    gameModeId: convars.get('game_mode') ?? '',
    skirmishId: convars.get('sv_skirmish_id') ?? '0',
    teamSize: teams.size === 2 && teams.get(2) === teams.get(3) ? teams.get(2) : 0,
    valveServer: valve ? boolValue(valve, 'is_valve_dedicated_server') : undefined
  };
}

function main() {
  const { parseEvents, parseHeader, parsePlayerInfo, parseTicks } = require('@laihoe/demoparser2');
  const demoPath = process.argv[2];
  const playerQuery = Buffer.from(process.argv[3] || '', 'base64url').toString('utf8');
  if (!demoPath || !playerQuery) throw new Error('The parser did not receive a demo and player.');
  const header = parseHeader(demoPath) || {};
  const players = asRows(parsePlayerInfo(demoPath));
  const events = asRows(parseEvents(demoPath, ['player_death', 'round_mvp', 'round_start', 'round_end', 'bomb_planted', 'bomb_defused', 'cs_win_panel_match', 'server_cvar']));
  const player = findPlayer(players, playerQuery);
  const steamId = stringValue(player, 'steamid', 'steam_id');
  const playerName = stringValue(player, 'name') || 'Unknown player';
  if (!steamId) throw new Error('The selected player has no Steam ID in this demo.');

  const deaths = events.filter(event => eventName(event) === 'player_death');
  const kills = deaths.filter(event => {
    const attacker = stringValue(event, 'attacker_steamid', 'attacker_xuid');
    const victim = stringValue(event, 'user_steamid', 'userid_steamid', 'user_xuid');
    return Boolean(victim) && attacker === steamId && victim !== steamId;
  });
  const playerDeaths = deaths.filter(event => stringValue(event, 'user_steamid', 'userid_steamid', 'user_xuid') === steamId).length;
  const assists = deaths.filter(event => stringValue(event, 'assister_steamid', 'assister_xuid') === steamId).length;
  const headshots = kills.filter(event => boolValue(event, 'headshot')).length;
  const mvps = events.filter(event => eventName(event) === 'round_mvp' && stringValue(event, 'userid_steamid', 'user_steamid', 'userid_xuid') === steamId).length;
  const roundTicks = [...new Set(events.filter(event => ['round_start', 'round_end'].includes(eventName(event))).map(event => numberValue(event, 'tick')).filter(tick => tick > 0))];
  let ticks = [];
  if (roundTicks.length) {
    try { ticks = asRows(parseTicks(demoPath, ['team_num', 'is_alive'], roundTicks, undefined, false, false)); }
    catch (_) { ticks = asRows(parseTicks(demoPath, ['team_num'], roundTicks, [steamId], false, false)); }
  }
  let valveRows = [];
  try { valveRows = asRows(parseTicks(demoPath, ['is_valve_dedicated_server'], roundTicks.slice(0, 1).length ? roundTicks.slice(0, 1) : undefined, [steamId], false, false)).slice(0, 1); }
  catch (_) { valveRows = []; }
  const signals = modeSignals(events, players, valveRows);
  const mode = classifyGameMode(signals);
  const rosterIds = players.map(row => stringValue(row, 'steamid', 'steam_id')).filter(id => id && id !== '0');
  const tape = buildRoundTape(events, ticks, steamId, rosterIds);
  const rounds = { won: tape.filter(round => round.won === true).length, lost: tape.filter(round => round.won === false).length };
  const kdRatio = playerDeaths === 0 ? kills.length : kills.length / playerDeaths;
  const result = rounds.won > rounds.lost ? 'win' : rounds.lost > rounds.won ? 'loss' : rounds.won ? 'tie' : 'unknown';
  process.stdout.write(JSON.stringify({
    mapName: stringValue(header, 'map_name', 'mapName') || 'Unknown map',
    gameMode: mode.gameMode, modeVerified: mode.modeVerified, valveServer: signals.valveServer ?? null,
    modeSignals: { gameType: signals.gameType, gameModeId: signals.gameModeId, skirmishId: signals.skirmishId, teamSize: signals.teamSize },
    rounds: tape, clutchesWon: tape.filter(round => round.clutchWon).length,
    clutchesLost: tape.filter(round => round.clutchAlive > 0 && round.won === false).length,
    playerName, playerSteamId: steamId,
    kills: kills.length, deaths: playerDeaths, assists, headshots,
    headshotPercent: kills.length ? Math.round((headshots / kills.length) * 1000) / 10 : 0,
    kdRatio: Math.round(kdRatio * 100) / 100, roundsWon: rounds.won, roundsLost: rounds.lost, mvps, result
  }));
}

module.exports = { buildRoundTape, modeSignals };
if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`CHASTERSTRIKE_ERROR: ${error instanceof Error ? error.message : 'Demo parsing failed.'}\n`);
    process.exit(2);
  }
}
