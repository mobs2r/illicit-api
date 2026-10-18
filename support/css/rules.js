'use strict';

const { PRESETS } = require('../chasterstrike/rules');

// Bomb and hostage seconds match support/chasterstrike/event-tape.js.
const BOMB_PLANT_SECONDS = 60;
const BOMB_DEFUSE_SECONDS = 90;
const HOSTAGE_RESCUE_SECONDS = 90;
const TOGGLES = Object.freeze([
  'deathEnabled',
  'headshotDeathEnabled',
  'bombEnabled',
  'hostageEnabled',
  'roundLossEnabled',
  'mvpEnabled',
  'autoPenalties'
]);

function classicAutoPenaltiesEnabled(env = process.env) {
  const raw = env.CLASSIC_CS_AUTO_PENALTIES;
  if (raw === undefined || raw === null || String(raw).trim() === '') return true;
  return !['0', 'false', 'no', 'off'].includes(String(raw).trim().toLowerCase());
}

function capMinutes(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const minutes = Number(String(raw).trim());
  if (!Number.isFinite(minutes) || minutes < 0) return fallback;
  return Math.min(7 * 24 * 60, Math.floor(minutes));
}

function classicPenaltyCaps(env = process.env) {
  return {
    hourSeconds: capMinutes(env.CLASSIC_CS_HOUR_CAP_MINUTES, 60) * 60,
    sessionSeconds: capMinutes(env.CLASSIC_CS_SESSION_CAP_MINUTES, 180) * 60
  };
}

function defaultRules() {
  return {
    preset: 'balanced',
    deathEnabled: true,
    headshotDeathEnabled: true,
    bombEnabled: true,
    hostageEnabled: true,
    roundLossEnabled: true,
    mvpEnabled: true,
    autoPenalties: true
  };
}

function normalizeRules(value = {}) {
  const preset = String(value.preset || 'balanced');
  if (!Object.prototype.hasOwnProperty.call(PRESETS, preset)) {
    const error = new Error('Unknown Counter-Strike preset');
    error.statusCode = 400;
    throw error;
  }
  const rules = { preset };
  for (const key of TOGGLES) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') {
      const error = new Error(`Invalid Counter-Strike rule ${key}`);
      error.statusCode = 400;
      throw error;
    }
    const fallback = defaultRules()[key];
    rules[key] = value[key] === undefined ? fallback : value[key] === true;
  }
  return rules;
}

function roundLossSeconds(preset) {
  const rules = PRESETS[preset] || PRESETS.balanced;
  return Math.max(1, Math.round(rules.loss / 16));
}

function cleanWord(value, pattern, max) {
  const text = String(value || '').replace(pattern, '').slice(0, max);
  return text;
}

function cleanPayload(payload = {}) {
  const source = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const team = ['T', 'CT', 'SPEC'].includes(source.team) ? source.team : '';
  const winner = ['T', 'CT', 'draw'].includes(source.winner) ? source.winner : '';
  const role = ['victim', 'attacker', 'planter', 'defuser', 'rescuer', 'player'].includes(source.role) ? source.role : 'player';
  const round = Number.isFinite(Number(source.round)) ? Math.max(0, Math.min(100000, Math.floor(Number(source.round)))) : 0;
  return {
    role,
    headshot: source.headshot === true,
    teamkill: source.teamkill === true,
    won: source.won === true,
    team,
    winner,
    weapon: cleanWord(source.weapon, /[^a-z0-9_]/g, 32),
    map: cleanWord(source.map, /[^a-z0-9_]/g, 32),
    round
  };
}

function scoreClassicEvent(type, payload, savedRules) {
  const rules = normalizeRules(savedRules);
  const preset = PRESETS[rules.preset];
  const event = cleanPayload(payload);
  let seconds = 0;
  let label = 'Recorded';
  if (type === 'player_death' && event.role === 'victim') {
    if (rules.deathEnabled) seconds += preset.death;
    if (event.headshot && rules.headshotDeathEnabled) seconds += preset.headshot;
    label = event.headshot ? `Headshot death${event.weapon ? ` · ${event.weapon}` : ''}` : `Death${event.weapon ? ` · ${event.weapon}` : ''}`;
  } else if (type === 'player_death' && event.role === 'attacker' && !event.teamkill) {
    if (rules.deathEnabled) seconds -= preset.kill;
    if (event.headshot && rules.headshotDeathEnabled) seconds -= preset.headshot;
    label = event.headshot ? `Headshot kill${event.weapon ? ` · ${event.weapon}` : ''}` : `Kill${event.weapon ? ` · ${event.weapon}` : ''}`;
  } else if (type === 'player_death' && event.role === 'attacker') {
    label = 'Team kill recorded';
  } else if (type === 'bomb_planted' && rules.bombEnabled && event.role === 'planter') {
    seconds -= BOMB_PLANT_SECONDS;
    label = 'Bomb planted';
  } else if (type === 'bomb_defused' && rules.bombEnabled && event.role === 'defuser') {
    seconds -= BOMB_DEFUSE_SECONDS;
    label = 'Bomb defused';
  } else if (type === 'bomb_exploded') {
    label = 'Bomb exploded';
  } else if (type === 'hostage_rescued' && rules.hostageEnabled && event.role === 'rescuer') {
    seconds -= HOSTAGE_RESCUE_SECONDS;
    label = 'Hostage rescued';
  } else if (type === 'round_end' && event.winner !== 'draw' && event.won === false && rules.roundLossEnabled) {
    seconds += roundLossSeconds(rules.preset);
    label = 'Round lost';
  } else if (type === 'round_end') {
    label = event.winner === 'draw' ? 'Round draw' : event.won ? 'Round won' : 'Round ended';
  } else if (type === 'round_mvp' && rules.mvpEnabled) {
    seconds += preset.mvp;
    label = 'MVP';
  } else if (type === 'round_start') {
    label = 'Round started';
  } else if (type === 'team_change') {
    label = event.team ? `Team ${event.team}` : 'Team change';
  }
  const cap = preset.cap;
  if (seconds > cap) seconds = cap;
  if (seconds < -cap) seconds = -cap;
  return {
    seconds,
    label,
    kind: seconds > 0 ? 'penalty' : seconds < 0 ? 'relief' : 'record',
    rules,
    payload: event
  };
}

