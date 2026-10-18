'use strict';

// Cod.City match XP is awarded only from an Ed25519-signed match report.
// The browser and CODCITY_API_SECRET cannot mint account XP.

const crypto = require('node:crypto');
const codcityItems = require('./codcity-items');

const REPORT_VERSION = 'codcity-match-report-v1';
const REPORT_PATH = '/api/integrations/codcity/match-reports';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_KEYS_PER_SERVER = 2;
const TIMESTAMP_SKEW_SECONDS = 60;
const NONCE_TTL_SECONDS = 120;
const PLAYED_MAX_AGE_MS = 60 * 60 * 1000;
const PLAYED_MAX_FUTURE_MS = 5 * 60 * 1000;
const DAILY_XP_CAP = 50000;
const MATCH_XP_CAP = 2500;
const XP_PER_SECOND = 8;
const KILL_XP_TDM_FFA = 50;
const KILL_XP_OTHER = 10;
const HEADSHOT_XP = 10;
const ROUND_XP = 100;
const WIN_BONUS = 500;
const LOSS_BONUS = 100;
const FAST_MODES = new Set(['tdm', 'ffa']);
const RESULTS = new Set(['win', 'loss', 'draw', 'completed']);
const REPORT_KEYS = new Set([
  'v', 'server', 'match_id', 'authority', 'eligible', 'training', 'bot_fill',
  'mode', 'map', 'started_at', 'ended_at', 'duration_seconds', 'completed_rounds',
  'winner', 'players'
]);
const PLAYER_KEYS = new Set(['link_id', 'team', 'result', 'kills', 'deaths', 'headshots', 'score']);
// docs/ban-reasons.md is not readable from this repo, so reason ids stay on the fallback pattern.
const REASON_ID = /^[a-z_]{1,40}$/;
const MAX_BAN_SECONDS = 365 * 24 * 60 * 60;
const AUDIT_ACTION_MAX = 200;
const AUDIT_TARGET_MAX = 200;
const AUDIT_RESULT_MAX = 100;
const AUDIT_ACTIONS = new Set(['players', 'kick', 'ban', 'end', 'announce']);
const AUDIT_RESULTS = new Set(['ok', 'refused', 'denied']);
const SERVER_ID = /^[a-z][a-z0-9-]{0,31}$/;
const KEY_ID = /^[a-z][a-z0-9-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const NONCE_ID = /^[A-Za-z0-9_-]{22,43}$/;
const LINK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MATCH_ID = /^[A-Za-z0-9_-]{1,80}$/;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

const DUMMY_KEY = crypto.generateKeyPairSync('ed25519').publicKey;

function header(headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '');
}

function rawBytes(rawBody) {
  if (Buffer.isBuffer(rawBody)) return rawBody;
  if (typeof rawBody === 'string') return Buffer.from(rawBody);
  return Buffer.alloc(0);
}

function publicKeyFromRaw(raw) {
  if (!Buffer.isBuffer(raw) || raw.length !== 32) return null;
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki'
  });
}

function decodeKey(value) {
  const text = String(value || '').trim();
  if (!/^[A-Za-z0-9+/=_-]+$/.test(text)) return null;
  for (const encoding of ['base64', 'base64url']) {
    const raw = Buffer.from(text, encoding);
    if (raw.length === 32) return raw;
  }
  return null;
}

// alpha:2026-10=<b64 raw pubkey>,... with at most two key ids per server.
function signingKeys(env = process.env) {
  const keys = new Map();
  const perServer = new Map();
  for (const part of String(env.CODCITY_MATCH_SIGNING_KEYS || '').split(',')) {
    const piece = part.trim();
    if (!piece) continue;
    const split = piece.indexOf('=');
    if (split <= 0) continue;
    const keyId = piece.slice(0, split).trim();
    if (!KEY_ID.test(keyId)) continue;
    const server = keyId.slice(0, keyId.indexOf(':'));
    const seen = perServer.get(server) || [];
    if (!seen.includes(keyId) && seen.length >= MAX_KEYS_PER_SERVER) continue;
    const key = publicKeyFromRaw(decodeKey(piece.slice(split + 1)));
    if (!key) continue;
    if (!seen.includes(keyId)) seen.push(keyId);
    perServer.set(server, seen);
    keys.set(keyId, key);
  }
  return keys;
}

function bodyHash(rawBody) {
  return crypto.createHash('sha256').update(rawBytes(rawBody)).digest('hex');
}

function signedPayload({ timestamp, nonce, keyId, rawBody }) {
  return [
    REPORT_VERSION,
    'POST',
    REPORT_PATH,
    String(timestamp),
    nonce,
    keyId,
    bodyHash(rawBody)
  ].join('\n');
}

function verifySignature(key, payload, signature) {
  try {
    return crypto.verify(null, Buffer.from(payload), key || DUMMY_KEY, signature);
  } catch {
    return false;
  }
}

