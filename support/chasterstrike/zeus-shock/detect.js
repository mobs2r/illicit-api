'use strict';

// CS2 Game State Integration does not include the killer or the weapon that
// killed the local player. `allplayers` (where an enemy's active weapon would
// appear) is spectator-only and is intentionally unread here.
//
// Weapon attribution comes from the engine kill log, which a listen or
// community server writes when `log on` / `sv_logecho 1` echoes it, and which
// `-condebug` mirrors into console.log if the client actually printed it.
// Official matchmaking does not print that line. See the README.

const STEAM64_BASE = 76561197960265728n;

const PLAYER = '"([^"]*)<(\\d+)><([^>]*)><([^>]*)>"';
const POS = '(?:\\s+\\[[^\\]]*\\])?';
const KILL_RE = new RegExp(`^${PLAYER}${POS}\\s+killed\\s+${PLAYER}${POS}\\s+with\\s+"([^"]+)"(.*)$`, 'i');
const ATTACK_RE = new RegExp(`^${PLAYER}${POS}\\s+attacked\\s+${PLAYER}${POS}\\s+with\\s+"([^"]+)"(.*)$`, 'i');

function num(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toAccountId(raw) {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text || /^(BOT|Console|STEAM_ID_PENDING)$/i.test(text)) return null;
  const universal = text.match(/^\[U:1:(\d+)\]$/i);
  if (universal) return universal[1];
  const steam2 = text.match(/^STEAM_[0-5]:([01]):(\d+)$/i);
  if (steam2) return (BigInt(steam2[2]) * 2n + BigInt(steam2[1])).toString();
  if (/^\d{17}$/.test(text)) {
    try {
      const account = BigInt(text) - STEAM64_BASE;
      if (account > 0n && account < 2n ** 32n) return account.toString();
    } catch (_) {
      return null;
    }
  }
  if (/^\d+$/.test(text) && text.length < 17) {
    try { return BigInt(text).toString(); } catch (_) { return null; }
  }
  return null;
}

function steamIdsEqual(a, b) {
  const left = toAccountId(a);
  const right = toAccountId(b);
  return Boolean(left && right && left === right);
}

