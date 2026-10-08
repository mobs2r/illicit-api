'use strict';

// WEBFISHING cloud progression saves.
//
// The ResupplyLocker cloud profile replaces a native save while it is active.
// Wallet and items stay server-authoritative (events/commit); everything else a
// native save carries - level, journal, quests, rod/bait upgrades, equipped
// cosmetics - is stored here as a sanitized progression snapshot.
//
// Only allowlisted PlayerData fields are accepted. Money, inventory, hotbar,
// locked refs, aquarium fish and mail are deliberately excluded: they are either
// economy state the server already owns or item containers that would let a
// modified client mint items.

const MAX_SNAPSHOT_BYTES = 256 * 1024;
const MAX_DEPTH = 6;
const MAX_STRING = 500;
const MAX_KEY = 120;
const MAX_ENTRIES = 4000;

const intField = (min, max) => ({ kind: 'int', min, max });
const numberField = (min, max) => ({ kind: 'number', min, max });
const stringField = max => ({ kind: 'string', max });
const treeField = () => ({ kind: 'tree' });

// Keys are WEBFISHING PlayerData property names. The mod only exports keys the
// running build actually has, so names absent from a build are simply skipped.
const PROGRESS_FIELDS = Object.freeze({
  badge_level: intField(0, 100000),
  badge_xp: numberField(0, 1e12),
  journal_logs: treeField(),
  current_quests: treeField(),
  completed_quests: treeField(),
  quest_progress: treeField(),
  cosmetics_equipped: treeField(),
  saved_tags: treeField(),
  bait_inv: treeField(),
  bait_unlocked: treeField(),
  bait_selected: stringField(80),
  max_bait: intField(0, 1000),
  lure_unlocked: treeField(),
  lure_selected: stringField(80),
  rod_power_level: intField(0, 100),
  rod_speed_level: intField(0, 100),
  rod_chance_level: intField(0, 100),
  rod_luck_level: intField(0, 100),
  buddy_level: intField(0, 100),
  buddy_speed: intField(0, 100),
  guitar_shapes: treeField(),
  fish_caught: numberField(0, 1e12),
  cash_total: numberField(0, 1e15),
  voice_pitch: numberField(0, 10),
  voice_speed: numberField(0, 10)
});

const EXCLUDED_FIELDS = Object.freeze([
  'money', 'inventory', 'hotbar', 'locked_refs', 'saved_aqua_fish', 'inbound_mail',
  'loan_level', 'loan_left', 'new_cosmetics', 'cosmetics_unlocked'
]);

const SAVE_SOURCES = new Set(['cloud', 'native_import']);

function saveError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sanitizeTree(value, depth, budget) {
  if (budget.entries++ > MAX_ENTRIES) throw saveError('WEBFISHING progress snapshot has too many entries');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') return value.slice(0, MAX_STRING);
  if (depth >= MAX_DEPTH) return null;
  if (Array.isArray(value)) return value.map(entry => sanitizeTree(entry, depth + 1, budget));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      const cleanKey = String(key).slice(0, MAX_KEY);
      if (cleanKey === '__proto__' || cleanKey === 'constructor' || cleanKey === 'prototype') continue;
      out[cleanKey] = sanitizeTree(entry, depth + 1, budget);
    }
    return out;
  }
  return null;
}

function sanitizeField(rule, value, budget) {
  if (rule.kind === 'int' || rule.kind === 'number') {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return undefined;
    const clamped = Math.min(rule.max, Math.max(rule.min, parsed));
    return rule.kind === 'int' ? Math.trunc(clamped) : clamped;
  }
  if (rule.kind === 'string') return typeof value === 'string' ? value.slice(0, rule.max) : undefined;
  return sanitizeTree(value, 0, budget);
}

function sanitizeWebfishingProgress(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw saveError('WEBFISHING progress must be an object');
  }
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_SNAPSHOT_BYTES) {
    throw saveError('WEBFISHING progress snapshot is too large', 413);
  }
  const progress = {};
  const dropped = [];
  const budget = { entries: 0 };
  for (const [key, value] of Object.entries(input)) {
    const rule = Object.prototype.hasOwnProperty.call(PROGRESS_FIELDS, key) ? PROGRESS_FIELDS[key] : null;
    if (!rule) { dropped.push(String(key).slice(0, MAX_KEY)); continue; }
    const clean = sanitizeField(rule, value, budget);
    if (clean === undefined) { dropped.push(key); continue; }
    progress[key] = clean;
  }
  return { progress, dropped };
}

function normalizeSaveSource(value) {
  const source = String(value || 'cloud').trim().toLowerCase();
  return SAVE_SOURCES.has(source) ? source : 'cloud';
}

function countEntries(value) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === 'object') return Object.keys(value).length;
  return 0;
}

// Journal shape is { zone: { fish_id: {...} } }; count distinct species logged.
function journalSpeciesCount(journal) {
  if (!journal || typeof journal !== 'object' || Array.isArray(journal)) return 0;
  const species = new Set();
  for (const zone of Object.values(journal)) {
    if (!zone || typeof zone !== 'object' || Array.isArray(zone)) continue;
    for (const fishId of Object.keys(zone)) species.add(fishId);
  }
  return species.size;
}

function webfishingCloudSaveSummary(row) {
  if (!row) return { exists: false, revision: 0 };
  const progress = row.progress && typeof row.progress === 'object' ? row.progress : {};
  return {
    exists: true,
    revision: Number(row.revision) || 0,
    source: row.source || 'cloud',
    imported_at: row.imported_at || null,
    updated_at: row.updated_at || null,
    game_build: row.game_build || null,
    level: Number(progress.badge_level) || 0,
    xp: Number(progress.badge_xp) || 0,
    species_logged: journalSpeciesCount(progress.journal_logs),
    quests_active: countEntries(progress.current_quests),
    quests_completed: countEntries(progress.completed_quests),
    rod_levels: {
      power: Number(progress.rod_power_level) || 0,
      speed: Number(progress.rod_speed_level) || 0,
      chance: Number(progress.rod_chance_level) || 0,
      luck: Number(progress.rod_luck_level) || 0
    },
    fish_caught: Number(progress.fish_caught) || 0
  };
}

module.exports = {
  EXCLUDED_FIELDS,
  MAX_SNAPSHOT_BYTES,
  PROGRESS_FIELDS,
  normalizeSaveSource,
  sanitizeWebfishingProgress,
  webfishingCloudSaveSummary,
  journalSpeciesCount
};