function reject(status, error, awards) {
  return awards ? { ok: false, status, error, awards } : { ok: false, status, error };
}

function integer(value, max) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) return null;
  return value;
}

// cod.city omits these or sends null. A present non-integer is still rejected.
function countOrZero(value, max) {
  if (value === undefined || value === null) return 0;
  return integer(value, max);
}

function playerTeam(value) {
  if (value === undefined || value === null || value === '') return '';
  if (value === 0 || value === 1) return String(value);
  return shortText(value, 32);
}

function shortText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > max) return null;
  return text;
}

function unknownKey(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.keys(value).find(key => !allowed.has(key)) || null;
}

function zeroAwards(players) {
  return (players || []).map(player => ({
    link_id: typeof player?.link_id === 'string' ? player.link_id : '',
    xp: 0,
    duplicate: false,
    progress: null
  }));
}

function reportWinner(value, playerIds) {
  if (value === null) return { ok: true, winner: null };
  if (value === 0 || value === 1) return { ok: true, winner: value };
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'draw') return { ok: true, winner: 'draw' };
    if (LINK_ID.test(text) && playerIds.has(text)) return { ok: true, winner: text };
  }
  return { ok: false };
}

function validateReport(body, keyId, now) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reject(400, 'Cod.City match report is invalid');
  const extra = unknownKey(body, REPORT_KEYS);
  if (extra) return reject(400, 'Cod.City match report field is not allowed');
  if (body.v !== 1) return reject(400, 'Cod.City match report version is not supported');
  const server = shortText(body.server, 32);
  const keyServer = String(keyId).split(':')[0];
  if (!server || !SERVER_ID.test(server) || server !== keyServer) {
    return reject(400, 'Cod.City match report server does not match the signing key');
  }
  if (typeof body.match_id !== 'string' || !MATCH_ID.test(body.match_id)) {
    return reject(400, 'Cod.City match report match_id is invalid');
  }
  const authority = typeof body.authority === 'boolean'
    ? (body.authority ? 'true' : '')
    : shortText(body.authority, 64);
  if (!authority) return reject(400, 'Cod.City match report authority is invalid');
  for (const flag of ['eligible', 'training', 'bot_fill']) {
    if (typeof body[flag] !== 'boolean') return reject(400, `Cod.City match report ${flag} must be boolean`);
  }
  const mode = shortText(body.mode, 40);
  const map = shortText(body.map, 80);
  if (!mode || !map) return reject(400, 'Cod.City match report mode and map are required');
  const startedAt = Date.parse(body.started_at);
  const endedAt = Date.parse(body.ended_at);
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt < startedAt) {
    return reject(400, 'Cod.City match report times are invalid');
  }
  const duration = integer(body.duration_seconds, 24 * 60 * 60);
  const rounds = countOrZero(body.completed_rounds, 1000);
  if (duration === null || rounds === null) return reject(400, 'Cod.City match report duration or rounds are invalid');
  if (!Array.isArray(body.players) || body.players.length < 1 || body.players.length > 10) {
    return reject(400, 'Cod.City match report must include 1 to 10 players');
  }
  const seen = new Set();
  const players = [];
  for (const player of body.players) {
    if (!player || typeof player !== 'object' || Array.isArray(player)) {
      return reject(400, 'Cod.City match report player is invalid');
    }
    if (unknownKey(player, PLAYER_KEYS)) return reject(400, 'Cod.City match report field is not allowed');
    const linkId = String(player.link_id || '').trim().toLowerCase();
    if (!LINK_ID.test(linkId) || seen.has(linkId)) return reject(400, 'Cod.City match report link_id values must be unique');
    seen.add(linkId);
    const result = typeof player.result === 'string' ? player.result.trim().toLowerCase() : '';
    if (!RESULTS.has(result)) return reject(400, 'Cod.City match report result is invalid');
    const kills = countOrZero(player.kills, 100000);
    const deaths = countOrZero(player.deaths, 100000);
    const headshots = countOrZero(player.headshots, 100000);
    const score = countOrZero(player.score, 10000000);
    if (kills === null || deaths === null || headshots === null || score === null) {
      return reject(400, 'Cod.City match report player stats are invalid');
    }
    if (headshots > kills) return reject(400, 'Cod.City match report headshots cannot exceed kills');
    const team = playerTeam(player.team);
    if (team === null) return reject(400, 'Cod.City match report team is invalid');
    players.push({ link_id: linkId, team, result, kills, deaths, headshots, score });
  }
  const winner = reportWinner(body.winner, seen);
  if (!winner.ok) return reject(400, 'Cod.City match report winner is invalid');
  if (endedAt < now - PLAYED_MAX_AGE_MS || endedAt > now + PLAYED_MAX_FUTURE_MS) {
    return reject(400, 'Cod.City match report is outside the played-at window');
  }
  const report = {
    server,
    match_id: body.match_id,
    authority,
    eligible: body.eligible,
    training: body.training,
    bot_fill: body.bot_fill,
    mode: mode.toLowerCase(),
    map,
    started_at: new Date(startedAt).toISOString(),
    ended_at: new Date(endedAt).toISOString(),
    duration_seconds: duration,
    completed_rounds: rounds,
    winner: winner.winner,
    players
  };
  if (!report.eligible) return reject(422, 'This match is not eligible for XP', zeroAwards(players));
  if (report.training) return reject(422, 'Training matches award no XP', zeroAwards(players));
  if (report.bot_fill) return reject(422, 'Bot-filled matches award no XP', zeroAwards(players));
  return { ok: true, report };
}