const STRICTNESS_EVENTS = Object.freeze([
  ['player_death', { role: 'victim' }],
  ['player_death', { role: 'victim', headshot: true }],
  ['player_death', { role: 'attacker' }],
  ['player_death', { role: 'attacker', headshot: true }],
  ['bomb_planted', { role: 'planter' }],
  ['bomb_defused', { role: 'defuser' }],
  ['hostage_rescued', { role: 'rescuer' }],
  ['round_end', { won: false, winner: 'T' }],
  ['round_mvp', { role: 'player' }]
]);

function rulesAreAsStrict(next, previous) {
  const candidate = normalizeRules(next);
  const current = normalizeRules(previous);
  for (const [type, payload] of STRICTNESS_EVENTS) {
    const nextSeconds = scoreClassicEvent(type, payload, candidate).seconds;
    const currentSeconds = scoreClassicEvent(type, payload, current).seconds;
    if (nextSeconds < currentSeconds) return false;
  }
  if (current.autoPenalties === true && candidate.autoPenalties !== true) return false;
  return true;
}

function carryClassicSnapshot(prior, accountRules) {
  return seedClassicSession({ sameLock: prior, accountRules, keyholderId: null });
}

function classifyFetchedKeyholder(payload) {
  const source = payload && (payload.lock || payload.data) ? payload.lock || payload.data : payload;
  if (!source || typeof source !== 'object') return { ok: false, reason: 'keyholder_unverified' };
  if (!Object.prototype.hasOwnProperty.call(source, 'keyholder')) return { ok: false, reason: 'keyholder_unverified' };
  if (source.keyholder === null) return { ok: true, selfLock: true, keyholderId: null };
  const holder = source.keyholder;
  if (!holder || typeof holder !== 'object' || Array.isArray(holder)) return { ok: false, reason: 'keyholder_unverified' };
  const keyholderId = typeof holder._id === 'string' ? holder._id.trim() : '';
  if (!keyholderId || keyholderId.length > 160) return { ok: false, reason: 'keyholder_unverified' };
  return { ok: true, selfLock: false, keyholderId };
}

function keyholderFromFetchedLock(lock) {
  if (!lock) return { ok: true, selfLock: true, keyholderId: null };
  if (lock.classicKeyholder && typeof lock.classicKeyholder === 'object') return lock.classicKeyholder;
  return classifyFetchedKeyholder(lock);
}

function seedClassicSession({ sameLock, sameKeyholder, accountRules, keyholderId } = {}) {
  const fetchedId = keyholderId || null;
  const prior = sameLock?.classic_rules && typeof sameLock.classic_rules === 'object' && !Array.isArray(sameLock.classic_rules)
    ? sameLock
    : sameKeyholder?.classic_rules && typeof sameKeyholder.classic_rules === 'object' && !Array.isArray(sameKeyholder.classic_rules)
      ? sameKeyholder
      : null;
  if (prior) {
    return {
      rules: normalizeRules(prior.classic_rules),
      keyholderId: fetchedId || prior.classic_keyholder_id || null,
      carried: true
    };
  }
  return {
    rules: normalizeRules(accountRules || defaultRules()),
    keyholderId: fetchedId,
    carried: false
  };
}

module.exports = {
  BOMB_PLANT_SECONDS,
  BOMB_DEFUSE_SECONDS,
  HOSTAGE_RESCUE_SECONDS,
  TOGGLES,
  classicAutoPenaltiesEnabled,
  classicPenaltyCaps,
  defaultRules,
  normalizeRules,
  rulesAreAsStrict,
  carryClassicSnapshot,
  classifyFetchedKeyholder,
  keyholderFromFetchedLock,
  seedClassicSession,
  roundLossSeconds,
  cleanPayload,
  scoreClassicEvent
};
