'use strict';

// Cod.City is a first-party game that signs players in through omerta.chat.
// This module keeps the shapes Cod.City may send us, and what we send back,
// small and explicit so server.js only stores sanitized data.

const PRIVACY_DEFAULTS = Object.freeze({
  // What omerta.chat shares with Cod.City when you launch.
  shareIdentity: true,
  shareLoadout: false,
  // What your omerta.chat profile shows to other people.
  publicStats: true,
  publicMatches: true,
  publicAchievements: true,
  publicCosmetics: true,
  // Which Cod.City events reach your notifications.
  notifyMatches: true,
  notifyUnlocks: true,
  notifyStatus: true
});
const PRIVACY_KEYS = Object.freeze(Object.keys(PRIVACY_DEFAULTS));

const MATCH_RESULTS = new Set(['win', 'loss', 'draw', 'abandoned']);
const SERVICE_STATES = new Set(['online', 'degraded', 'maintenance', 'offline']);
const MAX_STATS = 24;
const MAX_COLLECTION = 200;
const HEARTBEAT_STALE_MS = 3 * 60 * 1000;
const LAUNCH_TICKET_TTL_SECONDS = 120;

function text(value, max = 80) {
  return String(value ?? '').replace(/[<>\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function slug(value, max = 64) {
  const clean = String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9_.:-]/g, '_').slice(0, max);
  return /[a-z0-9]/.test(clean) ? clean : '';
}

function count(value, max = 1e12) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(max, Math.floor(number));
}

function httpsUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && !url.username && !url.password ? url.href.slice(0, 500) : '';
  } catch (_) { return ''; }
}

function isoDate(value, { now = Date.now(), fallback = null } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  const date = new Date(value);
  const time = date.getTime();
  // Reject nonsense and timestamps more than five minutes in the future.
  if (!Number.isFinite(time) || time < Date.UTC(2020, 0, 1) || time > now + 5 * 60 * 1000) return fallback;
  return date.toISOString();
}

function normalizePrivacy(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const privacy = {};
  for (const key of PRIVACY_KEYS) privacy[key] = typeof source[key] === 'boolean' ? source[key] : PRIVACY_DEFAULTS[key];
  return privacy;
}

// Merge only known boolean keys from a user update onto the stored privacy.
function mergePrivacy(current, update) {
  const merged = normalizePrivacy(current);
  const source = update && typeof update === 'object' && !Array.isArray(update) ? update : {};
  for (const key of PRIVACY_KEYS) if (typeof source[key] === 'boolean') merged[key] = source[key];
  return merged;
}

function sanitizeStats(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const stats = {};
  for (const [key, value] of Object.entries(source)) {
    if (Object.keys(stats).length >= MAX_STATS) break;
    const name = slug(key, 32);
    const number = Number(value);
    if (!name || !Number.isFinite(number)) continue;
    stats[name] = Math.round(Math.max(-1e12, Math.min(1e12, number)) * 100) / 100;
  }
  return stats;
}