// Signature first. Nothing in this function writes, and the route must not
// write until authenticateReport returns ok.
function authenticateReport({ headers, rawBody, env = process.env, now = Date.now() } = {}) {
  const body = rawBytes(rawBody);
  if (body.length > MAX_BODY_BYTES) return reject(400, 'Cod.City match report is too large');
  if (!body.length) return reject(400, 'Cod.City match report is empty');
  const keys = signingKeys(env);
  if (!keys.size) return reject(503, 'Cod.City match signing is not configured');
  const keyId = header(headers, 'x-codcity-key-id').trim();
  const timestampText = header(headers, 'x-codcity-timestamp').trim();
  const nonce = header(headers, 'x-codcity-nonce').trim();
  const signatureText = header(headers, 'x-codcity-signature').trim();
  const timestamp = /^[0-9]{1,12}$/.test(timestampText) ? Number(timestampText) : NaN;
  const signature = /^[A-Za-z0-9_-]{80,90}$/.test(signatureText) ? Buffer.from(signatureText, 'base64url') : Buffer.alloc(0);
  const payload = signedPayload({
    timestamp: timestampText,
    nonce,
    keyId,
    rawBody: body
  });
  const keyKnown = KEY_ID.test(keyId) && NONCE_ID.test(nonce) && keys.has(keyId);
  const key = keyKnown ? keys.get(keyId) : null;
  const signatureOk = verifySignature(key, payload, signature.length === 64 ? signature : Buffer.alloc(64));
  if (!keyKnown || signature.length !== 64 || !signatureOk) return reject(401, 'Invalid Cod.City match signature');
  const skew = Math.abs(Math.floor(now / 1000) - timestamp);
  if (!Number.isFinite(timestamp) || skew > TIMESTAMP_SKEW_SECONDS) {
    return reject(401, 'Cod.City match timestamp is outside the allowed window');
  }
  let parsed;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    return reject(400, 'Cod.City match report is invalid');
  }
  const validated = validateReport(parsed, keyId, now);
  if (!validated.ok) return validated;
  return {
    ok: true,
    keyId,
    nonce,
    signedAt: timestamp,
    report: validated.report
  };
}

function resultBonus(result) {
  if (result === 'win') return WIN_BONUS;
  if (result === 'loss') return LOSS_BONUS;
  return 0;
}

function matchXpCap(durationSeconds) {
  return Math.min(MATCH_XP_CAP, XP_PER_SECOND * Math.max(0, Math.floor(Number(durationSeconds) || 0)));
}

// Server-side XP. The report's own xp field is rejected before this runs.
function xpForPlayer(report, player) {
  const perKill = FAST_MODES.has(report.mode) ? KILL_XP_TDM_FFA : KILL_XP_OTHER;
  return (player.kills * perKill)
    + (player.headshots * HEADSHOT_XP)
    + (report.completed_rounds * ROUND_XP)
    + resultBonus(player.result);
}

function reportProgress(payload, stats = {}) {
  return {
    level: payload.level,
    xp: payload.xp,
    prestige: payload.prestige,
    xp_into_level: payload.xp_into_level,
    xp_for_next: payload.xp_for_next,
    matches: Number(stats.matches) || 0,
    kills: Number(stats.kills) || 0,
    deaths: Number(stats.deaths) || 0,
    headshots: Number(stats.headshots) || 0
  };
}

// SAVEPOINT is valid only inside a transaction. Pool.query autocommits, and
// the failed savepoint is logged by Postgres. A checked-out client has
// release and is the transaction client used by match reports, bans, and
// audit. Eligibility, access-role, and the illicit-id route pass the pool.
// Age does not use this helper.
function usesTransactionClient(db) {
  return typeof db?.release === 'function';
}

