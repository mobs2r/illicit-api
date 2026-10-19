'use strict';

const crypto = require('crypto');

const STEAM_ID_RE = /^7656119\d{10}$/;
const EVENT_RE = /^(?:player\.(?:joined|left|spawned|died|killed|hurt)|round\.(?:prepared|started|ended)|role\.assigned|team\.changed|server\.started|darkrp\.[a-z0-9_]+|ttt\.[a-z0-9_]+|custom\.[a-z0-9_]+)$/;
const SERVER_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
const EVENT_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const RULE_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const SESSION_EVENTS = new Set(['darkrp.lockdown_started', 'darkrp.lockdown_ended', 'server.started', 'round.prepared', 'round.started', 'round.ended']);

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function envInt(name, fallback, min, max) {
  const parsed = Number(process.env[name]);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function maxMinutes() {
  return envInt('GARRYS_LOCK_MAX_MINUTES', 60, 1, 1440);
}

function hourCapMinutes(action) {
  if (action === 'remove_time') return envInt('GARRYS_LOCK_HOUR_RELIEF_CAP_MINUTES', 60, 0, 100000);
  return envInt('GARRYS_LOCK_HOUR_CAP_MINUTES', 180, 0, 100000);
}

function batchLimit() {
  return envInt('GARRYS_LOCK_EVENT_BATCH', 25, 1, 40);
}

function eventNeedsPlayer(name, steamId = '') {
  if (SESSION_EVENTS.has(name)) return false;
  if (String(name).startsWith('custom.')) return STEAM_ID_RE.test(String(steamId || ''));
  if (name === 'role.assigned' || name === 'team.changed') return true;
  if (String(name).startsWith('player.') || String(name).startsWith('darkrp.') || String(name).startsWith('ttt.')) return true;
  return false;
}

function normalizeConditions(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw httpError(400, 'Rule conditions must be an object');
  const entries = Object.entries(value);
  if (entries.length > 8) throw httpError(400, 'A rule can test at most 8 conditions');
  const clean = {};
  for (const [key, expected] of entries) {
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(key)) throw httpError(400, 'Condition names must be short lowercase keys');
    if (typeof expected === 'boolean') clean[key] = expected;
    else if (typeof expected === 'number' && Number.isFinite(expected)) clean[key] = expected;
    else if (typeof expected === 'string') clean[key] = expected.slice(0, 80);
    else throw httpError(400, 'Conditions must be text, numbers, or booleans');
  }
  return clean;
}

function normalizeAction(action) {
  if (action === 'add') return 'add_time';
  if (action === 'remove') return 'remove_time';
  return String(action || '');
}

function normalizeRules(input) {
  if (!Array.isArray(input)) throw httpError(400, 'Rules must be an array');
  if (input.length > 40) throw httpError(400, 'A session can have at most 40 rules');
  const seen = new Set();
  const minuteLimit = maxMinutes();
  return input.map((rule, index) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw httpError(400, 'Each rule must be an object');
    const event = String(rule.event || '').toLowerCase();
    if (!EVENT_RE.test(event)) throw httpError(400, `Unsupported event: ${event.slice(0, 40) || 'blank'}`);
    const action = normalizeAction(rule.action);
    if (action !== 'add_time' && action !== 'remove_time') throw httpError(400, 'Rule action must be add_time or remove_time');
    const minutes = Math.floor(Number(rule.minutes));
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > minuteLimit) {
      throw httpError(400, `Rule minutes must be from 1 to ${minuteLimit}`);
    }
    const cooldown = rule.cooldown_s == null || rule.cooldown_s === '' ? 0 : Math.floor(Number(rule.cooldown_s));
    if (!Number.isFinite(cooldown) || cooldown < 0 || cooldown > 86400) throw httpError(400, 'cooldown_s must be from 0 to 86400');
    let cap;
    if (rule.cap_per_hour == null || rule.cap_per_hour === '') cap = 30;
    else {
      cap = Math.floor(Number(rule.cap_per_hour));
      if (!Number.isFinite(cap) || cap < 0 || cap > 1000) throw httpError(400, 'cap_per_hour must be from 0 to 1000');
    }
    const gamemode = rule.gamemode == null || rule.gamemode === '' || rule.gamemode === '*'
      ? ''
      : String(rule.gamemode).toLowerCase();
    if (gamemode && !/^[a-z0-9_]{1,32}$/.test(gamemode)) {
      throw httpError(400, 'Gamemode filters use lowercase letters, numbers, and underscores');
    }
    const id = rule.id ? String(rule.id) : `rule_${index + 1}`;
    if (!RULE_ID_RE.test(id)) throw httpError(400, 'Rule ids use letters, numbers, underscores, and dashes');
    if (seen.has(id)) throw httpError(400, `Duplicate rule id: ${id}`);
    seen.add(id);
    return {
      id,
      event,
      action,
      minutes,
      cooldown_s: cooldown,
      cap_per_hour: cap,
      requires_approval: rule.requires_approval === true,
      gamemode,
      conditions: normalizeConditions(rule.conditions)
    };
  });
}