function normalizeWeapon(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function isZeusWeapon(name) {
  const normalized = normalizeWeapon(name).replace(/^weapon_/, '');
  return normalized === 'taser'
    || normalized === 'zeus'
    || normalized === 'zeus x27'
    || normalized === 'zeusx27'
    || normalized === 'zeus_x27';
}

function stripLogPrefix(line) {
  let text = String(line || '').replace(/^\uFEFF/, '').trim();
  text = text.replace(/^L\s+/, '');
  text = text.replace(/^\d{2}\/\d{2}\/\d{2,4}\s+-\s+\d{1,2}:\d{2}:\d{2}(?:\.\d+)?:\s*/, '');
  return text.trim();
}

function playerFrom(match, offset) {
  return {
    name: match[offset],
    userId: match[offset + 1],
    steamId: match[offset + 2],
    team: match[offset + 3]
  };
}

function isSuicide(attacker, victim) {
  if (!attacker || !victim) return false;
  if (attacker.steamId && victim.steamId && steamIdsEqual(attacker.steamId, victim.steamId)) return true;
  const attackerName = String(attacker.name || '').trim().toLowerCase();
  const victimName = String(victim.name || '').trim().toLowerCase();
  if (!attackerName || !victimName || attackerName !== victimName) return false;
  if (attacker.steamId && victim.steamId) return steamIdsEqual(attacker.steamId, victim.steamId);
  return true;
}

function attackWasFatal(extra) {
  return /\(health\s+"0"\)/i.test(extra) || /\(health\s+0\)/i.test(extra);
}

function finishEvent(type, match, fatal) {
  const attacker = playerFrom(match, 1);
  const victim = playerFrom(match, 5);
  const weapon = match[9];
  return {
    type,
    attacker,
    victim,
    weapon,
    zeus: isZeusWeapon(weapon),
    fatal,
    suicide: isSuicide(attacker, victim)
  };
}

function parseConsoleLine(raw) {
  const text = stripLogPrefix(raw);
  if (!text) return { type: 'ignore', reason: 'empty' };
  const kill = text.match(KILL_RE);
  if (kill) return finishEvent('kill', kill, true);
  const attack = text.match(ATTACK_RE);
  if (attack) return finishEvent('attack', attack, attackWasFatal(attack[10] || ''));
  return { type: 'ignore', reason: 'not-a-kill-line' };
}

function blankState() {
  return {
    localSteamId: '',
    localName: '',
    health: null,
    deaths: null,
    wasLocal: false,
    deathOpen: false,
    seq: 0
  };
}

function cloneState(state) {
  const source = state || blankState();
  return {
    localSteamId: source.localSteamId || '',
    localName: source.localName || '',
    health: source.health == null ? null : source.health,
    deaths: source.deaths == null ? null : source.deaths,
    wasLocal: Boolean(source.wasLocal),
    deathOpen: Boolean(source.deathOpen),
    seq: source.seq || 0
  };
}

function identityOf(state) {
  return { steamId: state.localSteamId || '', name: state.localName || '' };
}

function looksLikeLocalPlayer(providerSteam, playerSteam) {
  return Boolean(providerSteam && playerSteam && steamIdsEqual(providerSteam, playerSteam));
}

function deathIdFor(steamId, deaths, state) {
  const account = toAccountId(steamId) || String(steamId || 'local');
  if (deaths != null) return `gsi:${account}:${deaths}`;
  state.seq += 1;
  return `gsi:${account}:seq:${state.seq}`;
}

function exactOneStep(before, after) {
  return before != null && after != null && after - before === 1;
}

// Audio shocks need the health drop and the deaths counter on the same GSI
// update. A later packet that only bumps deaths, or a spectate switch that
// skips the 0 HP frame, is still a death for the console path and is not
// eligible for audio.
function audioSteps(isLocal, health, deaths, healthBefore, deathsBeforeField, deathsBeforeState) {
  const healthStep = Boolean(isLocal && health === 0 && healthBefore != null && healthBefore > 0);
  let deathsStep = false;
  if (isLocal) {
    const fromField = deathsBeforeField == null ? null : exactOneStep(deathsBeforeField, deaths);
    const fromState = deathsBeforeState == null ? null : exactOneStep(deathsBeforeState, deaths);
    if (fromField == null) deathsStep = fromState === true;
    else if (fromState == null) deathsStep = fromField === true;
    else deathsStep = fromField === true && fromState === true;
  }
  return {
    healthStep,
    deathsStep,
    audioEligible: Boolean(healthStep && deathsStep)
  };
}

// Diff one GSI payload against the previous local-player snapshot.
// A death is health crossing to 0, a deaths-counter increase, or the observed
// player switching away from the local player while they were alive (CS2
// starts spectating a teammate on death and may skip the 0 HP frame).
// Nothing in the payload is treated as the killer's weapon.
function diffGsi(state, payload) {
  const next = cloneState(state);
  if (!payload || typeof payload !== 'object') {
    return { state: next, death: null, identity: identityOf(next), ignored: 'invalid' };
  }
  const appid = num(payload.provider && payload.provider.appid);
  if (appid != null && appid !== 730) {
    return { state: next, death: null, identity: identityOf(next), ignored: 'wrong-app' };
  }

  const providerSteam = payload.provider && payload.provider.steamid ? String(payload.provider.steamid) : '';
  if (providerSteam) next.localSteamId = providerSteam;
  const player = payload.player && typeof payload.player === 'object' ? payload.player : null;
  if (!player) {
    return { state: next, death: null, identity: identityOf(next), ignored: null };
  }

  const playerSteam = player.steamid ? String(player.steamid) : '';
  const playerName = player.name ? String(player.name) : '';
  const isLocal = looksLikeLocalPlayer(providerSteam || next.localSteamId, playerSteam);
  const health = num(player.state && player.state.health);
  const deaths = num(player.match_stats && player.match_stats.deaths);
  const previous = payload.previously && payload.previously.player ? payload.previously.player : {};
  const prevHealthField = num(previous.state && previous.state.health);
  const prevDeathsField = num(previous.match_stats && previous.match_stats.deaths);

  let death = null;
  if (isLocal && playerName) next.localName = playerName;
  if (isLocal && health != null && health > 0) next.deathOpen = false;

  const healthBefore = prevHealthField != null
    ? prevHealthField
    : (isLocal && next.wasLocal ? next.health : null);
  const steps = audioSteps(
    isLocal,
    health,
    deaths,
    healthBefore,
    prevDeathsField,
    next.wasLocal ? next.deaths : null
  );

  if (isLocal && health === 0) {
    const fromField = prevHealthField != null && prevHealthField > 0;
    const fromState = next.wasLocal && next.health != null && next.health > 0;
    const deathsUp = (prevDeathsField != null && deaths != null && deaths > prevDeathsField)
      || (next.wasLocal && next.deaths != null && deaths != null && deaths > next.deaths);
    if (!next.deathOpen && (fromField || fromState || deathsUp)) {
      death = {
        type: 'local-death',
        id: deathIdFor(providerSteam || playerSteam, deaths, next),
        steamId: providerSteam || playerSteam,
        name: next.localName || playerName,
        previousHealth: fromField ? prevHealthField : next.health,
        health: 0,
        deaths,
        implied: false,
        healthStep: steps.healthStep,
        deathsStep: steps.deathsStep,
        audioEligible: steps.audioEligible
      };
    }
  }

  const switchedAway = !next.deathOpen
    && next.wasLocal
    && next.health != null
    && next.health > 0
    && playerSteam
    && (providerSteam || next.localSteamId)
    && !steamIdsEqual(playerSteam, providerSteam || next.localSteamId)
    && (health == null || health > 0);
  if (!death && switchedAway) {
    death = {
      type: 'local-death',
      id: deathIdFor(next.localSteamId, null, next),
      steamId: next.localSteamId,
      name: next.localName,
      previousHealth: next.health,
      health: 0,
      deaths: null,
      implied: true,
      healthStep: false,
      deathsStep: false,
      audioEligible: false
    };
  }
  if (death) next.deathOpen = true;

  if (isLocal) {
    next.wasLocal = true;
    if (health != null) next.health = health;
    if (deaths != null) next.deaths = deaths;
  } else if (death && death.implied) {
    next.wasLocal = false;
    next.health = 0;
  }

  return { state: next, death, identity: identityOf(next), ignored: null };
}

function playerMatches(player, identity) {
  if (!player || !identity) return false;
  const identitySteam = identity.steamId || identity.steamID || '';
  const playerSteam = player.steamId || '';
  if (identitySteam && playerSteam) return steamIdsEqual(identitySteam, playerSteam);
  const identityName = String(identity.name || '').trim().toLowerCase();
  const playerName = String(player.name || '').trim().toLowerCase();
  if (identityName && playerName) return identityName === playerName;
  return false;
}

module.exports = {
  STEAM64_BASE,
  audioSteps,
  diffGsi,
  isZeusWeapon,
  parseConsoleLine,
  playerMatches,
  steamIdsEqual,
  stripLogPrefix,
  toAccountId
};
