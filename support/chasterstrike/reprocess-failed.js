'use strict';

const { environmentFlag, positiveInteger } = require('./automation');

const DEFAULT_REPROCESS_SINCE = '2026-12-01T00:00:00.000Z';
const PARSER_FAILURE_SQL_PATTERN = '(EntityNotFound|IllegalPathOp|could not be parsed|MalformedMessage|parser failed)';

function normalizeSince(value) {
  const raw = String(value || DEFAULT_REPROCESS_SINCE).trim();
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : DEFAULT_REPROCESS_SINCE;
}

/**
 * Off-by-default, idempotent requeue of previously failed CS2 share codes.
 *
 * Guarantees against double-applying Chaster lock changes:
 * 1. Only selects share_codes with status = 'failed', analysis_id IS NULL, and
 *    reprocess_attempted_at IS NULL (each row can be requeued at most once).
 * 2. Excludes any share code whose account+steam_id already has a demo log
 *    keyed to that share_code_hash (or analysis_id).
 * 3. Only targets matches belonging to an active extension session
 *    (code.discovered_at >= session.created_at).
 * 4. Downstream persistAutomatedChasterStrikeAnalysis also deduplicates on
 *    (account_id, demo_sha256, player_steam_id) and shareCodeHash, and
 *    applyChasterStrikeResult atomically claims action_status = 'pending'.
 */
async function requeueFailedChasterStrikeShareCodes({
  pool,
  enabled = false,
  since = DEFAULT_REPROCESS_SINCE,
  limit = 50,
  dryRun = false,
  includeAllFailed = false
} = {}) {
  if (!enabled) {
    return { enabled: false, dryRun: Boolean(dryRun), requeued: 0, candidates: 0, ids: [] };
  }
  if (!pool || typeof pool.query !== 'function') {
    throw new Error('A Postgres pool is required to reprocess failed Chaster-Strike share codes.');
  }
  const sinceIso = normalizeSince(since);
  const maxRows = positiveInteger(limit, 50, 200);
  const errorClause = includeAllFailed
    ? ''
    : "AND COALESCE(code.last_error, '') ~* $3";
  const selectParams = includeAllFailed
    ? [sinceIso, maxRows]
    : [sinceIso, maxRows, PARSER_FAILURE_SQL_PATTERN];

  const candidatesResult = await pool.query(
    `SELECT code.id, code.account_id, code.share_code_hint, code.discovered_at, code.last_error
     FROM chasterstrike_share_codes code
     WHERE code.status = 'failed'
       AND code.analysis_id IS NULL
       AND code.reprocess_attempted_at IS NULL
       AND code.discovered_at >= $1
       ${errorClause}
       AND EXISTS (
         SELECT 1
         FROM chasterstrike_extension_sessions session
         LEFT JOIN auth_identities identity
           ON identity.provider = 'chaster' AND identity.provider_user_id = session.chaster_user_id
         WHERE session.status = 'active'
           AND session.deleted_at IS NULL
           AND session.lock_id IS NOT NULL
           AND COALESCE(session.account_id, identity.account_id) = code.account_id
           AND code.discovered_at >= session.created_at
       )
       AND NOT EXISTS (
         SELECT 1
         FROM chasterstrike_demo_logs log
         WHERE log.account_id = code.account_id
           AND log.player_steam_id = code.steam_id
           AND (
             log.id = code.analysis_id
             OR log.stats->'automation'->>'shareCodeHash' = code.share_code_hash
           )
       )
     ORDER BY code.discovered_at ASC
     LIMIT $2`,
    selectParams
  );

  const candidates = Array.isArray(candidatesResult?.rows) ? candidatesResult.rows : [];
  const candidateIds = candidates.map(row => row.id).filter(Boolean);
  if (dryRun || !candidateIds.length) {
    return {
      enabled: true,
      dryRun: Boolean(dryRun),
      requeued: 0,
      candidates: candidateIds.length,
      ids: candidateIds
    };
  }

  const updatedResult = await pool.query(
    `UPDATE chasterstrike_share_codes code
     SET status = 'queued',
         attempts = 0,
         next_attempt_at = NULL,
         last_error = NULL,
         reprocess_attempted_at = NOW(),
         updated_at = NOW()
     WHERE code.id = ANY($1::text[])
       AND code.status = 'failed'
       AND code.analysis_id IS NULL
       AND code.reprocess_attempted_at IS NULL
     RETURNING code.id`,
    [candidateIds]
  );

  const requeuedIds = (updatedResult?.rows || []).map(row => row.id).filter(Boolean);
  return {
    enabled: true,
    dryRun: false,
    requeued: requeuedIds.length,
    candidates: candidateIds.length,
    ids: requeuedIds
  };
}

function reprocessConfigFromEnv(env = process.env) {
  return {
    enabled: environmentFlag(env.CHASTER_STRIKE_REPROCESS_FAILED, false),
    dryRun: environmentFlag(env.CHASTER_STRIKE_REPROCESS_FAILED_DRY_RUN, false),
    since: normalizeSince(env.CHASTER_STRIKE_REPROCESS_FAILED_SINCE),
    limit: positiveInteger(env.CHASTER_STRIKE_REPROCESS_FAILED_LIMIT, 50, 200),
    includeAllFailed: environmentFlag(env.CHASTER_STRIKE_REPROCESS_FAILED_ALL, false)
  };
}

async function runCli(argv = process.argv.slice(2)) {
  const apply = argv.includes('--apply');
  const dryRun = argv.includes('--dry-run') || !apply;
  const includeAllFailed = argv.includes('--all-failed');
  const readFlag = name => {
    const idx = argv.indexOf(name);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };
  const since = readFlag('--since') || process.env.CHASTER_STRIKE_REPROCESS_FAILED_SINCE || DEFAULT_REPROCESS_SINCE;
  const limit = positiveInteger(readFlag('--limit') || process.env.CHASTER_STRIKE_REPROCESS_FAILED_LIMIT, 50, 200);
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required.');
    process.exit(1);
  }
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const summary = await requeueFailedChasterStrikeShareCodes({
      pool,
      enabled: true,
      since,
      limit,
      dryRun,
      includeAllFailed
    });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  runCli().catch(error => {
    console.error(error?.message || error);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_REPROCESS_SINCE,
  PARSER_FAILURE_SQL_PATTERN,
  normalizeSince,
  reprocessConfigFromEnv,
  requeueFailedChasterStrikeShareCodes
};
