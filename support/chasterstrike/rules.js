'use strict';

const PRESETS = Object.freeze({
  merciful: Object.freeze({ death: 120, kill: 120, assistFraction: 0.35, headshot: 15, firstDeath: 30, multiKill: 30, clutch: 120, clutchFreeze: false, loss: 300, lowKd: 300, win: -900, greatKd: -1200, mvp: -120, cap: 5400, frost: 7200 }),
  balanced: Object.freeze({ death: 180, kill: 150, assistFraction: 0.3, headshot: 15, firstDeath: 60, multiKill: 45, clutch: 150, clutchFreeze: true, loss: 600, lowKd: 900, win: -600, greatKd: -1200, mvp: -120, cap: 10800, frost: 14400 }),
  strict: Object.freeze({ death: 300, kill: 150, assistFraction: 0.25, headshot: 10, firstDeath: 90, multiKill: 30, clutch: 120, clutchFreeze: true, loss: 1200, lowKd: 900, win: -300, greatKd: -600, mvp: -60, cap: 21600, frost: 28800 })
});

// CS2 still replicates the legacy game_type/game_mode convar pair.
// Premier reports the same pair as competitive.
const MODE_PAIRS = Object.freeze({
  '0:0': 'casual', '0:1': 'competitive', '0:2': 'wingman',
  '1:0': 'armsrace', '1:1': 'demolition', '1:2': 'deathmatch',
  '3:0': 'custom', '4:0': 'cooperative', '6:0': 'dangerzone'
});

// Valve has not published RUSH's convar values. Add the pair (and skirmish
// id, when one is set) from a real RUSH demo here to mark RUSH as verified.
const RUSH_SIGNATURES = Object.freeze([]);

// Per-mode scaling for flat per-match lines and the cap, plus the
// severe-loss cliff. Only modes Valve records downloadable demos for are
// profiled. RUSH is 3v3 tug-of-war: at most 15 short rounds, four straight
// wins ends it. Wingman is first to 9, so 16 deaths was out of reach.
const MODE_PROFILES = Object.freeze({
  rush: Object.freeze({ matchScale: 0.5, severeDeaths: 8 }),
  wingman: Object.freeze({ matchScale: 0.75, severeDeaths: 10 })
});
const DEFAULT_PROFILE = Object.freeze({ matchScale: 1, severeDeaths: 16 });
const RANKED_MODES = /^(competitive|premier|wingman|rush)$/;

function classifyGameMode(signals = {}) {
  const pair = signals.gameType === undefined || signals.gameType === '' || signals.gameModeId === undefined || signals.gameModeId === ''
    ? '' : `${Number(signals.gameType)}:${Number(signals.gameModeId)}`;
  const skirmish = String(signals.skirmishId ?? '0');
  if (pair && RUSH_SIGNATURES.some(sig => sig.pair === pair && (sig.skirmishId === undefined || String(sig.skirmishId) === skirmish))) {
    return { gameMode: 'rush', modeVerified: true };
  }
  // Official 3v3 can only be RUSH today, but without a published signature
  // it stays unverified (low confidence) rather than guessing.
  if (signals.teamSize === 3 && signals.valveServer === true) return { gameMode: 'rush', modeVerified: false };
  if (pair && MODE_PAIRS[pair]) return { gameMode: MODE_PAIRS[pair], modeVerified: true };
  return { gameMode: pair || 'unknown', modeVerified: false };
}

function isPunishmentPreset(value) {
  return Object.prototype.hasOwnProperty.call(PRESETS, value);
}

const MINUTE = 60, HOUR = 3600, DAY = 86400;
const UNIT_SECONDS = { s: 1, m: MINUTE, h: HOUR, d: DAY };

// Keyholders can write any duration as seconds or with units: 90, "90s",
// "5m", "2h", "1d", "1h30m". Fractions are allowed ("1.5h").
function parseDuration(value) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return NaN;
  const text = value.trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  if (!/^(\d+(\.\d+)?\s*[smhd]\s*)+$/.test(text)) return NaN;
  let total = 0;
  for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)\s*([smhd])/g)) total += Number(amount) * UNIT_SECONDS[unit];
  return Math.round(total);
}

function formatDuration(seconds) {
  let left = Math.round(Math.abs(Number(seconds) || 0));
  if (!left) return '0s';
  const parts = [];
  for (const [unit, size] of [['d', DAY], ['h', HOUR], ['m', MINUTE], ['s', 1]]) {
    if (left >= size) { parts.push(`${Math.floor(left / size)}${unit}`); left %= size; }
  }
  return parts.join(' ');
}

