'use strict';

const crypto = require('node:crypto');
const { toSteamId64, steamAliases, STEAM64_RE } = require('./steamid');
const { normalizeRules, defaultRules, scoreClassicEvent, classicAutoPenaltiesEnabled, classicPenaltyCaps, rulesAreAsStrict, seedClassicSession } = require('./rules');

const GAMES = new Set(['css', 'cs16']);
const EVENT_TYPES = new Set([
  'round_start', 'round_end', 'player_death', 'bomb_planted', 'bomb_defused',
  'bomb_exploded', 'hostage_rescued', 'team_change', 'round_mvp'
]);
const EVENT_ID_RE = /^[A-Za-z0-9_.:-]{8,80}$/;
const PENALTY_CAP_DISPOSITIONS = new Set(['pending_apply', 'applying', 'applied', 'apply_unknown']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const STEAM_EXPR = `COALESCE(ai.provider_user_id, CASE WHEN s.account_id ~ '^[0-9]{17}$' THEN s.account_id END)`;
const ACTIVE_SQL = `s.status IN ('created', 'active')
  AND (s.chaster_required = true OR s.ends_at IS NULL OR s.ends_at > NOW())`;

function fail(status, message) {
  const error = new Error(message);
  error.statusCode = status;
  return error;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function isUnknownChasterOutcome(error) {
  const name = String(error?.name || '');
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  if (error?.timeout === true) return true;
  const code = String(error?.code || '');
  if (['ETIMEDOUT', 'ECONNRESET', 'ECONNABORTED', 'ABORT_ERR'].includes(code)) return true;
  return /timeout|timed out|aborted|socket hang up/i.test(String(error?.message || ''));
}

function chasterTokenUnavailable(error) {
  return /not linked|authorization expired|authorization refresh failed|actions are unavailable/i.test(String(error?.message || ''));
}

function tokensMatch(suppliedHash, storedHash) {
  const supplied = Buffer.from(String(suppliedHash || ''));
  const stored = Buffer.from(String(storedHash || ''));
  return supplied.length === stored.length && supplied.length > 0 && crypto.timingSafeEqual(supplied, stored);
}

function cleanLabel(value) {
  const label = String(value || '').replace(/[^\w .'-]/g, '').trim().slice(0, 40);
  return label || 'Counter-Strike server';
}

function publicServer(row) {
  if (!row) return null;
  return {
    id: row.id,
    gameId: row.game_id,
    label: row.label,
    verified: row.verified === true,
    createdAt: row.created_at || null
  };
}

function publicJudgement(row) {
  return {
    id: row.id,
    gameId: row.game_id,
    kind: row.kind,
    seconds: Number(row.seconds) || 0,
    disposition: row.disposition,
    label: row.label || '',
    createdAt: row.created_at || null
  };
}

function sessionActive(session, now) {
  if (!session || !['created', 'active'].includes(session.status)) return false;
  if (session.chaster_required === true || session.chaster_required === undefined) return true;
  if (!session.ends_at) return true;
  return new Date(session.ends_at).getTime() > now;
}

function createPgStore(pool) {
  return {
    async countServers(accountId) {
      const result = await pool.query('SELECT COUNT(*)::int AS total FROM chasterstrike.locked_launch_servers WHERE account_id = $1', [accountId]);
      return Number(result.rows[0]?.total) || 0;
    },
    async insertServer(row) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`classic-cs-servers:${row.account_id}`]);
        const count = await client.query(
          'SELECT COUNT(*)::int AS total FROM chasterstrike.locked_launch_servers WHERE account_id = $1',
          [row.account_id]
        );
        if (Number(count.rows[0]?.total) >= 5) throw fail(409, 'This account already has five Counter-Strike servers');
        await client.query(
          `INSERT INTO chasterstrike.locked_launch_servers (id, account_id, game_id, label, token_hash)
           VALUES ($1, $2, $3, $4, $5)`,
          [row.id, row.account_id, row.game_id, row.label, row.token_hash]
        );
        await client.query('COMMIT');
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        if (error.statusCode) throw error;
        if (/classic counter-strike server cap/i.test(String(error.message || ''))) {
          throw fail(409, 'This account already has five Counter-Strike servers');
        }
        throw error;
      } finally {
        client.release();
      }
    },
    async serversForAccount(accountId) {
      const result = await pool.query(
        `SELECT id, game_id, label, verified, created_at
         FROM chasterstrike.locked_launch_servers WHERE account_id = $1 ORDER BY created_at DESC LIMIT 20`,
        [accountId]
      );
      return result.rows;
    },
    async setVerified(id, verified, by) {
      const result = await pool.query(
        `UPDATE chasterstrike.locked_launch_servers
         SET verified = $2, verified_by = $3, verified_at = CASE WHEN $2 THEN NOW() ELSE NULL END
         WHERE id = $1
         RETURNING id, game_id, label, verified, created_at`,
        [id, verified === true, by || null]
      );
      return result.rows[0] || null;
    },
    async serverByTokenHash(tokenHash) {
      const result = await pool.query(
        `SELECT id, account_id, game_id, label, token_hash, verified, verified_by
         FROM chasterstrike.locked_launch_servers WHERE token_hash = $1 LIMIT 1`,
        [tokenHash]
      );
      return result.rows[0] || null;
    },
    async sessionByTokenHash(tokenHash) {
      const result = await pool.query(
        `SELECT s.id, s.account_id, s.game_id, s.status, s.chaster_lock_id, s.chaster_required, s.ends_at, s.bridge_token_hash,
                s.classic_rules, s.classic_keyholder_id,
                ${STEAM_EXPR} AS steam_id
         FROM public.locked_launch_sessions s
         LEFT JOIN LATERAL (
           SELECT provider_user_id FROM public.auth_identities
           WHERE account_id = s.account_id AND provider = 'steam'
           ORDER BY last_login_at DESC NULLS LAST LIMIT 1
         ) ai ON true
         WHERE s.bridge_token_hash = $1 AND s.game_id IN ('css', 'cs16')
         LIMIT 1`,
        [tokenHash]
      );
      return result.rows[0] || null;
    },
    async saveRules(accountId, gameId, config) {
      await pool.query(
        `INSERT INTO chasterstrike.locked_launch_rules (account_id, game_id, config)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (account_id, game_id) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()`,
        [accountId, gameId, JSON.stringify(config)]
      );
    },
    async rulesFor(accountId, gameId) {
      const result = await pool.query(
        'SELECT config FROM chasterstrike.locked_launch_rules WHERE account_id = $1 AND game_id = $2 LIMIT 1',
        [accountId, gameId]
      );
      return result.rows[0]?.config || null;
    },
    async sessionForAccount(sessionId, accountId) {
      const result = await pool.query(
        `SELECT id, account_id, game_id, status, chaster_lock_id, chaster_required, ends_at, classic_rules, classic_keyholder_id
         FROM public.locked_launch_sessions WHERE id = $1 AND account_id = $2 LIMIT 1`,
        [sessionId, accountId]
      );
      return result.rows[0] || null;
    },
    async sessionById(id) {
      const result = await pool.query(
        `SELECT id, account_id, game_id, status, chaster_lock_id, chaster_required, ends_at, classic_rules, classic_keyholder_id
         FROM public.locked_launch_sessions WHERE id = $1 LIMIT 1`,
        [id]
      );
      return result.rows[0] || null;
    },
    async classicSessions(accountId, gameId) {
      const result = await pool.query(
        `SELECT id, account_id, game_id, status, chaster_lock_id, chaster_required, ends_at, classic_rules, classic_keyholder_id
         FROM public.locked_launch_sessions
         WHERE account_id = $1 AND game_id = $2
         ORDER BY created_at DESC
         LIMIT 20`,
        [accountId, gameId]
      );
      return result.rows;
    },
    async snapshotSessionRules(sessionId, rules) {
      await pool.query(
        `UPDATE public.locked_launch_sessions
         SET classic_rules = $2::jsonb
         WHERE id = $1 AND classic_rules IS NULL`,
        [sessionId, JSON.stringify(rules)]
      );
    },
    async setSessionRules(sessionId, rules, previous) {
      const result = await pool.query(
        `UPDATE public.locked_launch_sessions
         SET classic_rules = $2::jsonb
         WHERE id = $1 AND classic_rules IS NOT DISTINCT FROM $3::jsonb
         RETURNING id`,
        [sessionId, JSON.stringify(rules), previous == null ? null : JSON.stringify(normalizeRules(previous))]
      );
      return result.rows[0] || null;
    },
    async lockedLaunchConfig(accountId, gameId) {
      const result = await pool.query(
        `SELECT chaster_lock_id, chaster_required
         FROM public.locked_launch_configs
         WHERE account_id = $1 AND game_id = $2
         LIMIT 1`,
        [accountId, gameId]
      );
      return result.rows[0] || null;
    },
    async latestLockSession(accountId, gameId, lockId) {
      if (!lockId) return null;
      const result = await pool.query(
        `SELECT id, account_id, game_id, status, chaster_lock_id, classic_rules, classic_keyholder_id
         FROM public.locked_launch_sessions
         WHERE account_id = $1 AND game_id = $2 AND chaster_lock_id = $3
           AND classic_rules IS NOT NULL
         ORDER BY created_at DESC
         LIMIT 1`,
        [accountId, gameId, lockId]
      );
      return result.rows[0] || null;
    },
    async heldSessions(keyholderId, gameId) {
      if (!keyholderId) return [];
      const result = await pool.query(
        `SELECT id, game_id, status, chaster_lock_id, classic_rules
         FROM public.locked_launch_sessions
         WHERE game_id = $2 AND classic_keyholder_id = $1
           AND status IN ('created', 'active')
         ORDER BY created_at DESC
         LIMIT 20`,
        [keyholderId, gameId]
      );
      return result.rows;
    },
    async latestKeyholderSession(accountId, keyholderId) {
      const result = keyholderId
        ? await pool.query(
          `SELECT id, account_id, game_id, status, chaster_lock_id, classic_rules, classic_keyholder_id
           FROM public.locked_launch_sessions
           WHERE account_id = $1 AND classic_keyholder_id = $2
             AND classic_rules IS NOT NULL
           ORDER BY created_at DESC
           LIMIT 1`,
          [accountId, keyholderId]
        )
        : await pool.query(
          `SELECT id, account_id, game_id, status, chaster_lock_id, classic_rules, classic_keyholder_id
           FROM public.locked_launch_sessions
           WHERE account_id = $1 AND classic_keyholder_id IS NOT NULL
             AND classic_rules IS NOT NULL
           ORDER BY created_at DESC
           LIMIT 1`,
          [accountId]
        );
      return result.rows[0] || null;
    },
    async rememberKeyholder(sessionId, keyholderId) {
      await pool.query(
        `UPDATE public.locked_launch_sessions
         SET classic_keyholder_id = $2
         WHERE id = $1 AND classic_keyholder_id IS NULL`,
        [sessionId, keyholderId]
      );
    },
    async serverById(id) {
      const result = await pool.query(
        'SELECT id, account_id, game_id, label, verified, verified_by FROM chasterstrike.locked_launch_servers WHERE id = $1 LIMIT 1',
        [id]
      );
      return result.rows[0] || null;
    },
    async accountWearsServer(accountId, serverId) {
      const result = await pool.query(
        `SELECT 1 FROM chasterstrike.locked_launch_optins o
         JOIN public.locked_launch_sessions s ON s.id = o.session_id
         WHERE o.server_id = $2 AND s.account_id = $1
         LIMIT 1`,
        [accountId, serverId]
      );
      return Boolean(result.rows[0]);
    },
    async upsertOptIn(sessionId, serverId) {
      await pool.query(
        `INSERT INTO chasterstrike.locked_launch_optins (session_id, server_id)
         VALUES ($1, $2)
         ON CONFLICT (session_id) DO UPDATE SET server_id = EXCLUDED.server_id, created_at = NOW()`,
        [sessionId, serverId]
      );
    },
    async optedPlayers(serverId, gameId) {
      const result = await pool.query(
        `SELECT s.id, s.account_id, s.game_id, s.status, s.chaster_lock_id, s.chaster_required, s.ends_at,
                s.classic_rules, s.classic_keyholder_id,
                ${STEAM_EXPR} AS steam_id
         FROM chasterstrike.locked_launch_optins o
         JOIN public.locked_launch_sessions s ON s.id = o.session_id
         LEFT JOIN LATERAL (
           SELECT provider_user_id FROM public.auth_identities
           WHERE account_id = s.account_id AND provider = 'steam'
           ORDER BY last_login_at DESC NULLS LAST LIMIT 1
         ) ai ON true
         WHERE o.server_id = $1 AND s.game_id = $2 AND ${ACTIVE_SQL}
         LIMIT 32`,
        [serverId, gameId]
      );
      return result.rows;
    },
    async insertJudgement(row) {
      const result = await pool.query(
        `INSERT INTO chasterstrike.locked_launch_judgements (
           id, session_id, event_key, game_id, steam_id, kind, seconds, disposition,
           server_id, server_verified, keyholder_chaster_id, label, detail
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
         ON CONFLICT (session_id, event_key) DO NOTHING
         RETURNING id`,
        [
          row.id, row.session_id, row.event_key, row.game_id, row.steam_id, row.kind, row.seconds,
          row.disposition, row.server_id, row.server_verified === true, row.keyholder_chaster_id || null,
          row.label, JSON.stringify(row.detail || {})
        ]
      );
      return result.rows[0]?.id || null;
    },
    async markJudgement(id, disposition, actionError) {
      const result = await pool.query(
        `UPDATE chasterstrike.locked_launch_judgements
         SET disposition = $2, action_error = $3, decided_at = NOW()
         WHERE id = $1 AND disposition = 'applying'
         RETURNING id`,
        [id, disposition, actionError || null]
      );
      return result.rows[0] || null;
    },
    async addedPenaltySecondsForAccount(accountId, sinceIso) {
      const result = await pool.query(
        `SELECT COALESCE(SUM(j.seconds), 0)::int AS total
         FROM chasterstrike.locked_launch_judgements j
         JOIN public.locked_launch_sessions s ON s.id = j.session_id
         WHERE s.account_id = $1
           AND j.seconds > 0
           AND j.disposition IN ('pending_apply', 'applying', 'applied', 'apply_unknown')
           AND j.created_at >= $2`,
        [accountId, sinceIso]
      );
      return Number(result.rows[0]?.total) || 0;
    },
    async addedPenaltySecondsForSession(sessionId) {
      const result = await pool.query(
        `SELECT COALESCE(SUM(seconds), 0)::int AS total
         FROM chasterstrike.locked_launch_judgements
         WHERE session_id = $1
           AND seconds > 0
           AND disposition IN ('pending_apply', 'applying', 'applied', 'apply_unknown')`,
        [sessionId]
      );
      return Number(result.rows[0]?.total) || 0;
    },
    async insertCappedPenalty(row, limits) {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '5s'");
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('classic-cap:' || $1))`, [limits.accountId]);
        const hour = await client.query(
          `SELECT COALESCE(SUM(j.seconds), 0)::int AS total
           FROM chasterstrike.locked_launch_judgements j
           JOIN public.locked_launch_sessions s ON s.id = j.session_id
           WHERE s.account_id = $1
             AND j.seconds > 0
             AND j.disposition IN ('pending_apply', 'applying', 'applied', 'apply_unknown')
             AND j.created_at >= $2`,
          [limits.accountId, limits.sinceIso]
        );
        const session = await client.query(
          `SELECT COALESCE(SUM(seconds), 0)::int AS total
           FROM chasterstrike.locked_launch_judgements
           WHERE session_id = $1
             AND seconds > 0
             AND disposition IN ('pending_apply', 'applying', 'applied', 'apply_unknown')`,
          [row.session_id]
        );
        const seconds = Number(row.seconds) || 0;
        const hourUsed = Number(hour.rows[0]?.total) || 0;
        const sessionUsed = Number(session.rows[0]?.total) || 0;
        const fits = hourUsed + seconds <= Number(limits.hourSeconds)
          && sessionUsed + seconds <= Number(limits.sessionSeconds);
        const disposition = fits ? 'pending_apply' : 'pending_approval';
        const inserted = await client.query(
          `INSERT INTO chasterstrike.locked_launch_judgements (
             id, session_id, event_key, game_id, steam_id, kind, seconds, disposition,
             server_id, server_verified, keyholder_chaster_id, label, detail, created_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)
           ON CONFLICT (session_id, event_key) DO NOTHING
           RETURNING id, disposition`,
          [
            row.id, row.session_id, row.event_key, row.game_id, row.steam_id, row.kind, seconds,
            disposition, row.server_id, row.server_verified === true, row.keyholder_chaster_id || null,
            row.label, JSON.stringify(row.detail || {}), row.created_at
          ]
        );
        await client.query('COMMIT');
        const placed = inserted.rows[0];
        return placed ? { id: placed.id, disposition: placed.disposition } : null;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          broken = true;
          client.release(rollbackError);
        }
        throw error;
      } finally {
        if (!broken) client.release();
      }
    },
    async claimPendingApply(id) {
      const result = await pool.query(
        `UPDATE chasterstrike.locked_launch_judgements
         SET disposition = 'applying', decided_at = NOW()
         WHERE id = $1 AND disposition = 'pending_apply'
         RETURNING id`,
        [id]
      );
      return result.rows[0] || null;
    },
    async claimJudgement(id, accountId) {
      const result = await pool.query(
        `UPDATE chasterstrike.locked_launch_judgements j
         SET disposition = 'applying', decided_at = NOW()
         FROM public.locked_launch_sessions s
         WHERE j.id = $1 AND j.session_id = s.id AND s.account_id = $2
           AND j.seconds > 0
           AND j.disposition = 'pending_approval'
         RETURNING j.id, j.seconds, j.label, s.account_id, s.chaster_lock_id`,
        [id, accountId]
      );
      return result.rows[0] || null;
    },
    async rejectJudgement(id, accountId) {
      const result = await pool.query(
        `UPDATE chasterstrike.locked_launch_judgements j
         SET disposition = 'rejected', action_error = NULL, decided_at = NOW()
         FROM public.locked_launch_sessions s
         WHERE j.id = $1 AND j.session_id = s.id AND s.account_id = $2
           AND j.disposition = 'pending_approval'
         RETURNING j.id`,
        [id, accountId]
      );
      return result.rows[0] || null;
    },
    async judgementForAccount(id, accountId) {
      const result = await pool.query(
        `SELECT j.id, j.session_id, j.game_id, j.kind, j.seconds, j.disposition, j.label, j.created_at,
                s.account_id, s.chaster_lock_id
         FROM chasterstrike.locked_launch_judgements j
         JOIN public.locked_launch_sessions s ON s.id = j.session_id
         WHERE j.id = $1 AND s.account_id = $2
         LIMIT 1`,
        [id, accountId]
      );
      return result.rows[0] || null;
    },
    async judgementById(id) {
      const result = await pool.query(
        `SELECT j.id, j.session_id, j.game_id, j.kind, j.seconds, j.disposition, j.label, j.keyholder_chaster_id,
                s.account_id, s.chaster_lock_id
         FROM chasterstrike.locked_launch_judgements j
         JOIN public.locked_launch_sessions s ON s.id = j.session_id
         WHERE j.id = $1
         LIMIT 1`,
        [id]
      );
      return result.rows[0] || null;
    },
    async claimRelief(id, lockId) {
      const result = await pool.query(
        `UPDATE chasterstrike.locked_launch_judgements j
         SET disposition = 'applying', decided_at = NOW()
         FROM public.locked_launch_sessions s
         WHERE j.id = $1 AND j.session_id = s.id
           AND s.chaster_lock_id = $2
           AND j.seconds < 0
           AND j.disposition = 'pending_approval'
         RETURNING j.id, j.seconds, j.label, s.account_id, s.chaster_lock_id`,
        [id, lockId]
      );
      return result.rows[0] || null;
    },
    async rejectRelief(id) {
      const result = await pool.query(
        `UPDATE chasterstrike.locked_launch_judgements
         SET disposition = 'rejected', action_error = NULL, decided_at = NOW()
         WHERE id = $1 AND seconds < 0 AND disposition = 'pending_approval'
         RETURNING id`,
        [id]
      );
      return result.rows[0] || null;
    },
    async recordUnverifiedRelief(id) {
      const result = await pool.query(
        `UPDATE chasterstrike.locked_launch_judgements
         SET disposition = 'recorded', action_error = 'keyholder_unverified', decided_at = NOW()
         WHERE id = $1 AND seconds < 0 AND disposition = 'pending_approval'
         RETURNING id`,
        [id]
      );
      return result.rows[0] || null;
    },
    async sweepStaleApplying() {
      await pool.query(
        `UPDATE chasterstrike.locked_launch_judgements
         SET disposition = 'apply_unknown', action_error = 'apply_timeout'
         WHERE disposition = 'applying'
           AND decided_at < NOW() - INTERVAL '5 minutes'`
      );
    },
    async pendingForAccount(accountId, gameId, keyholderChasterId) {
      const result = await pool.query(
        `SELECT j.id, j.game_id, j.kind, j.seconds, j.disposition, j.label, j.created_at
         FROM chasterstrike.locked_launch_judgements j
         JOIN public.locked_launch_sessions s ON s.id = j.session_id
         WHERE j.game_id = $2 AND j.disposition = 'pending_approval'
           AND (
             (s.account_id = $1 AND (j.kind <> 'relief' OR j.keyholder_chaster_id IS NULL))
             OR ($3::text IS NOT NULL AND j.kind = 'relief' AND j.keyholder_chaster_id = $3)
           )
         ORDER BY j.created_at DESC LIMIT 20`,
        [accountId, gameId, keyholderChasterId || null]
      );
      return result.rows;
    }
  };
}

function penaltySeconds(rows, { accountId, sessionId, since, sessions = [] } = {}) {
  const sinceMs = since ? Date.parse(since) : null;
  return rows.reduce((sum, row) => {
    if (!(Number(row.seconds) > 0) || !PENALTY_CAP_DISPOSITIONS.has(row.disposition)) return sum;
    if (sessionId && row.session_id !== sessionId) return sum;
    if (accountId) {
      const owner = sessions.find(item => item.id === row.session_id);
      if (owner?.account_id !== accountId) return sum;
    }
    if (Number.isFinite(sinceMs)) {
      const at = Date.parse(row.created_at || '');
      if (Number.isFinite(at) && at < sinceMs) return sum;
    }
    return sum + Number(row.seconds);
  }, 0);
}

function newestSnapshot(rows) {
  const indexed = rows.map((row, index) => ({ row, index }));
  indexed.sort((a, b) => {
    const time = String(a.row.created_at || '').localeCompare(String(b.row.created_at || ''));
    return time || a.index - b.index;
  });
  return indexed.at(-1)?.row || null;
}

async function loadNextSessionSnapshot(store, accountId, gameId, options = {}) {
  const lockId = options.lockId || null;
  const keyholderId = options.keyholderId || null;
  const unverified = options.keyholderUnverified === true;
  const sameLock = lockId && typeof store.latestLockSession === 'function'
    ? await store.latestLockSession(accountId, gameId, lockId)
    : null;
  const sameLockRules = sameLock?.classic_rules && typeof sameLock.classic_rules === 'object' ? sameLock : null;
  if (!keyholderId && !unverified) {
    if (sameLockRules) return seedClassicSession({ sameLock: sameLockRules, keyholderId: null });
    const accountRules = typeof store.rulesFor === 'function' ? await store.rulesFor(accountId, gameId) : null;
    return seedClassicSession({ accountRules, keyholderId: null });
  }
  if (sameLockRules?.classic_keyholder_id && !unverified) {
    return seedClassicSession({ sameLock: sameLockRules, keyholderId });
  }
  if (keyholderId && typeof store.latestKeyholderSession === 'function') {
    const sameKeyholder = await store.latestKeyholderSession(accountId, keyholderId);
    if (sameKeyholder?.classic_rules) return seedClassicSession({ sameKeyholder, keyholderId });
  }
  if (unverified && typeof store.latestKeyholderSession === 'function') {
    const anyHeld = await store.latestKeyholderSession(accountId, null);
    if (anyHeld?.classic_rules) {
      return seedClassicSession({ sameKeyholder: anyHeld, keyholderId: anyHeld.classic_keyholder_id });
    }
  }
  if (sameLockRules) return seedClassicSession({ sameLock: sameLockRules, keyholderId });
  if (unverified && typeof store.latestKeyholderSession !== 'function') {
    throw fail(503, 'Chaster could not be reached, so these rules were not changed');
  }
  const accountRules = typeof store.rulesFor === 'function' ? await store.rulesFor(accountId, gameId) : null;
  return seedClassicSession({ accountRules, keyholderId });
}

function createMemoryStore() {
  const servers = [];
  const rules = new Map();
  const sessions = [];
  const optins = new Map();
  const judgements = [];
  const configs = new Map();
  const capTails = new Map();
  async function withCapLock(accountId, fn) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const prev = capTails.get(accountId) || Promise.resolve();
    capTails.set(accountId, prev.then(() => gate, () => gate));
    await prev.then(() => {}, () => {});
    try {
      return await fn();
    } finally {
      release();
    }
  }
  return {
    servers, rules, sessions, optins, judgements,
    async countServers(accountId) { return servers.filter(row => row.account_id === accountId).length; },
    async insertServer(row) {
      if (servers.filter(item => item.account_id === row.account_id).length >= 5) {
        throw fail(409, 'This account already has five Counter-Strike servers');
      }
      servers.push({ ...row, verified: false, verified_at: null, created_at: new Date().toISOString() });
    },
    async serversForAccount(accountId) { return servers.filter(row => row.account_id === accountId); },
    async setVerified(id, verified, by) {
      const row = servers.find(item => item.id === id);
      if (!row) return null;
      row.verified = verified === true;
      row.verified_by = by || null;
      return row;
    },
    async serverByTokenHash(tokenHash) { return servers.find(row => row.token_hash === tokenHash) || null; },
    async sessionByTokenHash(tokenHash) { return sessions.find(row => row.bridge_token_hash === tokenHash) || null; },
    async saveRules(accountId, gameId, config) { rules.set(`${accountId}:${gameId}`, config); },
    async rulesFor(accountId, gameId) { return rules.get(`${accountId}:${gameId}`) || null; },
    async sessionForAccount(sessionId, accountId) {
      return sessions.find(row => row.id === sessionId && row.account_id === accountId) || null;
    },
    async sessionById(id) { return sessions.find(row => row.id === id) || null; },
    async classicSessions(accountId, gameId) {
      return sessions.filter(row => row.account_id === accountId && row.game_id === gameId);
    },
    async snapshotSessionRules(sessionId, rules) {
      const row = sessions.find(item => item.id === sessionId);
      if (row && !row.classic_rules) row.classic_rules = rules;
    },
    async setSessionRules(sessionId, rules, previous) {
      const row = sessions.find(item => item.id === sessionId);
      if (!row) return null;
      const current = row.classic_rules == null ? null : JSON.stringify(normalizeRules(row.classic_rules));
      const expected = previous == null ? null : JSON.stringify(normalizeRules(previous));
      if (current !== expected) return null;
      row.classic_rules = rules;
      return { id: row.id };
    },
    async lockedLaunchConfig(accountId, gameId) {
      return configs.get(`${accountId}:${gameId}`) || null;
    },
    async setLockedLaunchConfig(accountId, gameId, config) {
      configs.set(`${accountId}:${gameId}`, config || null);
    },
    async latestLockSession(accountId, gameId, lockId) {
      if (!lockId) return null;
      return newestSnapshot(sessions.filter(row => row.account_id === accountId && row.game_id === gameId && row.chaster_lock_id === lockId && row.classic_rules));
    },
    async latestKeyholderSession(accountId, keyholderId) {
      return newestSnapshot(sessions.filter(row => {
        if (row.account_id !== accountId || !row.classic_rules || !row.classic_keyholder_id) return false;
        return keyholderId ? row.classic_keyholder_id === keyholderId : true;
      }));
    },
    async heldSessions(keyholderId, gameId) {
      if (!keyholderId) return [];
      return sessions.filter(row => row.game_id === gameId && row.classic_keyholder_id === keyholderId && ['created', 'active'].includes(row.status));
    },
    async rememberKeyholder(sessionId, keyholderId) {
      const row = sessions.find(item => item.id === sessionId);
      if (row && !row.classic_keyholder_id) row.classic_keyholder_id = keyholderId;
    },
    async serverById(id) { return servers.find(row => row.id === id) || null; },
    async accountWearsServer(accountId, serverId) {
      for (const [sessionId, opted] of optins) {
        if (opted !== serverId) continue;
        const session = sessions.find(row => row.id === sessionId);
        if (session?.account_id === accountId) return true;
      }
      return false;
    },
    async upsertOptIn(sessionId, serverId) { optins.set(sessionId, serverId); },
    async optedPlayers(serverId, gameId) {
      return sessions.filter(row => row.game_id === gameId && optins.get(row.id) === serverId).slice(0, 32);
    },
    async insertJudgement(row) {
      if (judgements.some(item => item.session_id === row.session_id && item.event_key === row.event_key)) return null;
      judgements.push({ ...row, created_at: row.created_at || new Date().toISOString() });
      return row.id;
    },
    async addedPenaltySecondsForAccount(accountId, sinceIso) {
      return penaltySeconds(judgements, { accountId, since: sinceIso, sessions });
    },
    async addedPenaltySecondsForSession(sessionId) {
      return penaltySeconds(judgements, { sessionId });
    },
    async insertCappedPenalty(row, limits) {
      return withCapLock(limits.accountId, async () => {
        if (judgements.some(item => item.session_id === row.session_id && item.event_key === row.event_key)) return null;
        const seconds = Number(row.seconds) || 0;
        const hourUsed = penaltySeconds(judgements, { accountId: limits.accountId, since: limits.sinceIso, sessions });
        const sessionUsed = penaltySeconds(judgements, { sessionId: row.session_id });
        const fits = hourUsed + seconds <= Number(limits.hourSeconds)
          && sessionUsed + seconds <= Number(limits.sessionSeconds);
        const disposition = fits ? 'pending_apply' : 'pending_approval';
        await Promise.resolve(); // same-account callers interleave here unless the lock is held
        if (judgements.some(item => item.session_id === row.session_id && item.event_key === row.event_key)) return null;
        judgements.push({ ...row, seconds, disposition, created_at: row.created_at || new Date().toISOString() });
        return { id: row.id, disposition };
      });
    },
    async markJudgement(id, disposition, actionError) {
      const row = judgements.find(item => item.id === id && item.disposition === 'applying');
      if (!row) return null;
      row.disposition = disposition;
      row.action_error = actionError || null;
      return { id: row.id };
    },
    async claimPendingApply(id) {
      const row = judgements.find(item => item.id === id && item.disposition === 'pending_apply');
      if (!row) return null;
      row.disposition = 'applying';
      row.decided_at = new Date().toISOString();
      return { id: row.id };
    },
    async claimJudgement(id, accountId) {
      const row = judgements.find(item => item.id === id);
      const session = sessions.find(item => item.id === row?.session_id && item.account_id === accountId);
      if (!row || !session || Number(row.seconds) <= 0 || row.disposition !== 'pending_approval') return null;
      row.disposition = 'applying';
      row.decided_at = new Date().toISOString();
      return { ...row, account_id: session.account_id, chaster_lock_id: session.chaster_lock_id };
    },
    async rejectJudgement(id, accountId) {
      const row = judgements.find(item => item.id === id && item.disposition === 'pending_approval');
      const session = sessions.find(item => item.id === row?.session_id && item.account_id === accountId);
      if (!row || !session) return null;
      row.disposition = 'rejected';
      row.action_error = null;
      return { id: row.id };
    },
    async judgementForAccount(id, accountId) {
      const row = judgements.find(item => item.id === id);
      if (!row) return null;
      const session = sessions.find(item => item.id === row.session_id && item.account_id === accountId);
      if (!session) return null;
      return { ...row, account_id: session.account_id, chaster_lock_id: session.chaster_lock_id };
    },
    async judgementById(id) {
      const row = judgements.find(item => item.id === id);
      if (!row) return null;
      const session = sessions.find(item => item.id === row.session_id);
      if (!session) return null;
      return { ...row, account_id: session.account_id, chaster_lock_id: session.chaster_lock_id };
    },
    async claimRelief(id, lockId) {
      const row = judgements.find(item => item.id === id);
      const session = sessions.find(item => item.id === row?.session_id);
      if (!row || !session || session.chaster_lock_id !== lockId || Number(row.seconds) >= 0 || row.disposition !== 'pending_approval') return null;
      row.disposition = 'applying';
      row.decided_at = new Date().toISOString();
      return { ...row, account_id: session.account_id, chaster_lock_id: session.chaster_lock_id };
    },
    async rejectRelief(id) {
      const row = judgements.find(item => item.id === id && item.disposition === 'pending_approval' && Number(item.seconds) < 0);
      if (!row) return null;
      row.disposition = 'rejected';
      row.action_error = null;
      return { id: row.id };
    },
    async recordUnverifiedRelief(id) {
      const row = judgements.find(item => item.id === id && Number(item.seconds) < 0 && item.disposition === 'pending_approval');
      if (!row) return null;
      row.disposition = 'recorded';
      row.action_error = 'keyholder_unverified';
      return { id: row.id };
    },
    async sweepStaleApplying(cutoffMs) {
      for (const row of judgements) {
        if (row.disposition !== 'applying') continue;
        const decided = Date.parse(row.decided_at || '');
        if (Number.isFinite(decided) && decided < cutoffMs) {
          row.disposition = 'apply_unknown';
          row.action_error = 'apply_timeout';
        }
      }
    },
    async pendingForAccount(accountId, gameId, keyholderChasterId) {
      return judgements.filter(row => {
        const session = sessions.find(item => item.id === row.session_id);
        if (!session || row.game_id !== gameId || row.disposition !== 'pending_approval') return false;
        const own = session.account_id === accountId && (row.kind !== 'relief' || !row.keyholder_chaster_id);
        const held = Boolean(keyholderChasterId) && row.kind === 'relief' && row.keyholder_chaster_id === keyholderChasterId;
        return own || held;
      });
    }
  };
}

function createClassicService(options) {
  const store = options.store;
  const now = options.now || Date.now;
  const randomId = options.randomId || (() => crypto.randomUUID());
  const autoPenaltiesEnabled = options.autoPenaltiesEnabled || (() => classicAutoPenaltiesEnabled());
  const penaltyCaps = options.penaltyCaps || (() => classicPenaltyCaps());
  const applyLockTime = options.applyLockTime || (async () => { throw fail(503, 'Chaster actions are unavailable'); });
  const recordEvent = options.recordEvent || (async () => {});
  const resolveReliefAuthority = options.resolveReliefAuthority || (async () => ({ ok: false, reason: 'lock_unverified' }));
  const linkedChasterId = options.linkedChasterId || (async () => null);
  const isAdmin = options.isAdmin || (async () => false);
  const lockCache = new Map();

  async function reliefAuthority(session, approverAccountId) {
    if (!session?.chaster_lock_id) return { ok: false, reason: 'lock_unverified' };
    const cacheKey = `${session.account_id}\0${session.chaster_lock_id}\0${approverAccountId || ''}`;
    const clock = now();
    const hit = lockCache.get(cacheKey);
    if (hit && clock - hit.at < 30000) return hit.value;
    let value;
    try {
      value = await resolveReliefAuthority({
        wearerAccountId: session.account_id,
        approverAccountId: approverAccountId || null,
        lockId: session.chaster_lock_id
      });
    } catch {
      value = { ok: false, reason: 'lock_unverified' };
    }
    if (value?.reason !== 'lock_fetch_failed' && value?.approverRole !== 'staff') {
      if (lockCache.size >= 500) lockCache.clear();
      lockCache.set(cacheKey, { at: clock, value });
    }
    return value;
  }

  let sweptAt = Number.NEGATIVE_INFINITY;
  async function sweepStaleApplying() {
    const clock = now();
    if (clock - sweptAt < 60 * 1000) return;
    sweptAt = clock;
    if (typeof store.sweepStaleApplying === 'function') await store.sweepStaleApplying(clock - 5 * 60 * 1000);
  }

  async function reliefActorAllowed(existing, accountId) {
    if (existing.account_id === accountId) return true;
    try {
      const linked = await linkedChasterId(accountId);
      if (linked && existing.keyholder_chaster_id && linked === existing.keyholder_chaster_id) return true;
    } catch {}
    try {
      if (await isAdmin(accountId) === true) return true;
    } catch {}
    return false;
  }

  function activeMemoryRow(row) {
    return sessionActive(row, now());
  }

  async function authenticate(token) {
    const tokenHash = hashToken(token);
    const server = await store.serverByTokenHash(tokenHash);
    if (server && tokensMatch(tokenHash, server.token_hash)) {
      return { kind: 'server', server, verified: server.verified === true };
    }
    const session = await store.sessionByTokenHash(tokenHash);
    if (session && tokensMatch(tokenHash, session.bridge_token_hash) && activeMemoryRow(session) && STEAM64_RE.test(String(session.steam_id || ''))) {
      return { kind: 'session', session, verified: false, steamId: session.steam_id };
    }
    return null;
  }

  async function rulesFor(accountId, gameId) {
    return normalizeRules((await store.rulesFor(accountId, gameId)) || defaultRules());
  }

  function sessionRules(session) {
    return normalizeRules(session?.classic_rules || defaultRules());
  }

  async function lockClass(session) {
    if (!session?.chaster_lock_id) return { kind: 'none', keyholderId: null, verified: true };
    const stored = session.classic_keyholder_id || null;
    const authority = await reliefAuthority(session, null);
    if (authority?.ok === true && authority.selfLock === false && authority.keyholderId) {
      session.classic_keyholder_id = authority.keyholderId;
      if (typeof store.rememberKeyholder === 'function') await store.rememberKeyholder(session.id, authority.keyholderId);
      return { kind: 'keyholder', keyholderId: authority.keyholderId, verified: true };
    }
    if (authority?.ok === true && authority.selfLock === true && !stored) return { kind: 'self', keyholderId: null, verified: true };
    if (authority?.reason === 'lock_fetch_failed') {
      return { kind: stored ? 'keyholder' : 'unavailable', keyholderId: stored, verified: false, transient: true };
    }
    if (stored) return { kind: 'keyholder', keyholderId: stored, verified: false, transient: false };
    return { kind: 'unverified', keyholderId: null, verified: false, transient: false };
  }

  function lockClosed(lock) {
    if (lock.kind === 'unavailable') throw fail(503, 'Chaster could not be reached, so these rules were not changed');
    if (lock.kind === 'unverified' || (lock.kind === 'keyholder' && lock.verified !== true)) {
      throw fail(403, 'This lock could not be verified, so its rules were not changed');
    }
  }

  function denyWearerAccountSave(lock) {
    if (lock.transient && lock.kind !== 'keyholder') throw fail(503, 'Chaster could not be reached, so these rules were not changed');
    if (lock.kind === 'unavailable') throw fail(503, 'Chaster could not be reached, so these rules were not changed');
    if (lock.kind === 'unverified' || lock.kind === 'keyholder') {
      throw fail(403, 'The wearer cannot change rules while a keyholder holds this lock');
    }
  }

  async function wearerMaySaveAccountRules(accountId, gameId) {
    let config = null;
    try {
      config = typeof store.lockedLaunchConfig === 'function'
        ? await store.lockedLaunchConfig(accountId, gameId)
        : null;
    } catch {
      throw fail(503, 'Chaster could not be reached, so these rules were not changed');
    }
    const lockId = config?.chaster_lock_id || null;
    if (!lockId) {
      let held = null;
      try {
        if (typeof store.latestKeyholderSession !== 'function') throw new Error('keyholder snapshot unavailable');
        held = await store.latestKeyholderSession(accountId, null);
      } catch {
        throw fail(503, 'Chaster could not be reached, so these rules were not changed');
      }
      if (held?.classic_keyholder_id) {
        throw fail(403, 'The wearer cannot change rules while a keyholder holds this lock');
      }
    } else {
      const prior = typeof store.latestLockSession === 'function'
        ? await store.latestLockSession(accountId, gameId, lockId)
        : null;
      denyWearerAccountSave(await lockClass({
        id: prior?.id || `config:${accountId}:${gameId}`,
        account_id: accountId,
        game_id: gameId,
        chaster_lock_id: lockId,
        classic_keyholder_id: prior?.classic_keyholder_id || null,
        classic_rules: prior?.classic_rules || null,
        status: 'active'
      }));
    }
    const sessions = (await store.classicSessions(accountId, gameId)).filter(activeMemoryRow);
    for (const session of sessions) {
      if (lockId && session.chaster_lock_id === lockId) continue;
      denyWearerAccountSave(await lockClass(session));
    }
  }

  async function writeSessionRules(session, rules) {
    const saved = await store.setSessionRules(session.id, rules, session.classic_rules ?? null);
    if (!saved) {
      const still = await store.sessionById(session.id);
      if (still) throw fail(409, 'These rules changed. Load them again before editing');
      throw fail(404, 'Active Counter-Strike session not found');
    }
    session.classic_rules = rules;
  }

  async function applyJudgement(judgement, session) {
    const seconds = Math.abs(Number(judgement.seconds) || 0);
    const record = async reason => {
      const marked = await store.markJudgement(judgement.id, 'recorded', reason);
      return marked ? 'recorded' : 'apply_unknown';
    };
    if (session?.recordOnly) return record(session.recordReason || 'staff_token_unavailable');
    if (!seconds || !session?.chaster_lock_id) return record(session?.chaster_lock_id ? null : 'no_lock');
    const action = {
      name: judgement.seconds > 0 ? 'add_time' : 'remove_time',
      seconds,
      reason: judgement.label
    };
    try {
      await applyLockTime(session.token_account_id || session.account_id, session.chaster_lock_id, action);
      const marked = await store.markJudgement(judgement.id, 'applied', null);
      return marked ? 'applied' : 'apply_unknown';
    } catch (error) {
      if (session.staff && chasterTokenUnavailable(error)) return record('staff_token_unavailable');
      const unknown = isUnknownChasterOutcome(error);
      const marked = await store.markJudgement(
        judgement.id,
        unknown ? 'apply_unknown' : 'apply_failed',
        String(error.message || 'Chaster action failed').slice(0, 180)
      );
      return marked ? (unknown ? 'apply_unknown' : 'apply_failed') : 'apply_unknown';
    }
  }

  return {
    async registerServer(accountId, input) {
      const gameId = String(input.gameId || '');
      if (!GAMES.has(gameId)) throw fail(400, 'Unsupported Counter-Strike game');
      const row = {
        id: randomId(),
        account_id: accountId,
        game_id: gameId,
        label: cleanLabel(input.label),
        token_hash: ''
      };
      const bridgeToken = crypto.randomBytes(24).toString('base64url');
      row.token_hash = hashToken(bridgeToken);
      await store.insertServer(row);
      return {
        serverId: row.id,
        gameId,
        label: row.label,
        bridgeToken,
        rosterUrl: '/api/locked-launch/bridge/classic/roster',
        eventsUrl: '/api/locked-launch/bridge/classic/events'
      };
    },
    async verifyServer(id, verified, actor) {
      if (!UUID_RE.test(String(id || ''))) throw fail(400, 'Unknown Counter-Strike server');
      const current = await store.serverById(id);
      if (!current) throw fail(404, 'Unknown Counter-Strike server');
      if (verified === true && (current.account_id === actor || await store.accountWearsServer(actor, id))) {
        throw fail(403, 'The verifier cannot be the wearer for this server');
      }
      const row = await store.setVerified(id, verified === true, actor || null);
      if (!row) throw fail(404, 'Unknown Counter-Strike server');
      return publicServer(row);
    },
    async saveRules(accountId, input) {
      const requestedSession = input.sessionId;
      const hasSession = requestedSession !== undefined && requestedSession !== null && String(requestedSession) !== '';
      const sessionId = hasSession ? String(requestedSession) : '';
      if (hasSession && !UUID_RE.test(sessionId)) throw fail(400, 'Unknown Counter-Strike session');
      const gameId = String(input.gameId || '');
      if (!hasSession && !GAMES.has(gameId)) throw fail(400, 'Unsupported Counter-Strike game');
      const rules = normalizeRules(input);
      if (!hasSession) {
        await wearerMaySaveAccountRules(accountId, gameId);
        await store.saveRules(accountId, gameId, rules);
        return { gameId, rules };
      }
      const session = await store.sessionById(sessionId);
      if (!session || !GAMES.has(session.game_id) || !activeMemoryRow(session)) throw fail(404, 'Active Counter-Strike session not found');
      const lock = await lockClass(session);
      if (lock.kind === 'self' || lock.kind === 'none') {
        if (accountId !== session.account_id) throw fail(404, 'Active Counter-Strike session not found');
        let accountAllowed = true;
        try {
          await wearerMaySaveAccountRules(accountId, session.game_id);
        } catch (error) {
          if (error.statusCode !== 403) throw error;
          accountAllowed = false;
        }
        await writeSessionRules(session, rules);
        if (accountAllowed) await store.saveRules(session.account_id, session.game_id, rules);
        return { gameId: session.game_id, sessionId: session.id, rules };
      }
      if (accountId === session.account_id) {
        if (lock.transient && lock.kind !== 'keyholder') throw fail(503, 'Chaster could not be reached, so these rules were not changed');
        if (lock.kind === 'unavailable') throw fail(503, 'Chaster could not be reached, so these rules were not changed');
        throw fail(403, 'The wearer cannot change rules while a keyholder holds this lock');
      }
      if (lock.transient || lock.kind === 'unavailable') throw fail(503, 'Chaster could not be reached, so these rules were not changed');
      lockClosed(lock);
      let linked = null;
      try { linked = await linkedChasterId(accountId); } catch { linked = null; }
      const keyholder = Boolean(linked && lock.keyholderId && linked === lock.keyholderId);
      let admin = false;
      if (!keyholder) {
        try { admin = await isAdmin(accountId) === true; } catch { admin = false; }
      }
      if (!keyholder && !admin) throw fail(404, 'Active Counter-Strike session not found');
      const current = sessionRules(session);
      if (!rulesAreAsStrict(rules, current) && !(keyholder && input.approveLoosening === true)) {
        throw fail(403, 'These rules can only be made stricter unless the keyholder approves a loosening');
      }
      await writeSessionRules(session, rules);
      return { gameId: session.game_id, sessionId: session.id, rules };
    },
    async nextSessionSnapshot(accountId, gameId, options = {}) {
      if (!GAMES.has(String(gameId || ''))) throw fail(400, 'Unsupported Counter-Strike game');
      let lockId = options.lockId;
      if (lockId === undefined) {
        const config = typeof store.lockedLaunchConfig === 'function'
          ? await store.lockedLaunchConfig(accountId, gameId)
          : null;
        lockId = config?.chaster_lock_id || null;
      }
      return loadNextSessionSnapshot(store, accountId, gameId, {
        lockId: lockId || null,
        keyholderId: options.keyholderId || null,
        keyholderUnverified: options.keyholderUnverified === true
      });
    },
    async status(accountId, gameId) {
      if (!GAMES.has(gameId)) throw fail(400, 'Unsupported Counter-Strike game');
      await sweepStaleApplying();
      const holderId = await linkedChasterId(accountId).catch(() => null);
      const [rules, servers, pending, sessions] = await Promise.all([
        rulesFor(accountId, gameId),
        store.serversForAccount(accountId),
        store.pendingForAccount(accountId, gameId, holderId),
        store.classicSessions(accountId, gameId)
      ]);
      const own = sessions.find(row => activeMemoryRow(row)) || null;
      if (own?.chaster_lock_id && !own.classic_keyholder_id) await lockClass(own);
      const config = typeof store.lockedLaunchConfig === 'function'
        ? await store.lockedLaunchConfig(accountId, gameId)
        : null;
      let snapshot = null;
      if (own?.classic_rules) snapshot = normalizeRules(own.classic_rules);
      else if (config?.chaster_lock_id && typeof store.latestLockSession === 'function') {
        const prior = await store.latestLockSession(accountId, gameId, config.chaster_lock_id);
        if (prior?.classic_rules) snapshot = normalizeRules(prior.classic_rules);
      }
      const held = holderId && typeof store.heldSessions === 'function'
        ? await store.heldSessions(holderId, gameId)
        : [];
      return {
        gameId,
        rules,
        roundLossSeconds: require('./rules').roundLossSeconds(rules.preset),
        snapshot,
        sessionId: own?.id || null,
        servers: servers.filter(row => row.game_id === gameId).map(publicServer),
        pending: pending.map(publicJudgement),
        heldSessions: held.map(row => ({
          sessionId: row.id,
          lockId: row.chaster_lock_id || null,
          status: row.status,
          rules: row.classic_rules ? normalizeRules(row.classic_rules) : null
        }))
      };
    },
    async optIn(accountId, input) {
      const sessionId = String(input.sessionId || '');
      const serverId = String(input.serverId || '');
      if (!UUID_RE.test(sessionId) || !UUID_RE.test(serverId)) throw fail(400, 'Choose an active session and a participating server');
      const [session, server] = await Promise.all([
        store.sessionForAccount(sessionId, accountId),
        store.serverById(serverId)
      ]);
      if (!session || !GAMES.has(session.game_id) || !activeMemoryRow(session)) throw fail(404, 'Active Counter-Strike session not found');
      if (!server || server.game_id !== session.game_id) throw fail(404, 'That server is not registered for this game');
      if (!session.classic_rules) {
        const seeded = await loadNextSessionSnapshot(store, accountId, session.game_id, {
          lockId: session.chaster_lock_id || null,
          keyholderId: session.classic_keyholder_id || null,
          keyholderUnverified: Boolean(session.chaster_lock_id) && !session.classic_keyholder_id
        });
        await store.snapshotSessionRules(session.id, seeded.rules);
        session.classic_rules = seeded.rules;
        if (seeded.keyholderId && !session.classic_keyholder_id) {
          session.classic_keyholder_id = seeded.keyholderId;
          if (typeof store.rememberKeyholder === 'function') await store.rememberKeyholder(session.id, seeded.keyholderId);
        }
      }
      await store.upsertOptIn(session.id, server.id);
      return { sessionId: session.id, serverId: server.id, gameId: session.game_id, verified: server.verified === true };
    },
    async roster(token) {
      const auth = await authenticate(token);
      if (!auth) throw fail(401, 'Invalid Locked Launch bridge token');
      if (auth.kind === 'session') {
        return { gameId: auth.session.game_id, verified: false, ids: steamAliases(auth.steamId) };
      }
      const players = (await store.optedPlayers(auth.server.id, auth.server.game_id)).filter(activeMemoryRow);
      const ids = [];
      for (const player of players) {
        for (const alias of steamAliases(player.steam_id)) {
          if (!ids.includes(alias)) ids.push(alias);
        }
      }
      return { gameId: auth.server.game_id, verified: auth.verified, ids: ids.slice(0, 128) };
    },
    async ingest(token, body) {
      await sweepStaleApplying();
      const auth = await authenticate(token);
      if (!auth) throw fail(401, 'Invalid Locked Launch bridge token');
      const events = body?.events;
      if (!Array.isArray(events) || !events.length || events.length > 12) throw fail(400, 'Send 1 to 12 Counter-Strike events');
      const gameId = auth.kind === 'server' ? auth.server.game_id : auth.session.game_id;
      const allowed = auth.kind === 'server'
        ? (await store.optedPlayers(auth.server.id, gameId)).filter(activeMemoryRow)
        : [auth.session];
      const counts = { accepted: 0, ignored: 0, duplicates: 0 };
      for (const raw of events) {
        const type = String(raw?.type || '');
        const eventId = String(raw?.eventId || '');
        const steamId = toSteamId64(raw?.steamId);
        if (!EVENT_TYPES.has(type) || !EVENT_ID_RE.test(eventId) || !steamId) {
          counts.ignored += 1;
          continue;
        }
        const session = allowed.find(row => String(row.steam_id || '') === steamId);
        if (!session) {
          counts.ignored += 1;
          continue;
        }
        const rules = sessionRules(session);
        const scored = scoreClassicEvent(type, raw.payload, rules);
        const ownWearer = auth.kind === 'server' && (
          session.account_id === auth.server.account_id || session.account_id === auth.server.verified_by
        );
        const verified = auth.verified === true && !ownWearer;
        const auto = rules.autoPenalties === true && autoPenaltiesEnabled() === true && verified;
        let disposition = 'recorded';
        let keyholderChasterId = null;
        if (scored.seconds > 0) disposition = 'pending_approval';
        if (scored.seconds < 0) {
          const authority = await reliefAuthority(session, null);
          if (authority?.ok === true && authority.selfLock === true && verified) {
            disposition = 'pending_apply';
          } else if (authority?.ok === true) {
            disposition = 'pending_approval';
            keyholderChasterId = authority.selfLock ? null : authority.keyholderId || null;
          }
        }
        const judgement = {
          id: randomId(),
          session_id: session.id,
          event_key: eventId,
          game_id: gameId,
          steam_id: steamId,
          kind: scored.kind,
          seconds: scored.seconds,
          disposition,
          server_id: auth.kind === 'server' ? auth.server.id : null,
          server_verified: verified,
          keyholder_chaster_id: keyholderChasterId,
          label: String(scored.label || '').slice(0, 80),
          detail: { type, payload: scored.payload },
          created_at: new Date(now()).toISOString()
        };
        let inserted = null;
        if (scored.seconds > 0 && auto && typeof store.insertCappedPenalty === 'function') {
          const caps = penaltyCaps();
          const placed = await store.insertCappedPenalty(judgement, {
            accountId: session.account_id,
            hourSeconds: caps.hourSeconds,
            sessionSeconds: caps.sessionSeconds,
            sinceIso: new Date(now() - 60 * 60 * 1000).toISOString()
          });
          if (!placed) {
            counts.duplicates += 1;
            continue;
          }
          inserted = placed.id;
          judgement.disposition = placed.disposition;
        } else {
          inserted = await store.insertJudgement(judgement);
          if (!inserted) {
            counts.duplicates += 1;
            continue;
          }
        }
        if (judgement.disposition === 'pending_apply') {
          judgement.id = inserted;
          const claimed = await store.claimPendingApply(inserted);
          if (claimed) await applyJudgement(judgement, session);
        }
        await recordEvent(session.id, `classic.${type}`, {
          gameId,
          steamId,
          label: scored.label,
          seconds: scored.seconds,
          verified
        }).catch(() => {});
        counts.accepted += 1;
      }
      return counts;
    },
    async decide(accountId, judgementId, decision) {
      await sweepStaleApplying();
      if (!UUID_RE.test(String(judgementId || ''))) throw fail(400, 'Unknown Counter-Strike judgement');
      if (!['approve', 'reject'].includes(decision)) throw fail(400, 'Choose approve or reject');
      const existing = await store.judgementById(judgementId);
      if (!existing) throw fail(404, 'Counter-Strike judgement not found');
      const relief = Number(existing.seconds) < 0;
      if (decision === 'reject') {
        if (!relief) {
          const rejected = await store.rejectJudgement(judgementId, accountId);
          if (!rejected) {
            if (existing.account_id !== accountId) throw fail(404, 'Counter-Strike judgement not found');
            throw fail(409, 'This judgement can no longer be rejected');
          }
          return { id: rejected.id, disposition: 'rejected' };
        }
        if (!(await reliefActorAllowed(existing, accountId))) throw fail(404, 'Counter-Strike judgement not found');
        const authority = await reliefAuthority(existing, accountId);
        const allowed = existing.account_id === accountId || (authority?.ok === true && authority.authorized === true);
        if (!allowed) throw fail(404, 'Counter-Strike judgement not found');
        const rejected = existing.account_id === accountId
          ? await store.rejectJudgement(judgementId, accountId)
          : await store.rejectRelief(judgementId);
        if (!rejected) throw fail(409, 'This judgement can no longer be rejected');
        return { id: rejected.id, disposition: 'rejected' };
      }
      if (!relief) {
        const claimed = await store.claimJudgement(judgementId, accountId);
        if (!claimed) {
          if (existing.account_id !== accountId) throw fail(404, 'Counter-Strike judgement not found');
          throw fail(409, 'This judgement can no longer be approved');
        }
        const disposition = await applyJudgement(claimed, {
          account_id: claimed.account_id,
          chaster_lock_id: claimed.chaster_lock_id
        });
        return { id: claimed.id, disposition };
      }
      if (!(await reliefActorAllowed(existing, accountId))) throw fail(404, 'Counter-Strike judgement not found');
      const authority = await reliefAuthority(existing, accountId);
      if (!authority?.ok) {
        if (authority?.reason === 'lock_fetch_failed') {
          throw fail(503, 'Chaster could not be reached, so this time removal is still waiting');
        }
        const recorded = await store.recordUnverifiedRelief(judgementId);
        if (!recorded) throw fail(409, 'This judgement can no longer be approved');
        throw fail(409, 'Keyholder identity could not be verified, so this time removal was not applied');
      }
      if (authority.authorized !== true) {
        if (existing.account_id !== accountId) throw fail(404, 'Counter-Strike judgement not found');
        throw fail(403, 'Only this lock\'s keyholder can approve time removal');
      }
      const staff = authority.approverRole === 'staff';
      const tokenAccountId = authority.tokenAccountId;
      const claimed = await store.claimRelief(judgementId, existing.chaster_lock_id);
      if (!claimed) throw fail(409, 'This judgement can no longer be approved');
      const disposition = await applyJudgement(claimed, {
        account_id: claimed.account_id,
        chaster_lock_id: claimed.chaster_lock_id,
        token_account_id: tokenAccountId || claimed.account_id,
        staff,
        staffPath: authority.staffPath === true
      });
      return { id: claimed.id, disposition };
    }
  };
}

module.exports = {
  GAMES,
  EVENT_TYPES,
  createPgStore,
  createMemoryStore,
  createClassicService,
  nextSessionSnapshot: loadNextSessionSnapshot,
  hashToken
};