async function withSavepoint(db, name, fn) {
  if (!usesTransactionClient(db)) return fn();
  let savepoint = false;
  try {
    await db.query(`SAVEPOINT ${name}`);
    savepoint = true;
  } catch (err) {
    if (/aborted/i.test(String(err && err.message))) throw err;
  }
  try {
    const result = await fn();
    if (savepoint) await db.query(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (err) {
    if (savepoint) {
      await db.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await db.query(`RELEASE SAVEPOINT ${name}`);
    }
    throw err;
  }
}

async function loadLink(db, linkId) {
  const result = await db.query(
    `SELECT l.account_id, l.privacy,
            (l.linked_at IS NOT NULL AND l.unlinked_at IS NULL AND p.deleted_at IS NULL) AS linked,
            (p.banned_at IS NOT NULL) AS player_banned,
            (p.deleted_at IS NOT NULL) AS deleted
     FROM codcity_links l
     JOIN players p ON p.steam_id = l.account_id
     WHERE l.link_id = $1`,
    [linkId]
  );
  return result.rows[0] || null;
}

async function globallyBanned(db, accountId) {
  const result = await withSavepoint(db, 'codcity_global_ban', () => db.query(
    `SELECT EXISTS (
       SELECT 1
       FROM core.product_accounts pa
       JOIN core.global_bans gb ON gb.illicit_id = pa.illicit_id
       WHERE pa.product = 'omerta'
         AND pa.product_account_id = $1
         AND (gb.expires_at IS NULL OR gb.expires_at > now())
     ) AS banned`,
    [accountId]
  ));
  return result.rows[0]?.banned === true;
}

async function codcityBanned(db, accountId, server = null, options = {}) {
  let rows;
  try {
    const result = await db.query(
      `SELECT 1
       FROM codcity_bans
       WHERE target_account_id = $1
         AND (expires_at IS NULL OR expires_at > now())
         AND (scope = 'all' OR ($2::text IS NOT NULL AND scope = 'server' AND server = $2))
       LIMIT 1`,
      [accountId, server]
    );
    rows = result.rows;
  } catch (err) {
    // Eligibility stays up before the bans table exists. Awarding XP does not.
    if (err.code === '42P01' && options.missingTable === 'allow') return false;
    throw err;
  }
  if (!rows.length) return false;
  // A row may predate this check, or the owner role. The same has_role path as
  // access-role. A failed lookup must not exempt the account: the row still counts.
  try {
    const owner = await withSavepoint(db, 'codcity_ban_owner', () => db.query(
      `SELECT core.has_role('omerta', $1::text, 'owner') AS owner`,
      [accountId]
    ));
    if (owner.rows[0]?.owner === true) return false;
  } catch (err) {
    console.warn(`Cod.City owner ban exemption failed closed: ${err.message}`);
  }
  return true;
}

async function progressStats(db, accountId) {
  const progress = await db.query(
    'SELECT xp, level, prestige, prestige_xp FROM codcity_progress WHERE account_id = $1',
    [accountId]
  );
  const stats = await db.query(
    `SELECT COUNT(*)::int AS matches,
            COALESCE(SUM(kills), 0)::int AS kills,
            COALESCE(SUM(deaths), 0)::int AS deaths,
            COALESCE(SUM(headshots), 0)::int AS headshots
     FROM codcity_match_awards
     WHERE account_id = $1`,
    [accountId]
  );
  return reportProgress(
    codcityItems.progressPayload(progress.rows[0]?.xp || 0, progress.rows[0] || {}),
    stats.rows[0]
  );
}

async function dailyAwarded(db, accountId) {
  const result = await db.query(
    `SELECT COALESCE(SUM(xp), 0)::int AS awarded
     FROM codcity_match_awards
     WHERE account_id = $1
       AND awarded_at >= (date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc')`,
    [accountId]
  );
  return Number(result.rows[0]?.awarded) || 0;
}

function unavailable(message) {
  const err = new Error(message);
  err.statusCode = 503;
  return err;
}

async function awardPlayer(db, accountId, report, player, grantLevel) {
  const existing = await db.query(
    'SELECT 1 FROM codcity_match_awards WHERE account_id = $1 AND match_id = $2',
    [accountId, report.match_id]
  );
  if (existing.rows.length) {
    return { xp: 0, duplicate: true, progress: await progressStats(db, accountId), followUp: null };
  }
  const room = Math.max(0, DAILY_XP_CAP - await dailyAwarded(db, accountId));
  const offered = Math.min(xpForPlayer(report, player), matchXpCap(report.duration_seconds), room);
  const reward = await grantLevel(db, accountId, {
    match_id: report.match_id,
    xp: offered,
    result: player.result === 'abandoned' ? 'draw' : player.result
  });
  const gained = Math.max(0, Math.floor(Number(reward?.gained) || 0));
  await db.query(
    `INSERT INTO codcity_match_awards (account_id, match_id, xp, training, kills, deaths, headshots)
     VALUES ($1, $2, $3, false, $4, $5, $6)`,
    [accountId, report.match_id, gained, player.kills, player.deaths, player.headshots]
  );
  await db.query(
    `INSERT INTO codcity_matches
       (account_id, match_id, mode, map, result, placement, score, kills, deaths, assists, xp, duration_seconds, played_at)
     VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8, 0, $9, $10, LEAST($11::timestamptz, now()))
     ON CONFLICT (account_id, match_id) DO NOTHING`,
    [accountId, report.match_id, report.mode, report.map, player.result, player.score,
      player.kills, player.deaths, gained, report.duration_seconds, report.ended_at]
  );
  return {
    xp: gained,
    duplicate: false,
    progress: await progressStats(db, accountId),
    followUp: {
      gained,
      drops: reward?.drops || [],
      weapons: reward?.weapons_unlocked || []
    }
  };
}

// Nonce insert and awards share the caller's transaction. A conflict rolls
// the awards back with the nonce, and the route answers 409.
async function recordMatchReport(db, { keyId, nonce, signedAt, report, grantLevel }) {
  const inserted = await db.query(
    `INSERT INTO codcity_match_report_nonces (key_id, nonce, expires_at)
     VALUES ($1, $2, to_timestamp($3) + interval '120 seconds')
     ON CONFLICT (key_id, nonce) DO NOTHING
     RETURNING key_id`,
    [keyId, nonce, signedAt]
  );
  if (!inserted.rows.length) return { replay: true, awards: [], followUps: [] };
  const resolved = [];
  for (const player of report.players) {
    resolved.push({ player, link: await loadLink(db, player.link_id) });
  }
  const accountIds = [...new Set(resolved.map(row => row.link?.account_id).filter(Boolean))].sort();
  for (const accountId of accountIds) {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [accountId]);
  }
  const awards = [];
  const followUps = [];
  for (const row of resolved) {
    const link = row.link;
    if (!link?.account_id || link.linked !== true) {
      awards.push({ link_id: row.player.link_id, xp: 0, duplicate: false, progress: null });
      continue;
    }
    let banned = link.player_banned === true;
    if (!banned) {
      try {
        banned = await codcityBanned(db, link.account_id, report.server) || await globallyBanned(db, link.account_id);
      } catch (err) {
        throw unavailable(`Cod.City ban check failed: ${err.message}`);
      }
    }
    if (banned) {
      awards.push({ link_id: row.player.link_id, xp: 0, duplicate: false, progress: null });
      continue;
    }
    const award = await awardPlayer(db, link.account_id, report, row.player, grantLevel);
    awards.push({
      link_id: row.player.link_id,
      xp: award.xp,
      duplicate: award.duplicate,
      progress: award.progress
    });
    if (award.followUp) {
      followUps.push({
        accountId: link.account_id,
        privacy: link.privacy,
        match: {
          match_id: report.match_id,
          mode: report.mode,
          map: report.map,
          result: row.player.result,
          kills: row.player.kills,
          deaths: row.player.deaths,
          score: row.player.score
        },
        ...award.followUp
      });
    }
  }
  return { replay: false, awards, followUps };
}

function linkOrThrow(linkId) {
  const id = String(linkId || '').trim().toLowerCase();
  if (!LINK_ID.test(id)) {
    const err = new Error('Invalid link_id');
    err.statusCode = 400;
    throw err;
  }
  return id;
}

async function resolveLink(db, linkId) {
  const id = linkOrThrow(linkId);
  const link = await loadLink(db, id);
  if (!link?.account_id || link.deleted === true) return null;
  return { account_id: link.account_id, linked: link.linked === true };
}

function namedServer(value) {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value)) {
    const err = new Error('Invalid server');
    err.statusCode = 400;
    throw err;
  }
  const server = String(value).trim();
  if (!SERVER_ID.test(server)) {
    const err = new Error('Invalid server');
    err.statusCode = 400;
    throw err;
  }
  return server;
}

