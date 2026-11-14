'use strict';
const { rankEvidence } = require('./ranks');
const { demoMode } = require('./modes');
const { recordedEvent } = require('./event-tape');

// Native bindings are loaded only by main(), never by synthetic-row tests.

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

function buildRoundTape(events, ticks, steamId, rosterIds = [], playerName = '') {
  const ordered = asRows(events).slice().sort((a, b) => numberValue(a, 'tick') - numberValue(b, 'tick'));
  const snapshots = new Map();
  for (const row of asRows(ticks)) {
    const tick = numberValue(row, 'tick');
    if (!snapshots.has(tick)) snapshots.set(tick, []);
    snapshots.get(tick).push(row);
  }
  const blank = n => ({ n, won: null, kills: 0, deaths: 0, assists: 0, headshots: 0, firstDeath: false, multiKill: 0, clutchAlive: 0, clutchWon: false, planted: false, defused: false, matchPoint: false, events:[], eventCounts:{plants:0,defuses:0,rescues:0,enemyFlashes:0,teamFlashes:0} });
  const rounds = [];
  let round = blank(1), alive = new Map(), team = 0, deathCount = 0, started = false;
  const userId = row => stringValue(row, 'user_steamid', 'userid_steamid', 'user_xuid', 'userid_xuid');
  for (const event of ordered) {
    if(event.is_warmup_period===true)continue;
    const name = eventName(event), tick = numberValue(event, 'tick');
    const entry=recordedEvent(event,steamId,playerName);
    const targetRound=started?round:rounds[rounds.length-1];
    if(entry&&targetRound){
      if(targetRound.events.length<512)targetRound.events.push(entry);else targetRound.eventsTruncated=true;
      if(entry.ownActor){
        const key=({bomb_planted:'plants',bomb_defused:'defuses',hostage_rescued:'rescues'})[name];
        if(key)targetRound.eventCounts[key]++;
        if(name==='player_blind'&&entry.effective&&entry.relation!=='unknown')targetRound.eventCounts[entry.relation==='enemy'?'enemyFlashes':'teamFlashes']++;
      }
    }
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
      const winner = ({T:2,CT:3})[event.winner] || numberValue(event, 'winner');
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

function matchEvidence(events, ticks, steamId) {
  const end = asRows(events).find(e => eventName(e) === 'cs_win_panel_match');
  const kicks = new Set([39, 41, 150, 151, 155, 156, 157, 158, 159]);
  const kick = asRows(events).find(e => eventName(e) === 'player_disconnect'
    && stringValue(e, 'user_steamid', 'userid_steamid', 'xuid') === steamId
    && e.is_warmup_period === false && kicks.has(Number(e.reason))
    && (!end || numberValue(e, 'tick') < numberValue(end, 'tick')));
  const starts = new Set(asRows(events).filter(e => eventName(e) === 'round_start' && e.is_warmup_period === false).map(e => numberValue(e, 'tick')));
  const mine = new Map(asRows(ticks).filter(t => starts.has(numberValue(t, 'tick')) && stringValue(t, 'steamid', 'steam_id') === steamId && [2, 3].includes(numberValue(t, 'team_num'))).map(t => [numberValue(t, 'tick'), numberValue(t, 'team_num')]));
  const together = new Map();
  for (const row of asRows(ticks)) {
    const id = stringValue(row, 'steamid', 'steam_id'), tick = numberValue(row, 'tick');
    if (id !== steamId && /^7656119\d{10}$/.test(id) && mine.has(tick) && mine.get(tick) === numberValue(row, 'team_num')) {
      if (!together.has(id)) together.set(id, new Set());
      together.get(id).add(tick);
    }
  }
  return { kick: { verified: Boolean(kick), reason: kick ? Number(kick.reason) : null },
    teammates: [...together].filter(([, rounds]) => rounds.size >= Math.max(3, Math.ceil(mine.size / 2))).map(([id]) => id) };
}

function readSnapshots(parseTicks, demoPath, roundTicks, steamId) {
  const failures = [], merged = new Map();
  for (const props of [['team_num','is_alive'],['rank','comp_rank_type'],['match_making_mode','is_matchmaking','is_valve_dedicated_server']]) {
    try {
      const rows = asRows(parseTicks(demoPath, props, roundTicks, props.includes('team_num') ? undefined : [steamId], false, false));
      for (const row of rows) {
        const key = `${row.tick}:${row.steamid ?? row.steam_id}`;
        merged.set(key, { ...merged.get(key), ...row });
      }
    } catch { failures.push(props.join(',')); }
  }
  return { ticks: [...merged.values()], failures };
}

function matchRoster(players,events,ticks=[]){
  const roster=new Map();
  const teams=new Map();
  for(const tick of asRows(ticks)){const id=stringValue(tick,'steamid','steam_id');const team=numberValue(tick,'team_num');if(id&&[2,3].includes(team)&&!teams.has(id))teams.set(id,team);}
  for(const player of players){const id=stringValue(player,'steamid','steam_id');if(/^7656119\d{10}$/.test(id)&&!roster.has(id))roster.set(id,{steamId:id,name:stringValue(player,'name').replace(/[\u0000-\u001f\u007f]/g,'').slice(0,80)||'Player',team:teams.get(id)||0,kills:0,deaths:0,assists:0});}
  for(const event of events){
    if(eventName(event)!=='player_death'||event.is_warmup_period===true)continue;
    const victim=stringValue(event,'user_steamid','userid_steamid','user_xuid'),attacker=stringValue(event,'attacker_steamid','attacker_xuid'),assister=stringValue(event,'assister_steamid','assister_xuid');
    if(roster.has(victim))roster.get(victim).deaths++;
    if(victim&&victim!==attacker&&roster.has(attacker))roster.get(attacker).kills++;
    if(roster.has(assister))roster.get(assister).assists++;
  }
  return [...roster.values()].slice(0,64);
}
function main() {
  const { parseEvents, parseHeader, parsePlayerInfo, parseTicks } = require('./demoparser.cjs').loadDemoparser();
  const demoPath = process.argv[2];
  const playerQuery = Buffer.from(process.argv[3] || '', 'base64url').toString('utf8');
  if (!demoPath || !playerQuery) throw new Error('The parser did not receive a demo and player.');
  const header = parseHeader(demoPath) || {};
  const players = asRows(parsePlayerInfo(demoPath));
  const eventNames=['player_death','player_hurt','player_blind','player_disconnect','round_mvp','round_start','round_end','bomb_planted','bomb_defused','bomb_beginplant','bomb_begindefuse','hostage_rescued','hostage_follows','cs_win_panel_match','server_cvar'];
  let events;
  try{events=asRows(parseEvents(demoPath,eventNames,['team_num'],['is_warmup_period'])).filter(event=>event.is_warmup_period!==true);}
  catch(error){
    if(String(error?.message).includes('MalformedMessage')&&header.map_name==='rush_001')throw new Error('This RUSH demo could not be read on this server (MalformedMessage). No verified result or lock change can be produced.');
    throw error;
  }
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
  const { ticks, failures } = roundTicks.length ? readSnapshots(parseTicks,demoPath,roundTicks,steamId) : {ticks:[],failures:[]};
  const mapName = stringValue(header, 'map_name', 'mapName') || 'Unknown map';
  const liveTicks = new Set(events.filter(event => ['round_start', 'round_end'].includes(eventName(event)) && event.is_warmup_period === false).map(event => numberValue(event, 'tick')));
  const rank = rankEvidence(ticks, steamId, mapName, liveTicks);
  const rosterIds = players.map(row => stringValue(row, 'steamid', 'steam_id')).filter(id => id && id !== '0');
  const tape = buildRoundTape(events, ticks, steamId, rosterIds, playerName);
  const rounds = { won: tape.filter(round => round.won === true).length, lost: tape.filter(round => round.won === false).length };
  const kdRatio = playerDeaths === 0 ? kills.length : kills.length / playerDeaths;
  const result = rounds.won > rounds.lost ? 'win' : rounds.lost > rounds.won ? 'loss' : rounds.won ? 'tie' : 'unknown';
  const roster=matchRoster(players,events,ticks);
  const playerRoster=roster.find(row=>row.steamId===steamId),team=playerRoster?.team||0;
  const teammates=team?[...roster].filter(row=>row.team===team):[];
  const topFragger=teammates.length>0&&playerRoster?playerRoster.kills===Math.max(...teammates.map(row=>row.kills)):false;
  const bottomFragger=teammates.length>1&&playerRoster?playerRoster.kills===Math.min(...teammates.map(row=>row.kills)):false;
  const teamKills=deaths.filter(event=>{
    const attacker=stringValue(event,'attacker_steamid','attacker_xuid'),victim=stringValue(event,'user_steamid','userid_steamid','user_xuid');
    return attacker===steamId&&victim!==steamId&&team&&roster.find(row=>row.steamId===victim)?.team===team;
  }).length;
  const humiliationWeapons=new Set(['knife','knife_t','knife_ct','taser','zeus50','hegrenade','flashbang','molotov','incgrenade','inferno']);
  const humiliationDeaths=deaths.filter(event=>{
    const victim=stringValue(event,'user_steamid','userid_steamid','user_xuid'),weapon=stringValue(event,'weapon').toLowerCase();
    return victim===steamId&&humiliationWeapons.has(weapon.replace(/^weapon_/,'').replace(/[^a-z0-9_]/g,''));
  }).length;
  process.stdout.write(JSON.stringify({
    ...matchEvidence(events, ticks, steamId),
    mapName, rank,
    parserEvidence: { version: 2, roundTicks: roundTicks.length, liveTicks: liveTicks.size, snapshots: ticks.length, failures,
      rankTypes: [...new Set(ticks.filter(row=>String(row.steamid ?? row.steam_id)===steamId).map(row=>row.comp_rank_type).filter(Number.isInteger))],
      ranks: [...new Set(ticks.filter(row=>String(row.steamid ?? row.steam_id)===steamId).map(row=>row.rank).filter(Number.isInteger))].slice(0,5),
      teams: [...new Set(ticks.map(row=>row.team_num))],
      winners: [...new Set(events.filter(row=>eventName(row)==='round_end').map(row=>row.winner))],
      endFields: Object.keys(events.find(row=>eventName(row)==='round_end')||{}).filter(key=>!/name|steam|xuid/i.test(key)) },
    gameMode: demoMode(header,events,rank,ticks.filter(row=>liveTicks.has(Number(row.tick)))),
    rounds: tape, clutchesWon: tape.filter(round => round.clutchWon).length,
    clutchesLost: tape.filter(round => round.clutchAlive > 0 && round.won === false).length,
    playerName, playerSteamId: steamId,
    roster,
    topFragger,bottomFragger,teamKills,humiliationDeaths,
    kills: kills.length, deaths: playerDeaths, assists, headshots,
    headshotPercent: kills.length ? Math.round((headshots / kills.length) * 1000) / 10 : 0,
    kdRatio: Math.round(kdRatio * 100) / 100, roundsWon: rounds.won, roundsLost: rounds.lost, mvps, result
  }));
}

module.exports = { buildRoundTape, matchEvidence, readSnapshots, matchRoster };
if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`CHASTERSTRIKE_ERROR: ${error instanceof Error ? error.message : 'Demo parsing failed.'}\n`);
    process.exit(2);
  }
}