// [contract key, preset key, direction, min, max]. A tax only tightens by
// growing; a credit only tightens by shrinking. Rewards are stored positive.
const DURATION_FIELDS = Object.freeze([
  ['deathTax', 'death', 'tax', 0, DAY],
  ['firstDeathTax', 'firstDeath', 'tax', 0, DAY],
  ['lossTax', 'loss', 'tax', 0, 7 * DAY],
  ['lowKdTax', 'lowKd', 'tax', 0, 7 * DAY],
  ['penaltyCap', 'cap', 'tax', MINUTE, 30 * DAY],
  ['frostSeconds', 'frost', 'tax', 15 * MINUTE, 7 * DAY],
  ['killCredit', 'kill', 'credit', 0, HOUR],
  ['headshotCredit', 'headshot', 'credit', 0, HOUR],
  ['multiKillCredit', 'multiKill', 'credit', 0, HOUR],
  ['clutchCredit', 'clutch', 'credit', 0, HOUR],
  ['winReward', 'win', 'credit', 0, DAY],
  ['greatKdReward', 'greatKd', 'credit', 0, DAY],
  ['mvpReward', 'mvp', 'credit', 0, HOUR]
]);
const FREEZE_MODES = Object.freeze(['timed', 'indefinite']);

function normalizeContract(value = {}) {
  const preset = value.preset ?? 'balanced';
  if (!isPunishmentPreset(preset)) throw new Error('Unknown Chaster-Strike preset');
  const template = PRESETS[preset];
  const bounded = (key, fallback, min, max, parse = n => n) => {
    const n = parse(value[key] ?? fallback);
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Error(`Invalid contract ${key}`);
    return n;
  };
  for (const key of ['clutchFreeze', 'officialOnly']) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') throw new Error(`Invalid contract ${key}`);
  }
  const freezeMode = value.freezeMode ?? 'timed';
  if (!FREEZE_MODES.includes(freezeMode)) throw new Error('Invalid contract freezeMode');
  const contract = { preset };
  for (const [key, presetKey, , min, max] of DURATION_FIELDS) {
    contract[key] = Math.round(bounded(key, Math.abs(template[presetKey]), min, max, parseDuration));
  }
  return {
    ...contract,
    assistFraction: bounded('assistFraction', template.assistFraction, 0, 1),
    clutchFreeze: value.clutchFreeze ?? template.clutchFreeze,
    freezeMode,
    officialOnly: value.officialOnly ?? true,
    dailyReliefCapSeconds: Math.round(bounded('dailyReliefCapSeconds', 1800, 0, 1800, parseDuration))
  };
}

function contractIsTighter(next, previous) {
  const a = normalizeContract(next), b = normalizeContract(previous);
  const order = ['merciful', 'balanced', 'strict'];
  return order.indexOf(a.preset) >= order.indexOf(b.preset)
    && DURATION_FIELDS.every(([key, , direction]) => direction === 'tax' ? a[key] >= b[key] : a[key] <= b[key])
    && a.assistFraction <= b.assistFraction && (!b.clutchFreeze || a.clutchFreeze)
    && (b.freezeMode !== 'indefinite' || a.freezeMode === 'indefinite')
    && (!b.officialOnly || a.officialOnly) && a.dailyReliefCapSeconds <= b.dailyReliefCapSeconds;
}

