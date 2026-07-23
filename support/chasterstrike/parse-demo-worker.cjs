'use strict';

const { parseEvents, parseHeader, parsePlayerInfo, parseTicks } = require('@laihoe/demoparser2');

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

function roundRecord(events, demoPath, steamId) {
  const rounds = events.filter(event => eventName(event) === 'round_end');
  const roundTicks = rounds.map(event => numberValue(event, 'tick')).filter(tick => tick > 0);
  if (!roundTicks.length) return { won: 0, lost: 0 };
  const ticks = asRows(parseTicks(demoPath, ['team_num'], roundTicks, [steamId], false, true));
  const teamByTick = new Map(ticks.map(row => [numberValue(row, 'tick'), numberValue(row, 'team_num', 'team_number')]));
  let won = 0;
  let lost = 0;
  for (const round of rounds) {
    const winner = numberValue(round, 'winner');
    const team = teamByTick.get(numberValue(round, 'tick'));
    if (!team || (winner !== 2 && winner !== 3)) continue;
    if (team === winner) won += 1;
    else lost += 1;
  }
  return { won, lost };
}

function main() {
  const demoPath = process.argv[2];
  const playerQuery = Buffer.from(process.argv[3] || '', 'base64url').toString('utf8');
  if (!demoPath || !playerQuery) throw new Error('The parser did not receive a demo and player.');
  const header = parseHeader(demoPath) || {};
  const players = asRows(parsePlayerInfo(demoPath));
  const events = asRows(parseEvents(demoPath, ['player_death', 'round_mvp', 'round_end']));
  const player = findPlayer(players, playerQuery);
  const steamId = stringValue(player, 'steamid', 'steam_id');
  const playerName = stringValue(player, 'name') || 'Unknown player';
  if (!steamId) throw new Error('The selected player has no Steam ID in this demo.');

  const deaths = events.filter(event => eventName(event) === 'player_death');
  const kills = deaths.filter(event => {
    const attacker = stringValue(event, 'attacker_steamid', 'attacker_xuid');
    const victim = stringValue(event, 'user_steamid', 'userid_steamid', 'user_xuid');
    return attacker === steamId && victim !== steamId;
  });
  const playerDeaths = deaths.filter(event => stringValue(event, 'user_steamid', 'userid_steamid', 'user_xuid') === steamId).length;
  const assists = deaths.filter(event => stringValue(event, 'assister_steamid', 'assister_xuid') === steamId).length;
  const headshots = kills.filter(event => boolValue(event, 'headshot')).length;
  const mvps = events.filter(event => eventName(event) === 'round_mvp' && stringValue(event, 'userid_steamid', 'user_steamid', 'userid_xuid') === steamId).length;
  const rounds = roundRecord(events, demoPath, steamId);
  const kdRatio = playerDeaths === 0 ? kills.length : kills.length / playerDeaths;
  const result = rounds.won > rounds.lost ? 'win' : rounds.lost > rounds.won ? 'loss' : rounds.won ? 'tie' : 'unknown';
  process.stdout.write(JSON.stringify({
    mapName: stringValue(header, 'map_name') || 'Unknown map', playerName, playerSteamId: steamId,
    kills: kills.length, deaths: playerDeaths, assists, headshots,
    headshotPercent: kills.length ? Math.round((headshots / kills.length) * 1000) / 10 : 0,
    kdRatio: Math.round(kdRatio * 100) / 100, roundsWon: rounds.won, roundsLost: rounds.lost, mvps, result
  }));
}

try {
  main();
} catch (error) {
  process.stderr.write(`CHASTERSTRIKE_ERROR: ${error instanceof Error ? error.message : 'Demo parsing failed.'}\n`);
  process.exit(2);
}