// Achievements Cod.City syncs. Cosmetics are not synced: they are omerta
// inventory items (see codcity-items.js).
function sanitizeAchievements(raw, options = {}) {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set();
  const items = [];
  for (const entry of list) {
    if (items.length >= MAX_COLLECTION) break;
    if (!entry || typeof entry !== 'object') continue;
    const id = slug(entry.id ?? entry.item_id ?? entry.key, 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const item = {
      id,
      name: text(entry.name, 60) || id,
      icon: httpsUrl(entry.icon || entry.image),
      unlocked_at: isoDate(entry.unlocked_at ?? entry.unlockedAt, options)
    };
    item.description = text(entry.description, 160);
    item.goal = count(entry.goal, 1e9);
    item.progress = Math.min(count(entry.progress, 1e9), item.goal || 1e9);
    const unlocked = entry.unlocked === true || Boolean(item.unlocked_at) || (item.goal > 0 && item.progress >= item.goal);
    item.unlocked = unlocked;
    if (unlocked && !item.unlocked_at) item.unlocked_at = isoDate(options.now ?? Date.now());
    items.push(item);
  }
  return items;
}


function sanitizeMatch(raw, options = {}) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const matchId = slug(source.match_id ?? source.matchId ?? source.id, 80);
  if (!matchId) throw Object.assign(new Error('match_id is required'), { statusCode: 400 });
  const result = slug(source.result, 16);
  if (!MATCH_RESULTS.has(result)) throw Object.assign(new Error('result must be win, loss, draw, or abandoned'), { statusCode: 400 });
  const now = options.now ?? Date.now();
  return {
    match_id: matchId,
    mode: text(source.mode, 40) || 'Match',
    map: text(source.map, 40),
    result,
    placement: count(source.placement, 1000) || null,
    score: count(source.score),
    kills: count(source.kills, 1e6),
    deaths: count(source.deaths, 1e6),
    assists: count(source.assists, 1e6),
    xp: count(source.xp, 1e9),
    duration_seconds: count(source.duration_seconds ?? source.durationSeconds, 24 * 60 * 60),
    played_at: isoDate(source.played_at ?? source.playedAt, { now, fallback: new Date(now).toISOString() })
  };
}

// Items present (and unlocked) in `next` that were not unlocked in `previous`.
function newUnlocks(previous, next) {
  const before = new Set((Array.isArray(previous) ? previous : [])
    .filter(item => item && item.unlocked !== false)
    .map(item => item.id));
  return (Array.isArray(next) ? next : []).filter(item => item && item.unlocked !== false && !before.has(item.id));
}

// Keeps the first unlock time we saw, so a resync cannot move an unlock date.
function carryUnlockTimes(previous, next) {
  const known = new Map((Array.isArray(previous) ? previous : []).filter(item => item?.unlocked_at).map(item => [item.id, item.unlocked_at]));
  return (Array.isArray(next) ? next : []).map(item => known.has(item.id) ? { ...item, unlocked_at: known.get(item.id) } : item);
}

// `xpGained` is what actually counted toward levels (capped, zero when
// abandoned); without it the reported match XP is shown.
function matchNotification(match, xpGained = match.xp) {
  const label = { win: 'Victory', loss: 'Defeat', draw: 'Draw', abandoned: 'Match abandoned' }[match.result] || 'Match finished';
  const where = [match.mode, match.map].filter(Boolean).join(' · ');
  const line = [
    match.placement ? `#${match.placement}` : '',
    match.kills || match.deaths ? `${match.kills}/${match.deaths}/${match.assists} K/D/A` : '',
    xpGained ? `+${Number(xpGained).toLocaleString('en-US')} XP` : ''
  ].filter(Boolean).join(' · ');
  return { kind: 'match', title: `${label}${where ? ` in ${where}` : ''}`, body: line, ref: match.match_id };
}

function unlockNotification(item, type = 'achievement') {
  return {
    kind: 'unlock',
    title: `Achievement: ${item.name}`,
    body: item.description || '',
    ref: `${type}:${item.id}`
  };
}

function sanitizeHeartbeat(raw, now = Date.now()) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const state = slug(source.state, 16);
  return {
    state: SERVICE_STATES.has(state) ? state : 'online',
    players_online: count(source.players_online ?? source.playersOnline, 1e7),
    message: text(source.message, 140),
    version: text(source.version, 40),
    received_at: new Date(now).toISOString()
  };
}

// The hub status: a recent heartbeat from Cod.City wins; otherwise we know the
// service only as "unknown" (configured but silent) or "unconfigured".
function serviceStatus({ heartbeat = null, launchConfigured = false, now = Date.now() } = {}) {
  const fresh = heartbeat && now - new Date(heartbeat.received_at).getTime() < HEARTBEAT_STALE_MS;
  const state = fresh ? heartbeat.state : launchConfigured ? 'unknown' : 'unconfigured';
  const labels = {
    online: 'Online', degraded: 'Degraded', maintenance: 'Maintenance', offline: 'Offline',
    unknown: 'No signal', unconfigured: 'Not configured'
  };
  return {
    state,
    label: labels[state],
    players_online: fresh ? heartbeat.players_online : null,
    message: fresh ? heartbeat.message : '',
    version: fresh ? heartbeat.version : '',
    checked_at: heartbeat?.received_at || null,
    launch_available: launchConfigured && state !== 'offline' && state !== 'maintenance'
  };
}