function buildPunishmentPlan(stats, preset = 'balanced', savedContract = {}) {
  if (!isPunishmentPreset(preset)) throw new Error('Unknown Chaster-Strike preset');
  const contract = normalizeContract({ ...savedContract, preset });
  const breakdown = [];
  const count = value => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
  const line = (label, seconds) => breakdown.push({ label, seconds: Math.round(seconds) });
  const mode = String(stats.gameMode || 'unknown').toLowerCase();
  const profile = MODE_PROFILES[mode] || DEFAULT_PROFILE;
  const flat = seconds => seconds * profile.matchScale;
  const kills = count(stats.kills), deaths = count(stats.deaths);
  const kd = deaths ? kills / deaths : kills;
  line(`MATCH · ${deaths} deaths`, deaths * contract.deathTax);
  line(`MATCH · ${kills} kills`, -kills * contract.killCredit);
  line(`MATCH · ${count(stats.assists)} assists`, -count(stats.assists) * contract.killCredit * contract.assistFraction);
  line(`MATCH · ${Math.min(kills, count(stats.headshots))} headshots`, -Math.min(kills, count(stats.headshots)) * contract.headshotCredit);
  if (stats.result === 'loss') line('MATCH · Loss', flat(contract.lossTax));
  if (kd < 0.75) line('MATCH · K/D below 0.75', flat(contract.lowKdTax));
  if (stats.result === 'win') line('MATCH · Win reward', flat(-contract.winReward));
  if (kd >= 1.5) line('MATCH · 1.50+ K/D reward', flat(-contract.greatKdReward));
  if (count(stats.mvps)) line(`MATCH · ${count(stats.mvps)} MVPs`, -count(stats.mvps) * contract.mvpReward);
  const rounds = Array.isArray(stats.rounds) ? stats.rounds : [];
  for (const round of rounds) {
    if (!round || typeof round !== 'object') continue;
    const tax = round.firstDeath === true ? contract.firstDeathTax : 0;
    const multi = Math.max(0, count(round.kills) - 1) * contract.multiKillCredit;
    const clutch = round.clutchWon === true ? contract.clutchCredit : 0;
    line(`ROUND ${count(round.n)} · ${round.won === true ? 'Won' : round.won === false ? 'Lost' : 'Unknown'} · ${count(round.kills)}K / ${count(round.deaths)}D / ${count(round.assists)}A${tax ? ' · First death' : ''}${multi ? ' · Multi-kill' : ''}${clutch ? ' · Clutch won' : ''}`, tax - multi - clutch);
  }
  // Older analyses carry only a mode label; newer ones also say whether the
  // label came from convars and whether the demo was from a Valve server.
  const confidence = RANKED_MODES.test(mode) && stats.modeVerified !== false && stats.valveServer !== false ? 'high' : 'low';
  const why = mode === 'rush' && stats.modeVerified === false
    ? 'Mode rush (unconfirmed: official 3v3, but Valve has not published RUSH mode values)'
    : stats.valveServer === false ? `Mode ${mode} on a non-Valve server` : `Mode ${mode}`;
  const modeWarning = confidence === 'low' ? `${why}: low confidence. ${contract.officialOnly ? 'Relief is disabled by the contract.' : 'The contract allows non-competitive relief.'}` : '';
  const rawSeconds = breakdown.reduce((total, item) => total + item.seconds, 0);
  let netSeconds = Math.max(-1800, Math.min(Math.round(flat(contract.penaltyCap)), rawSeconds));
  netSeconds = Math.max(-Math.floor(contract.dailyReliefCapSeconds), netSeconds);
  if (confidence === 'low' && contract.officialOnly) netSeconds = Math.max(0, netSeconds);
  if (netSeconds !== rawSeconds) line('MATCH · Cap / mode adjustment', netSeconds - rawSeconds);
  const thrown = rounds.some(round => round?.matchPoint === true && round.won === false && count(round.clutchAlive) >= 3 && round.clutchWon === false);
  const severe = kd < 0.6 && deaths >= profile.severeDeaths;
  const freezeReason = contract.clutchFreeze && stats.result === 'loss' && (thrown || severe)
    ? (thrown ? 'Lost match-point 1v3+ clutch' : `Severe loss: below 0.60 K/D with ${profile.severeDeaths}+ deaths`)
    : '';
  // A timed frost adds the freeze length as time instead of an open-ended
  // freeze that only a keyholder can lift. Indefinite freeze is opt-in.
  if (freezeReason && contract.freezeMode === 'timed') {
    line(`MATCH · Frost ${formatDuration(contract.frostSeconds)} · ${freezeReason}`, contract.frostSeconds);
    netSeconds += contract.frostSeconds;
  }
  const actions = [];
  if (netSeconds > 0) actions.push({ name: 'add_time', seconds: netSeconds, reason: freezeReason && contract.freezeMode === 'timed' ? `CS2 performance penalty + frost (${freezeReason})` : 'CS2 performance penalty' });
  if (netSeconds < 0) actions.push({ name: 'remove_time', seconds: Math.abs(netSeconds), reason: 'CS2 performance reward' });
  if (freezeReason && contract.freezeMode === 'indefinite') actions.push({ name: 'freeze', reason: freezeReason });

  return {
    preset,
    contract,
    confidence,
    modeWarning,
    actions,
    netSeconds,
    breakdown,
    summary: netSeconds > 0
      ? 'Time will be added to the selected lock.'
      : netSeconds < 0
        ? 'This performance earned temporary relief.'
        : 'Performance balanced out - no time change is planned.'
  };
}

module.exports = { PRESETS, MODE_PROFILES, RUSH_SIGNATURES, DURATION_FIELDS, classifyGameMode, parseDuration, formatDuration, buildPunishmentPlan, isPunishmentPreset, normalizeContract, contractIsTighter };