async function eligibility(db, linkId, options = {}) {
  const id = linkOrThrow(linkId);
  const server = namedServer(options.server);
  const link = await loadLink(db, id);
  // account_id is the Steam id. Return it only for a live link.
  if (!link?.account_id || link.deleted === true || link.linked !== true) {
    return { linked: false, banned: false, account_id: null };
  }
  let banned = link.player_banned === true;
  try {
    if (!banned) banned = await codcityBanned(db, link.account_id, server, { missingTable: 'allow' });
    if (!banned) banned = await globallyBanned(db, link.account_id);
  } catch (err) {
    throw unavailable(`Cod.City ban check failed: ${err.message}`);
  }
  return {
    linked: true,
    banned: banned === true,
    account_id: link.account_id
  };
}

function ageAnswer(adult, checkedAt) {
  return { adult: adult === true, checked_at: checkedAt || null };
}

// Account age record used by requireAdultAccess (accountHasAdultAccess).
// The browser adult-session cookie is not available on a server-to-server call.
async function ageForLink(db, linkId, hasAdultAccess) {
  const denied = ageAnswer(false, null);
  let link;
  try {
    link = await resolveLink(db, linkId);
  } catch (err) {
    return denied;
  }
  if (!link?.account_id || link.linked !== true) return denied;
  let adult = false;
  try {
    adult = typeof hasAdultAccess === 'function' && await hasAdultAccess(link.account_id) === true;
  } catch (err) {
    return denied;
  }
  if (!adult) return denied;
  try {
    const checked = await db.query(
      `SELECT verified_at
       FROM age_verifications
       WHERE account_id = $1
         AND status = 'approved'
         AND age_threshold >= 18
         AND verified_at IS NOT NULL
         AND (expires_at IS NULL OR expires_at > NOW())
       ORDER BY verified_at DESC
       LIMIT 1`,
      [link.account_id]
    );
    const raw = checked.rows[0]?.verified_at;
    const parsed = raw ? new Date(raw) : null;
    const checkedAt = parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null;
    return ageAnswer(true, checkedAt);
  } catch (err) {
    return ageAnswer(true, null);
  }
}

