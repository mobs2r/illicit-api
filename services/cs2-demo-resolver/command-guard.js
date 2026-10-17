'use strict';

function clamp(value, fallback, min, max) {
  const number = Number(value);
  const chosen = Number.isFinite(number) ? Math.floor(number) : fallback;
  return Math.min(max, Math.max(min, chosen));
}

function abuseLimits(env = process.env, overrides = {}) {
  const read = (key, name, fallback, min, max) => clamp(overrides[key] !== undefined ? overrides[key] : env[name], fallback, min, max);
  const first = read('mute1Ms', 'CHASTERSTRIKE_CMD_MUTE_1_MS', 5 * 60 * 1000, 1000, 86400000);
  return {
    perMinute: read('perMinute', 'CHASTERSTRIKE_CMD_PER_MINUTE', 6, 1, 30),
    cooldownMs: read('cooldownMs', 'CHASTERSTRIKE_CMD_COOLDOWN_MS', 3000, 0, 120000),
    dailyCap: read('dailyCap', 'CHASTERSTRIKE_CMD_DAILY_CAP', 40, 1, 500),
    duplicateWindowMs: read('duplicateWindowMs', 'CHASTERSTRIKE_CMD_DUPLICATE_MS', 120000, 0, 3600000),
    strikeWindowMs: read('strikeWindowMs', 'CHASTERSTRIKE_CMD_STRIKE_WINDOW_MS', 3600000, 60000, 86400000),
    muteStepsMs: [
      first,
      read('mute2Ms', 'CHASTERSTRIKE_CMD_MUTE_2_MS', 30 * 60 * 1000, first, 7 * 86400000),
      read('mute3Ms', 'CHASTERSTRIKE_CMD_MUTE_3_MS', 6 * 60 * 60 * 1000, first, 30 * 86400000)
    ],
    globalPerMinute: read('globalPerMinute', 'CHASTERSTRIKE_CMD_GLOBAL_PER_MINUTE', 30, 1, 300),
    breakerThreshold: read('breakerThreshold', 'CHASTERSTRIKE_CMD_BREAKER', 60, 5, 5000),
    breakerWindowMs: read('breakerWindowMs', 'CHASTERSTRIKE_CMD_BREAKER_WINDOW_MS', 10 * 60 * 1000, 60000, 86400000),
    breakerPauseMs: read('breakerPauseMs', 'CHASTERSTRIKE_CMD_BREAKER_MS', 10 * 60 * 1000, 1000, 86400000)
  };
}