function conditionsMatch(conditions, payload) {
  for (const [key, expected] of Object.entries(conditions || {})) {
    const actual = payload?.[key];
    if (typeof expected === 'boolean') {
      if (Boolean(actual) !== expected) return false;
    } else if (typeof expected === 'number') {
      if (Number(actual) !== expected) return false;
    } else if (String(actual ?? '').toLowerCase() !== String(expected).toLowerCase()) return false;
  }
  return true;
}

function ruleMatches(rule, event) {
  if (rule.event !== event.name) return false;
  if (rule.gamemode && rule.gamemode !== event.gamemode) return false;
  return conditionsMatch(rule.conditions, event.payload);
}

function decideStatus(rule, serverVerified, options = {}) {
  if (rule.action === 'remove_time' && options.keyholderVerified === false) {
    return { status: 'skipped', reason: options.reason || 'keyholder identity could not be verified' };
  }
  if (rule.requires_approval || (rule.action === 'remove_time' && (options.keyholderHeld === true || !serverVerified))) {
    const reason = rule.action === 'remove_time' ? 'time removal needs keyholder approval' : 'rule requires approval';
    return { status: 'pending_approval', reason };
  }
  return { status: 'apply', reason: rule.action === 'remove_time' ? 'verified server' : 'penalty' };
}

function summarizeRules(rules) {
  return (Array.isArray(rules) ? rules : []).map(rule => ({
    event: rule.event,
    action: rule.action,
    minutes: rule.minutes
  }));
}

function sanitizePayload(value) {
  const clean = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return clean;
  for (const [key, item] of Object.entries(value)) {
    if (Object.keys(clean).length >= 16) break;
    const name = String(key || '').toLowerCase();
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(name)) continue;
    if (name === 'gamemode' || name === 'variant' || name === 'steamid') continue;
    if (typeof item === 'boolean') clean[name] = item;
    else if (typeof item === 'number' && Number.isFinite(item) && item > -1e9 && item < 1e9) clean[name] = item;
    else if (typeof item === 'string') clean[name] = item.slice(0, 80);
  }
  return clean;
}

function stripForeignSteamIds(payload, allowed) {
  const clean = { ...payload };
  for (const [key, value] of Object.entries(clean)) {
    if (typeof value === 'string' && STEAM_ID_RE.test(value) && !allowed.has(value)) clean[key] = '';
  }
  return clean;
}

function cleanGamemode(value) {
  const text = String(value || '').toLowerCase();
  return /^[a-z0-9_]{1,32}$/.test(text) ? text : '';
}

function cleanServerKey(value) {
  const text = String(value || '').trim();
  return SERVER_KEY_RE.test(text) ? text : '';
}

function cleanHostname(value) {
  return String(value || '').replace(/[\u0000-\u001f]/g, '').slice(0, 80);
}

function prepareBatch(body) {
  const source = body && typeof body === 'object' ? body : {};
  let events = source.events;
  if (!Array.isArray(events)) {
    if (source.event || source.eventType) {
      events = [{
        id: source.id,
        event: source.event || source.eventType,
        steamId: source.steamId,
        payload: source.payload
      }];
    } else {
      events = [];
    }
  }
  if (events.length > 40) throw httpError(400, 'Event batches are limited to 40');
  const limit = batchLimit();
  return {
    gamemode: cleanGamemode(source.gamemode),
    variant: cleanGamemode(source.variant),
    events: events.map((event, index) => ({
      id: EVENT_ID_RE.test(String(event?.id || '')) ? String(event.id) : crypto.randomBytes(16).toString('hex'),
      name: String(event?.event || event?.eventType || '').toLowerCase().replace(/[^a-z0-9_.:-]/g, '').slice(0, 60),
      steamId: String(event?.steamId || ''),
      payload: event?.payload,
      overflow: index >= limit
    }))
  };
}