async function progress(db, linkId) {
  const id = linkOrThrow(linkId);
  const link = await loadLink(db, id);
  if (!link?.account_id || link.linked !== true) return { progress: null };
  return { progress: await progressStats(db, link.account_id) };
}

function accessDecision(role) {
  if (role !== 'owner' && role !== 'admin') return { allowed: false, role: null };
  return { allowed: true, role };
}

// omerta_app cannot read core.account_roles (RLS denies every row and the
// grants are revoked). Owner comes only from core.has_role('omerta', steam id,
// 'owner'), which follows the Omerta product mapping. Admin is players.is_admin
// on a live row. has_role(..., 'admin') is not used, because that counts
// core.accounts.is_staff. A thrown lookup denies access and does not fall
// through to is_admin.
async function lookupStaff(db, linkId) {
  const denied = { accountId: null, role: null };
  const id = linkOrThrow(linkId);
  const link = await db.query(
    `SELECT l.account_id,
            (l.linked_at IS NOT NULL AND l.unlinked_at IS NULL AND p.deleted_at IS NULL) AS linked,
            (p.is_admin IS TRUE AND p.deleted_at IS NULL) AS local_admin
     FROM codcity_links l
     JOIN players p ON p.steam_id = l.account_id
     WHERE l.link_id = $1`,
    [id]
  );
  const row = link.rows[0];
  if (!row?.account_id || row.linked !== true) return denied;
  const core = await withSavepoint(db, 'codcity_access_owner', () => db.query(
    `SELECT core.has_role('omerta', $1::text, 'owner') AS owner`,
    [row.account_id]
  ));
  if (core.rows[0]?.owner === true) return { accountId: row.account_id, role: 'owner' };
  if (row.local_admin === true) return { accountId: row.account_id, role: 'admin' };
  return { accountId: row.account_id, role: null };
}

async function codcityStaff(db, linkId) {
  try {
    return await lookupStaff(db, linkId);
  } catch (err) {
    console.warn(`Cod.City access role lookup failed closed: ${err.message}`);
    return { accountId: null, role: null };
  }
}

async function accessForLink(db, linkId) {
  try {
    return accessDecision((await codcityStaff(db, linkId)).role);
  } catch (err) {
    console.warn(`Cod.City access role lookup failed closed: ${err.message}`);
    return accessDecision(null);
  }
}

function canonicalIllicitId(value) {
  const id = String(value || '').trim().toLowerCase();
  return LINK_ID.test(id) ? id : null;
}

// core.accounts.illicit_id for a live Omerta link, and only when
// core.accounts.status is active. core.active_illicit_id is SECURITY DEFINER
// with an empty search_path. The call passes product 'omerta'; any other
// product returns null. omerta_app does not read core.accounts. Suspended,
// deleted, unknown, unlinked, and a missing mapping are the same null.
// A thrown lookup fails closed.
async function illicitForLink(db, linkId) {
  const denied = { illicit_id: null };
  try {
    const link = await resolveLink(db, linkId);
    if (!link?.account_id || link.linked !== true) return denied;
    return { illicit_id: canonicalIllicitId(await activeIllicitId(db, link.account_id)) };
  } catch (err) {
    console.warn(`Cod.City illicit id lookup failed closed: ${err.message}`);
    return denied;
  }
}

async function activeIllicitId(db, accountId) {
  const result = await withSavepoint(db, 'codcity_active_illicit', () => db.query(
    `SELECT core.active_illicit_id('omerta', $1::text)::text AS illicit_id`,
    [accountId]
  ));
  return result.rows[0]?.illicit_id || null;
}

// Path link only. Query, body, and any other request id are not read.
function readIllicitId(req, db) {
  return illicitForLink(db, req?.params?.link);
}