// A synthetic, never-stored notification while the service is unhealthy.
function statusNotification(service) {
  if (!service || !['degraded', 'maintenance', 'offline'].includes(service.state)) return null;
  return {
    id: `status:${service.state}`,
    kind: 'status',
    title: `Cod.City: ${service.label}`,
    body: service.message || (service.state === 'degraded' ? 'Matches may be slow to start.' : 'Launching is paused for now.'),
    created_at: service.checked_at,
    read: false
  };
}

// Where a Cod.City sign-in error is reported: the launch page, with a short
// error code in the fragment (the page shows it; nothing reaches server logs).
function launchErrorUrl(base, code) {
  let url;
  try { url = new URL(String(base || '')); } catch (_) { return ''; }
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) return '';
  url.hash = `omerta_error=${encodeURIComponent(slug(code, 48) || 'sign_in_failed')}`;
  return url.href;
}

// Decides what GET /auth/codcity does before the session is checked.
function signInStep({ launchConfigured = false, steamConfigured = false, query = {}, provider = 'steam' } = {}) {
  const first = value => String(Array.isArray(value) ? value[0] ?? '' : value ?? '');
  if (!launchConfigured) return { action: 'unavailable', error: 'codcity_not_configured' };
  if (!steamConfigured) return { action: 'error', error: provider === 'xbox' ? 'xbox_not_configured' : 'steam_not_configured' };
  const error = first(query.error);
  if (error) return { action: 'error', error };
  const challenge = first(query.twoFactor);
  if (challenge) return { action: 'two_factor', challenge };
  return { action: first(query.signedIn) ? 'returned' : 'start' };
}

function launchUrl(base, ticket) {
  let url;
  try { url = new URL(String(base || '')); } catch (_) { return ''; }
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) return '';
  // Put the ticket in the fragment so it never reaches Cod.City's access logs or a Referer.
  url.hash = `omerta_ticket=${encodeURIComponent(ticket)}`;
  return url.href;
}

// Applies a player's privacy choices to the Cod.City block on a public profile.
// `cosmetics` is the player's Cod.City inventory (null when their collection is
// private) and `progress` their level; both live in omerta, not in Cod.City.
function publicProfileSection(profile, matches, privacy, { isSelf = false, cosmetics = [], progress = null } = {}) {
  const settings = normalizePrivacy(privacy);
  if (!profile && !(matches || []).length && !(cosmetics || []).length && !progress) return null;
  const show = key => isSelf || settings[key];
  const section = {
    linked: true,
    progress: show('publicStats') ? progress : null,
    stats: show('publicStats') ? profile?.stats || {} : null,
    cosmetics: show('publicCosmetics') && Array.isArray(cosmetics) ? cosmetics : null,
    achievements: show('publicAchievements') ? (profile?.achievements || []).filter(item => isSelf || item.unlocked) : null,
    matches: show('publicMatches') ? (matches || []).slice(0, 10) : null,
    updated_at: profile?.updated_at || null
  };
  if (!isSelf && !section.stats && !section.cosmetics && !section.achievements && !section.matches) return null;
  return section;
}

module.exports = {
  PRIVACY_DEFAULTS,
  PRIVACY_KEYS,
  HEARTBEAT_STALE_MS,
  LAUNCH_TICKET_TTL_SECONDS,
  normalizePrivacy,
  mergePrivacy,
  sanitizeStats,
  sanitizeAchievements,
  sanitizeMatch,
  sanitizeHeartbeat,
  newUnlocks,
  carryUnlockTimes,
  matchNotification,
  unlockNotification,
  serviceStatus,
  statusNotification,
  launchUrl,
  launchErrorUrl,
  signInStep,
  publicProfileSection
};