function capPerHour(rule) {
  if (rule.cap_per_hour == null || rule.cap_per_hour === '') return 30;
  const cap = Math.floor(Number(rule.cap_per_hour));
  return Number.isFinite(cap) && cap >= 0 ? cap : 30;
}

function conditionsEqual(left, right) {
  const source = left && typeof left === 'object' ? left : {};
  const target = right && typeof right === 'object' ? right : {};
  const keys = Object.keys(source);
  if (keys.length !== Object.keys(target).length) return false;
  return keys.every(key => Object.is(source[key], target[key]));
}

function penaltyCapOk(nextCap, oldCap) {
  if (nextCap === 0) return true;
  if (oldCap === 0) return false;
  return nextCap >= oldCap;
}

function penaltyCovers(next, previous) {
  return next.event === previous.event
    && next.gamemode === previous.gamemode
    && conditionsEqual(next.conditions, previous.conditions)
    && (next.requires_approval === false || next.requires_approval === previous.requires_approval)
    && next.minutes >= previous.minutes
    && next.cooldown_s <= previous.cooldown_s
    && penaltyCapOk(next.cap_per_hour, previous.cap_per_hour);
}

function reliefFilterNotWider(next, previous) {
  if (previous.gamemode && next.gamemode !== previous.gamemode) return false;
  const required = previous.conditions && typeof previous.conditions === 'object' ? previous.conditions : {};
  return Object.entries(required).every(([key, value]) => Object.is(next.conditions?.[key], value));
}

function reliefCapLoosened(nextCap, oldCap) {
  if (nextCap === 0) return oldCap !== 0;
  if (oldCap === 0) return false;
  return nextCap > oldCap;
}

function reliefNotWidened(next, previous) {
  return next.id === previous.id
    && next.event === previous.event
    && next.minutes <= previous.minutes
    && next.cooldown_s >= previous.cooldown_s
    && !reliefCapLoosened(next.cap_per_hour, previous.cap_per_hour)
    && !(previous.requires_approval === true && next.requires_approval === false)
    && reliefFilterNotWider(next, previous);
}

function matched(required, available, accepts) {
  const assigned = new Array(available.length).fill(-1);
  function visit(index, seen) {
    for (let slot = 0; slot < available.length; slot += 1) {
      if (seen[slot] || !accepts(available[slot], required[index])) continue;
      seen[slot] = true;
      if (assigned[slot] === -1 || visit(assigned[slot], seen)) {
        assigned[slot] = index;
        return true;
      }
    }
    return false;
  }
  for (let index = 0; index < required.length; index += 1) {
    if (!visit(index, new Array(available.length).fill(false))) return false;
  }
  return true;
}

function rulesLoosen(next, previous) {
  let candidate;
  let current;
  try {
    candidate = normalizeRules(Array.isArray(next) ? next : []);
    current = normalizeRules(Array.isArray(previous) ? previous : []);
  } catch {
    return true;
  }
  const nextPenalties = candidate.filter(rule => rule.action === 'add_time');
  const previousPenalties = current.filter(rule => rule.action === 'add_time');
  const nextRelief = candidate.filter(rule => rule.action === 'remove_time');
  const previousRelief = current.filter(rule => rule.action === 'remove_time');
  if (!matched(previousPenalties, nextPenalties, penaltyCovers)) return true;
  if (!matched(nextRelief, previousRelief, (previousRule, nextRule) => reliefNotWidened(nextRule, previousRule))) return true;
  return false;
}

module.exports = {
  STEAM_ID_RE,
  EVENT_RE,
  SERVER_KEY_RE,
  EVENT_ID_RE,
  httpError,
  maxMinutes,
  hourCapMinutes,
  batchLimit,
  eventNeedsPlayer,
  normalizeRules,
  ruleMatches,
  decideStatus,
  summarizeRules,
  sanitizePayload,
  stripForeignSteamIds,
  cleanGamemode,
  cleanServerKey,
  cleanHostname,
  prepareBatch,
  capPerHour,
  rulesLoosen
};