async function illicitId(db, accountId) {
  const result = await withSavepoint(db, 'codcity_illicit', () => db.query(
    `SELECT illicit_id::text AS illicit_id
     FROM core.product_accounts
     WHERE product = 'omerta' AND product_account_id = $1
     ORDER BY linked_at
     LIMIT 1`,
    [accountId]
  ));
  return result.rows[0]?.illicit_id || null;
}

function httpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  // Optional machine code for the Cod.City ban route. Other callers omit it,
  // and their routes still return { error } only.
  if (code) err.code = code;
  return err;
}

// Ban responses keep the existing error text. A code is added only for the
// stable lowercase codes set below. Postgres err.code values stay off the body.
function banErrorBody(err) {
  const status = Number(err?.statusCode) || 500;
  const body = { error: status >= 500 ? 'Could not record Cod.City ban' : err.message };
  if (typeof err?.code === 'string' && /^[a-z][a-z0-9_]*$/.test(err.code)) body.code = err.code;
  return body;
}

function eventId(value) {
  const id = String(value || '').trim().toLowerCase();
  if (!LINK_ID.test(id)) throw httpError(400, 'Invalid event_id');
  return id;
}

function optionalLink(value, name) {
  if (value === null || value === undefined || value === '') return null;
  const id = String(value).trim().toLowerCase();
  if (!LINK_ID.test(id)) throw httpError(400, `Invalid ${name}`);
  return id;
}

function requireObject(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'Invalid JSON body');
}

function boundedText(value, max, label) {
  if (typeof value !== 'string') throw httpError(400, `Invalid ${label}`);
  const text = value.trim();
  if (!text || text.length > max || text.includes('\u0000')) throw httpError(400, `Invalid ${label}`);
  return text;
}

function isCodcityStaff(role) {
  return role === 'owner' || role === 'admin';
}

// A stale or unknown link is not a 409. cod.city reads 409 as "recorded".
async function liveAccount(db, linkId) {
  const link = await resolveLink(db, linkId);
  if (!link?.account_id || link.linked !== true) return null;
  return link.account_id;
}

function configuredAuditServers(env = process.env) {
  const servers = new Set(['web']);
  for (const keyId of signingKeys(env).keys()) servers.add(keyId.split(':')[0]);
  return servers;
}

function auditChoice(value, allowed, max, label) {
  const text = boundedText(value, max, label);
  if (!allowed.has(text)) throw httpError(400, `Invalid ${label}`);
  return text;
}

function blankText(value) {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function auditTarget(value, allowEmpty) {
  if (blankText(value)) {
    if (allowEmpty) return '';
    throw httpError(400, 'Invalid audit target');
  }
  return boundedText(value, AUDIT_TARGET_MAX, 'audit target');
}

function auditServer(value, allowEmpty, env) {
  if (blankText(value)) {
    if (allowEmpty) return '';
    throw httpError(400, 'Invalid server');
  }
  const server = namedServer(value);
  if (!server || !configuredAuditServers(env).has(server)) throw httpError(400, 'Invalid server');
  return server;
}

async function recordBan(db, body) {
  requireObject(body);
  const id = eventId(body.event_id);
  const seen = await db.query('SELECT 1 FROM codcity_bans WHERE event_id = $1', [id]);
  if (seen.rows.length) return { ok: true, duplicate: true };
  const actorLink = optionalLink(body.actor_link_id, 'actor_link_id');
  const targetLink = optionalLink(body.target_link_id, 'target_link_id');
  if (!targetLink) throw httpError(400, 'Invalid target_link_id');
  const server = namedServer(body.server);
  if (!server) throw httpError(400, 'Invalid server');
  if (body.scope !== 'server' && body.scope !== 'all') throw httpError(400, 'Invalid ban scope');
  if (typeof body.reason_id !== 'string' || !REASON_ID.test(body.reason_id)) throw httpError(400, 'Invalid reason_id');
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason || reason.length > 160) throw httpError(400, 'Invalid ban reason');
  let duration = null;
  if (body.duration_seconds !== null) {
    duration = integer(body.duration_seconds, MAX_BAN_SECONDS);
    if (!duration) throw httpError(400, 'Invalid ban duration');
  }
  // lookupStaff throws on a database error. A missing link is a null actor, never 409.
  const actor = actorLink ? await lookupStaff(db, actorLink) : { accountId: null, role: null };
  if (duration === null && !isCodcityStaff(actor.role)) {
    throw httpError(403, 'A permanent Cod.City ban requires an owner or admin', 'permanent_requires_staff');
  }
  if (body.scope === 'all' && !isCodcityStaff(actor.role)) {
    throw httpError(403, 'A Cod.City ban for every server requires an owner or admin', 'all_scope_requires_staff');
  }
  let target;
  try {
    target = await lookupStaff(db, targetLink);
  } catch (err) {
    // Same has_role('omerta', account, 'owner') lookup as access-role. A failed
    // lookup must not fall open into a stored ban.
    console.warn(`Cod.City ban target role lookup failed closed: ${err.message}`);
    throw httpError(503, 'Could not verify the Cod.City ban target', 'target_lookup_failed');
  }
  if (!target.accountId) throw httpError(422, 'This Cod.City link is no longer active', 'stale_target');
  // The Illicit owner cannot be banned from Cod.City, even by an owner actor,
  // and for both server and all scopes. A null actor still hits this check.
  if (target.role === 'owner') {
    throw httpError(403, 'The Omerta owner cannot be banned', 'owner_target');
  }
  if (isCodcityStaff(target.role) && actor.role !== 'owner') {
    throw httpError(403, 'Only an owner can ban an owner or admin', 'protected_target');
  }
  const actorAccountId = actor.accountId;
  const targetAccountId = target.accountId;
  const actorIllicit = actorAccountId ? await illicitId(db, actorAccountId) : null;
  const targetIllicit = await illicitId(db, targetAccountId);
  const inserted = await db.query(
    `INSERT INTO codcity_bans (
       event_id, actor_account_id, actor_illicit_id, target_account_id, server, scope,
       reason_id, reason, duration_seconds, created_at, expires_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, now(),
       CASE WHEN $9::integer IS NULL THEN NULL ELSE now() + make_interval(secs => $9::integer) END
     )
     ON CONFLICT (event_id) DO NOTHING
     RETURNING event_id`,
    [id, actorAccountId, actorIllicit, targetAccountId, server, body.scope, body.reason_id, reason, duration]
  );
  if (!inserted.rows.length) return { ok: true, duplicate: true };
  await db.query(
    `SELECT core.audit('codcity', $1::uuid, 'ban', $2::uuid, $3::jsonb)`,
    [actorIllicit, targetIllicit, JSON.stringify({
      event_id: id,
      server,
      scope: body.scope,
      reason_id: body.reason_id,
      reason,
      duration_seconds: duration
    })]
  );
  return { ok: true, duplicate: false };
}