function createCommandGuard(options = {}) {
  const now = () => options.now?.() ?? Date.now();
  const limits = options.limits || abuseLimits(options.env, options.overrides);
  const log = options.log || (event => console.warn(`Chaster-Strike abuse reason=${event.reason} actor=${event.actor}${event.detail ? ' ' + event.detail : ''}`));
  const actors = new Map();
  let globalTimes = [];
  let attempts = [];
  let pausedUntil = 0;
  let breakerLogged = 0;

  function actor(id) {
    let row = actors.get(id);
    if (!row) {
      row = { accepted: [], day: [], lastCommand: '', lastAt: 0, strikes: [], mutedUntil: 0, muteLevel: 0, mutedHits: 0, dailyOverflow: 0, logged: {} };
      actors.set(id, row);
      if (actors.size > 20000) {
        const oldest = actors.keys().next().value;
        if (oldest && oldest !== id) actors.delete(oldest);
      }
    }
    return row;
  }
  function note(row, at, reason, id, force) {
    if (!force && row.logged[reason] && at - row.logged[reason] < 30000) return;
    row.logged[reason] = at;
    log({ reason, actor: String(id), detail: '' });
  }
  function penalize(row, at, reason, id) {
    row.strikes = row.strikes.filter(time => at - time < limits.strikeWindowMs);
    row.strikes.push(at);
    note(row, at, reason, id, true);
    if (row.strikes.length < 3) return;
    row.muteLevel = Math.min(limits.muteStepsMs.length, row.muteLevel + 1);
    row.mutedUntil = at + limits.muteStepsMs[row.muteLevel - 1];
    row.strikes = [];
    row.mutedHits = 0;
    log({ reason: 'mute', actor: String(id), detail: `level=${row.muteLevel}` });
  }
  function prune(at = now()) {
    globalTimes = globalTimes.filter(time => at - time < 60000);
    attempts = attempts.filter(time => at - time < limits.breakerWindowMs);
    for (const [id, row] of actors) {
      row.accepted = row.accepted.filter(time => at - time < 60000);
      row.day = row.day.filter(time => at - time < 86400000);
      row.strikes = row.strikes.filter(time => at - time < limits.strikeWindowMs);
      if (row.mutedUntil <= at && !row.day.length && !row.strikes.length && at - row.lastAt > 86400000) actors.delete(id);
    }
  }
  function consider(id, commandKey, at = now()) {
    const row = actor(id);
    row.accepted = row.accepted.filter(time => at - time < 60000);
    row.day = row.day.filter(time => at - time < 86400000);
    globalTimes = globalTimes.filter(time => at - time < 60000);
    attempts = attempts.filter(time => at - time < limits.breakerWindowMs);
    attempts.push(at);
    if (pausedUntil > at || attempts.length >= limits.breakerThreshold) {
      if (pausedUntil <= at) {
        pausedUntil = at + limits.breakerPauseMs;
        if (at - breakerLogged > 30000) {
          breakerLogged = at;
          log({ reason: 'breaker', actor: String(id), detail: 'open' });
        }
      }
      return { allow: false, reason: 'breaker' };
    }
    if (row.mutedUntil > at) {
      row.mutedHits += 1;
      if (row.mutedHits === 1) note(row, at, 'muted', id, true);
      if (row.mutedHits >= 5) {
        row.muteLevel = Math.min(limits.muteStepsMs.length, row.muteLevel + 1);
        row.mutedUntil = at + limits.muteStepsMs[row.muteLevel - 1];
        row.mutedHits = 0;
        log({ reason: 'mute', actor: String(id), detail: `level=${row.muteLevel}` });
      }
      return { allow: false, reason: 'muted' };
    }
    if (commandKey === 'unknown') {
      penalize(row, at, 'unknown', id);
      return { allow: false, reason: 'unknown' };
    }
    if (limits.duplicateWindowMs > 0 && row.lastCommand === commandKey && at - row.lastAt < limits.duplicateWindowMs) {
      penalize(row, at, 'duplicate', id);
      return { allow: false, reason: 'duplicate' };
    }
    if (limits.cooldownMs > 0 && row.lastAt && at - row.lastAt < limits.cooldownMs) {
      note(row, at, 'cooldown', id);
      return { allow: false, reason: 'cooldown' };
    }
    if (row.accepted.length >= limits.perMinute) {
      penalize(row, at, 'minute', id);
      return { allow: false, reason: 'minute' };
    }
    if (row.day.length >= limits.dailyCap) {
      row.dailyOverflow += 1;
      note(row, at, 'daily', id);
      if (row.dailyOverflow % 10 === 0) penalize(row, at, 'daily', id);
      return { allow: false, reason: 'daily' };
    }
    if (globalTimes.length >= limits.globalPerMinute) {
      note(row, at, 'global', id);
      return { allow: false, reason: 'global' };
    }
    row.accepted.push(at);
    row.day.push(at);
    row.lastCommand = commandKey;
    row.lastAt = at;
    row.dailyOverflow = 0;
    globalTimes.push(at);
    return { allow: true, reason: 'ok' };
  }
  return {
    consider, prune, limits,
    holding: (at = now()) => pausedUntil > at,
    holdUntil: () => pausedUntil
  };
}

module.exports = { createCommandGuard, abuseLimits };