async function recordAuditEvent(db, body, options = {}) {
  requireObject(body);
  const id = eventId(body.event_id);
  const seen = await db.query('SELECT 1 FROM codcity_audit_events WHERE event_id = $1', [id]);
  if (seen.rows.length) return { ok: true, duplicate: true };
  const actorLink = optionalLink(body.actor_link_id, 'actor_link_id');
  const targetLink = optionalLink(body.target_link_id, 'target_link_id');
  const action = auditChoice(body.action, AUDIT_ACTIONS, AUDIT_ACTION_MAX, 'audit action');
  const result = auditChoice(body.result, AUDIT_RESULTS, AUDIT_RESULT_MAX, 'audit result');
  const denied = result === 'denied';
  const targetName = auditTarget(body.target, denied);
  const server = auditServer(body.server, denied, options.env || process.env);
  const actorAccountId = actorLink ? await liveAccount(db, actorLink) : null;
  const targetAccountId = targetLink ? await liveAccount(db, targetLink) : null;
  const actorIllicit = actorAccountId ? await illicitId(db, actorAccountId) : null;
  const targetIllicit = targetAccountId ? await illicitId(db, targetAccountId) : null;
  const inserted = await db.query(
    `INSERT INTO codcity_audit_events (
       event_id, actor_account_id, target_account_id, action, target, server, result, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (event_id) DO NOTHING
     RETURNING event_id`,
    [id, actorAccountId, targetAccountId, action, targetName, server, result]
  );
  if (!inserted.rows.length) return { ok: true, duplicate: true };
  await db.query(
    `SELECT core.audit('codcity', $1::uuid, $2, $3::uuid, $4::jsonb)`,
    [actorIllicit, action, targetIllicit, JSON.stringify({
      event_id: id,
      target: targetName,
      server,
      result
    })]
  );
  return { ok: true, duplicate: false };
}

module.exports = {
  REPORT_PATH,
  MAX_BODY_BYTES,
  DAILY_XP_CAP,
  MATCH_XP_CAP,
  XP_PER_SECOND,
  KILL_XP_TDM_FFA,
  KILL_XP_OTHER,
  HEADSHOT_XP,
  ROUND_XP,
  WIN_BONUS,
  LOSS_BONUS,
  TIMESTAMP_SKEW_SECONDS,
  NONCE_TTL_SECONDS,
  MAX_BAN_SECONDS,
  AUDIT_ACTION_MAX,
  AUDIT_TARGET_MAX,
  AUDIT_RESULT_MAX,
  signingKeys,
  signedPayload,
  authenticateReport,
  xpForPlayer,
  matchXpCap,
  recordMatchReport,
  resolveLink,
  eligibility,
  ageForLink,
  progress,
  codcityStaff,
  accessForLink,
  illicitForLink,
  readIllicitId,
  recordBan,
  recordAuditEvent,
  banErrorBody
};
