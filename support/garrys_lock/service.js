'use strict';

const crypto = require('node:crypto');
const { resolveReliefAuthority, linkedChasterId } = require('../chasterstrike/keyholder');
const {
  STEAM_ID_RE,
  EVENT_RE,
  httpError,
  maxMinutes,
  hourCapMinutes,
  eventNeedsPlayer,
  normalizeRules,
  ruleMatches,
  decideStatus,
  summarizeRules,
  sanitizePayload,
  stripForeignSteamIds,
  cleanServerKey,
  cleanHostname,
  prepareBatch,
  capPerHour,
  rulesLoosen
} = require('./rules');

const SQL = {
  seed: `INSERT INTO chasterstrike.garrys_lock_participants (session_id, steam_id, opted_in)
         VALUES ($1, $2, true)
         ON CONFLICT (session_id, steam_id) DO UPDATE SET opted_in = true`,
  lock: 'SELECT pg_advisory_xact_lock(hashtext($1))',
  expire: `UPDATE chasterstrike.garrys_lock_consequences
           SET status = 'apply_unknown', reason = 'timed out before Chaster confirmed', updated_at = NOW()
           WHERE status = 'applying' AND updated_at < NOW() - INTERVAL '5 minutes'`,
  serverByHash: `SELECT server_key, account_id, secret_hash, verified, verified_by
                  FROM chasterstrike.garrys_lock_servers
                  WHERE secret_hash = $1
                  LIMIT 1`,
  serverByKey: `SELECT server_key, account_id, verified, verified_by
                FROM chasterstrike.garrys_lock_servers
                WHERE server_key = $1
                LIMIT 1`,
  wornSession: `SELECT id FROM locked_launch_sessions
                WHERE account_id = $1 AND game_id = 'gmod' AND status IN ('created', 'active')
                LIMIT 1`,
  keyholderActor: `SELECT 1 FROM chasterstrike.garrys_lock_rules
                   WHERE session_id = $1 AND keyholder_chaster_id = $2
                   UNION ALL
                   SELECT 1 FROM chasterstrike.garrys_lock_consequences
                   WHERE session_id = $1 AND keyholder_chaster_id = $2
                   LIMIT 1`,
  heldKeyholder: `SELECT keyholder_chaster_id FROM chasterstrike.garrys_lock_rules
                  WHERE session_id = $1 AND keyholder_chaster_id IS NOT NULL
                  UNION ALL
                  SELECT keyholder_chaster_id FROM chasterstrike.garrys_lock_consequences
                  WHERE session_id = $1 AND keyholder_chaster_id IS NOT NULL
                  LIMIT 1`,
  touchServer: `UPDATE chasterstrike.garrys_lock_servers
                SET hostname = COALESCE(NULLIF($2, ''), hostname), last_seen = NOW()
                WHERE server_key = $1`,
  insertServer: `INSERT INTO chasterstrike.garrys_lock_servers
                   (server_key, account_id, secret_hash, hostname, last_seen)
                 VALUES ($1, $2, $3, NULLIF($4, ''), NOW())`,
  opted: 'SELECT steam_id FROM chasterstrike.garrys_lock_participants WHERE session_id = $1 AND opted_in = true',
  rules: 'SELECT rules, snapshot FROM chasterstrike.garrys_lock_rules WHERE session_id = $1',
  lastConsequence: `SELECT c.action, c.minutes, c.status, e.event_name
                    FROM chasterstrike.garrys_lock_consequences c
                    LEFT JOIN chasterstrike.garrys_lock_events e ON e.id = c.event_id
                    WHERE c.session_id = $1
                      AND c.status IN ('applied', 'pending_approval', 'applying', 'apply_unknown', 'failed')
                    ORDER BY c.created_at DESC
                    LIMIT 1`,
  insertEvent: `INSERT INTO chasterstrike.garrys_lock_events
                  (session_id, client_event_id, event_name, steam_id, gamemode, variant, payload)
                VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
                ON CONFLICT (session_id, client_event_id) DO NOTHING
                RETURNING id`,
  cooldown: `SELECT 1 FROM chasterstrike.garrys_lock_consequences
             WHERE session_id = $1 AND rule_id = $2 AND COALESCE(steam_id, '') = $3
               AND status IN ('applied', 'applying', 'apply_unknown', 'pending_approval')
               AND created_at > NOW() - make_interval(secs => $4)
             LIMIT 1`,
  ruleCount: `SELECT COUNT(*)::int AS count FROM chasterstrike.garrys_lock_consequences
              WHERE session_id = $1 AND rule_id = $2
                AND status IN ('applied', 'applying', 'apply_unknown', 'pending_approval')
                AND created_at > NOW() - INTERVAL '1 hour'`,
  hourSum: `SELECT COALESCE(SUM(minutes), 0)::int AS minutes FROM chasterstrike.garrys_lock_consequences
            WHERE session_id = $1 AND action = $2
              AND status IN ('applied', 'applying', 'apply_unknown', 'pending_approval')
              AND created_at > NOW() - INTERVAL '1 hour'`,
  insertConsequence: `INSERT INTO chasterstrike.garrys_lock_consequences
                       (session_id, event_id, rule_id, action, minutes, seconds, status, reason, steam_id, keyholder_chaster_id, updated_at)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
                     RETURNING id, status`,
  finishConsequence: `UPDATE chasterstrike.garrys_lock_consequences
                      SET status = $2, reason = $3, updated_at = NOW()
                      WHERE id = $1 AND status = 'applying'
                      RETURNING id`,
  sessionLock: `SELECT chaster_lock_id
                 -- garrys-lock-session-lock
                 FROM public.locked_launch_sessions
                 WHERE id = $1`,
  priorRules: `SELECT earlier.id AS session_id, r.rules, r.snapshot,
                      COALESCE(r.keyholder_chaster_id, (
                        SELECT c.keyholder_chaster_id
                        FROM chasterstrike.garrys_lock_consequences c
                        WHERE c.session_id = earlier.id AND c.keyholder_chaster_id IS NOT NULL
                        ORDER BY c.created_at DESC
                        LIMIT 1
                      )) AS keyholder_chaster_id
               FROM public.locked_launch_sessions AS current
               JOIN public.locked_launch_sessions AS earlier
                 ON earlier.account_id = current.account_id
                AND earlier.game_id = current.game_id
                AND earlier.chaster_lock_id = current.chaster_lock_id
                AND earlier.id <> current.id
               JOIN chasterstrike.garrys_lock_rules r ON r.session_id = earlier.id
               WHERE current.id = $1
                 AND current.chaster_lock_id IS NOT NULL
                 AND r.snapshot IS NOT NULL
               ORDER BY earlier.started_at DESC NULLS LAST
               LIMIT 1`,
  copyPriorSnapshot: `INSERT INTO chasterstrike.garrys_lock_rules (session_id, rules, snapshot, keyholder_chaster_id)
                      -- garrys-lock-copy-prior
                      VALUES ($1, $2::jsonb, $2::jsonb, $3)
                      ON CONFLICT (session_id) DO UPDATE
                      SET snapshot = EXCLUDED.snapshot,
                          rules = EXCLUDED.rules,
                          keyholder_chaster_id = COALESCE(chasterstrike.garrys_lock_rules.keyholder_chaster_id, EXCLUDED.keyholder_chaster_id)
                      WHERE chasterstrike.garrys_lock_rules.snapshot IS NULL`,
  keyholderSnapshot: `SELECT r.snapshot, r.keyholder_chaster_id
                      -- garrys-lock-keyholder-snapshot
                      FROM public.locked_launch_sessions s
                      JOIN chasterstrike.garrys_lock_rules r ON r.session_id = s.id
                      WHERE s.account_id = $1
                        AND s.game_id = 'gmod'
                        AND s.id <> $3
                        AND r.snapshot IS NOT NULL
                        AND (
                          r.keyholder_chaster_id = $2
                          OR EXISTS (
                            SELECT 1 FROM chasterstrike.garrys_lock_consequences c
                            WHERE c.session_id = s.id AND c.keyholder_chaster_id = $2
                          )
                        )
                      ORDER BY s.started_at DESC NULLS LAST
                      LIMIT 1`,
  newestKeyholderSnapshot: `SELECT r.snapshot,
                             COALESCE(r.keyholder_chaster_id, (
                               SELECT c.keyholder_chaster_id
                               FROM chasterstrike.garrys_lock_consequences c
                               WHERE c.session_id = s.id AND c.keyholder_chaster_id IS NOT NULL
                               LIMIT 1
                             )) AS keyholder_chaster_id
                             -- garrys-lock-newest-keyholder
                             FROM public.locked_launch_sessions s
                             JOIN chasterstrike.garrys_lock_rules r ON r.session_id = s.id
                             WHERE s.account_id = $1
                               AND s.game_id = 'gmod'
                               AND s.id <> $2
                               AND r.snapshot IS NOT NULL
                               AND (
                                 r.keyholder_chaster_id IS NOT NULL
                                 OR EXISTS (
                                   SELECT 1 FROM chasterstrike.garrys_lock_consequences c
                                   WHERE c.session_id = s.id AND c.keyholder_chaster_id IS NOT NULL
                                 )
                               )
                             ORDER BY s.started_at DESC NULLS LAST
                             LIMIT 1`,
  anyKeyholder: `SELECT 1
                 -- garrys-lock-any-keyholder
                 FROM public.locked_launch_sessions s
                 WHERE s.account_id = $1
                   AND s.game_id = 'gmod'
                   AND (
                     EXISTS (
                       SELECT 1 FROM chasterstrike.garrys_lock_rules r
                       WHERE r.session_id = s.id AND r.keyholder_chaster_id IS NOT NULL
                     )
                     OR EXISTS (
                       SELECT 1 FROM chasterstrike.garrys_lock_consequences c
                       WHERE c.session_id = s.id AND c.keyholder_chaster_id IS NOT NULL
                     )
                   )
                 LIMIT 1`,
  accountRules: `SELECT rules FROM chasterstrike.garrys_lock_account_rules
                 WHERE account_id = $1 AND game_id = 'gmod'`,
  fillSnapshot: `INSERT INTO chasterstrike.garrys_lock_rules (session_id, rules, snapshot, keyholder_chaster_id)
                 -- garrys-lock-fill-account
                 VALUES ($1, $2::jsonb, $2::jsonb, $3)
                 ON CONFLICT (session_id) DO UPDATE
                 SET snapshot = EXCLUDED.snapshot,
                     rules = EXCLUDED.rules,
                     keyholder_chaster_id = COALESCE(chasterstrike.garrys_lock_rules.keyholder_chaster_id, EXCLUDED.keyholder_chaster_id)
                 WHERE chasterstrike.garrys_lock_rules.snapshot IS NULL`,
  rememberKeyholder: `INSERT INTO chasterstrike.garrys_lock_rules (session_id, rules, snapshot, keyholder_chaster_id)
                      -- garrys-lock-remember-keyholder
                      VALUES ($1, '[]'::jsonb, NULL, $2)
                      ON CONFLICT (session_id) DO UPDATE
                      SET keyholder_chaster_id = COALESCE(chasterstrike.garrys_lock_rules.keyholder_chaster_id, EXCLUDED.keyholder_chaster_id)`,
  lockConfig: `SELECT chaster_lock_id FROM locked_launch_configs
               WHERE account_id = $1 AND game_id = 'gmod'
               LIMIT 1`,
  saveAccountRules: `INSERT INTO chasterstrike.garrys_lock_account_rules (account_id, game_id, rules, updated_at)
                     -- garrys-lock-save-account
                     VALUES ($1, 'gmod', $2::jsonb, NOW())
                     ON CONFLICT (account_id, game_id) DO UPDATE
                     SET rules = EXCLUDED.rules, updated_at = NOW()`,
  keyholderSession: `SELECT s.id
                     -- garrys-lock-keyholder-session
                     FROM public.locked_launch_sessions s
                     WHERE s.game_id = 'gmod'
                       AND s.status IN ('created', 'active')
                       AND (
                         EXISTS (
                           SELECT 1 FROM chasterstrike.garrys_lock_rules r
                           WHERE r.session_id = s.id AND r.keyholder_chaster_id = $1
                         )
                         OR EXISTS (
                           SELECT 1 FROM chasterstrike.garrys_lock_consequences c
                           WHERE c.session_id = s.id AND c.keyholder_chaster_id = $1
                         )
                       )
                     ORDER BY s.started_at DESC NULLS LAST
                     LIMIT 1`,
  upsertRules: `INSERT INTO chasterstrike.garrys_lock_rules (session_id, rules, snapshot)
                 -- garrys-lock-cas-rules
                 VALUES ($1, $2::jsonb, $2::jsonb)
                 ON CONFLICT (session_id) DO UPDATE
                 SET rules = EXCLUDED.rules, snapshot = EXCLUDED.snapshot, updated_at = NOW()
                 WHERE chasterstrike.garrys_lock_rules.snapshot IS NOT DISTINCT FROM $3::jsonb
                 RETURNING session_id`,
  listParticipants: `SELECT steam_id, opted_in, created_at FROM chasterstrike.garrys_lock_participants
                     WHERE session_id = $1 ORDER BY created_at ASC`,
  addParticipant: `INSERT INTO chasterstrike.garrys_lock_participants (session_id, steam_id, opted_in)
                   VALUES ($1, $2, $3)
                   ON CONFLICT (session_id, steam_id) DO UPDATE
                   SET opted_in = chasterstrike.garrys_lock_participants.opted_in OR EXCLUDED.opted_in`,
  confirmParticipant: `UPDATE chasterstrike.garrys_lock_participants
                       SET opted_in = true
                       -- garrys-lock-confirm-participant
                       WHERE session_id = $1 AND steam_id = $2
                       RETURNING steam_id`,
  pendingInvites: `SELECT p.session_id
                   -- garrys-lock-pending-invites
                   FROM chasterstrike.garrys_lock_participants p
                   JOIN public.locked_launch_sessions s ON s.id = p.session_id
                   WHERE p.steam_id = $1 AND p.opted_in = false
                     AND s.game_id = 'gmod' AND s.status IN ('created', 'active')
                   ORDER BY p.created_at DESC
                   LIMIT 5`,
  countServers: `SELECT COUNT(*)::int AS count
                 -- garrys-lock-server-count
                 FROM chasterstrike.garrys_lock_servers
                 WHERE account_id = $1`,
  removeParticipant: 'DELETE FROM chasterstrike.garrys_lock_participants WHERE session_id = $1 AND steam_id = $2',
  listConsequences: `SELECT c.id, c.action, c.minutes, c.status, c.reason, c.rule_id, c.created_at, e.event_name
                     FROM chasterstrike.garrys_lock_consequences c
                     LEFT JOIN chasterstrike.garrys_lock_events e ON e.id = c.event_id
                     WHERE c.session_id = $1
                     ORDER BY c.created_at DESC
                     LIMIT 40`,
  loadConsequence: 'SELECT * FROM chasterstrike.garrys_lock_consequences WHERE id = $1 AND session_id = $2',
  claim: `UPDATE chasterstrike.garrys_lock_consequences AS c
          SET status = 'applying',
              decided_by = COALESCE($3, c.decided_by),
              decided_at = CASE WHEN $3 IS NULL THEN c.decided_at ELSE NOW() END,
              updated_at = NOW()
          FROM public.locked_launch_sessions AS s
          WHERE c.id = $1
            AND c.session_id = $2
            AND c.session_id = s.id
            AND s.chaster_lock_id = $4
            AND c.status IN ('pending_approval')
          RETURNING c.*`,
  reject: `UPDATE chasterstrike.garrys_lock_consequences
           SET status = 'rejected', decided_by = $3, decided_at = NOW(), updated_at = NOW(), reason = 'rejected by keyholder'
           WHERE id = $1 AND session_id = $2 AND status IN ('pending_approval')
           RETURNING id, status`,
  verifyServer: `UPDATE chasterstrike.garrys_lock_servers
                 SET verified = $2,
                     verified_by = $3,
                     verified_at = CASE WHEN $2 THEN NOW() ELSE NULL END
                 WHERE server_key = $1
                 RETURNING server_key, account_id, verified`,
  ownedSession: 'SELECT * FROM locked_launch_sessions WHERE id = $1 AND account_id = $2 LIMIT 1',
  anySession: 'SELECT * FROM locked_launch_sessions WHERE id = $1 LIMIT 1',
  statusSession: `SELECT s.id
                  FROM locked_launch_sessions s
                  WHERE s.game_id = 'gmod' AND s.status IN ('created', 'active')
                    AND (
                      s.account_id = $1
                      OR EXISTS (
                        SELECT 1 FROM chasterstrike.garrys_lock_participants p
                        WHERE p.session_id = s.id AND p.steam_id = $1 AND p.opted_in = true
                      )
                    )
                  ORDER BY s.started_at DESC
                  LIMIT 1`,
  statusOwned: `SELECT id FROM locked_launch_sessions
                WHERE account_id = $1 AND game_id = 'gmod' AND status IN ('created', 'active')
                ORDER BY started_at DESC LIMIT 1`,
  statusRules: `SELECT COALESCE(jsonb_array_length(COALESCE(snapshot, rules)), 0)::int AS count
                FROM chasterstrike.garrys_lock_rules WHERE session_id = $1`
};

function missingSchema(err) {
  return err?.code === '42P01' || err?.code === '3F000';
}

function isUnknownChasterOutcome(error) {
  const name = String(error?.name || '');
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  if (error?.timeout === true) return true;
  const code = String(error?.code || '');
  if (['ETIMEDOUT', 'ECONNRESET', 'ECONNABORTED', 'ABORT_ERR'].includes(code)) return true;
  return /timeout|timed out|aborted|socket hang up/i.test(String(error?.message || ''));
}

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sessionIdOrThrow(value) {
  const raw = String(value || '').trim();
  if (!raw) throw httpError(404, 'Locked Launch session not found');
  if (!SESSION_ID_RE.test(raw)) throw httpError(400, 'Invalid session id');
  return raw;
}

function hashServerSecret(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function secretsMatch(suppliedHash, storedHash) {
  const supplied = Buffer.from(String(suppliedHash || ''));
  const stored = Buffer.from(String(storedHash || ''));
  return supplied.length === stored.length && supplied.length > 0 && crypto.timingSafeEqual(supplied, stored);
}

function storedRules(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return []; }
  }
  return Array.isArray(value) ? value.filter(rule => rule && typeof rule === 'object') : [];
}

function effectiveRules(row) {
  if (!row) return [];
  if (row.snapshot != null) return storedRules(row.snapshot);
  return storedRules(row.rules);
}

function publicConsequence(row, rule, eventName) {
  return {
    id: row.id,
    action: rule.action,
    minutes: Number(rule.minutes) || 0,
    status: row.status,
    event: eventName
  };
}

const CHASTER_WAIT = 'Chaster could not be reached, so this time removal is still waiting';
const SERVER_CAP = 8;
const SERVER_CAP_ERROR = "This account already has the maximum number of Garry's Lock servers";
const SERVER_RATE_ERROR = 'Server registration is cooling down';
const RULES_WAIT = 'Chaster could not be reached, so these rules were not changed';
const RULES_UNVERIFIED = 'This lock could not be verified, so its rules were not changed';
const RULES_WEARER = 'Only the Chaster keyholder or an admin can edit these rules';
const RULES_LOOSEN = 'These rules can only be made stricter unless the keyholder approves a loosening';
const RULES_CONFLICT = 'These rules changed. Reload them and try again.';

function createGarrysLockService(deps) {
  const lockCache = new Map();
  // Five registrations an hour. The counter lives in this process only.
  const registrationHits = new Map();
  let lastSweepAt = 0;

  function registrationCoolingDown(accountId) {
    const now = Date.now();
    const recent = (registrationHits.get(accountId) || []).filter(at => now - at < 60 * 60 * 1000);
    if (recent.length >= 5) {
      registrationHits.set(accountId, recent);
      return true;
    }
    recent.push(now);
    registrationHits.set(accountId, recent);
    return false;
  }

  async function sweepStaleApplies(db) {
    const now = Date.now();
    if (now - lastSweepAt < 60000) return;
    lastSweepAt = now;
    try {
      await db.query(SQL.expire);
    } catch (err) {
      lastSweepAt = 0;
      throw err;
    }
  }

  async function approverIsStaff(approverAccountId) {
    if (!approverAccountId || typeof deps.isAdmin !== 'function') return false;
    try {
      return await deps.isAdmin(approverAccountId) === true;
    } catch {
      return false;
    }
  }

  async function withSavepoint(client, name, fn) {
    if (!/^[a-z_]+$/.test(name)) throw new Error('Invalid savepoint');
    await client.query(`SAVEPOINT ${name}`);
    try {
      const result = await fn();
      await client.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (err) {
      await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      throw err;
    }
  }

  async function copySnapshot(db, sessionId, snapshot, keyholderId) {
    await db.query(SQL.copyPriorSnapshot, [
      sessionId,
      JSON.stringify(storedRules(snapshot)),
      keyholderId || null
    ]);
  }

  async function prepareSeed(accountId, lockId) {
    const id = String(lockId || '').trim();
    if (!STEAM_ID_RE.test(String(accountId || '')) || !id) return null;
    const authority = await reliefAuthority({ account_id: accountId, chaster_lock_id: id }, null);
    return { lockId: id, authority };
  }

  async function carrySnapshot(db, sessionId, accountId, prepared) {
    const existing = await db.query(SQL.rules, [sessionId]);
    if (existing.rows[0]?.snapshot != null) return;
    const lockRow = await db.query(SQL.sessionLock, [sessionId]);
    const lockId = String(lockRow.rows[0]?.chaster_lock_id || '').trim();
    const prior = await db.query(SQL.priorRules, [sessionId]);
    const priorRow = prior.rows[0] || null;
    const preparedLock = String(prepared?.lockId || '');
    const authority = !lockId
      ? null
      : (prepared && preparedLock === lockId && prepared.authority
        ? prepared.authority
        : await reliefAuthority({ account_id: accountId, chaster_lock_id: lockId }, null));
    const liveKeyholder = authority?.ok === true && authority.selfLock !== true
      ? (authority.keyholderId || null)
      : null;
    if (priorRow) {
      await copySnapshot(db, sessionId, priorRow.snapshot, liveKeyholder || priorRow.keyholder_chaster_id || null);
      return;
    }
    if (liveKeyholder) {
      const same = await db.query(SQL.keyholderSnapshot, [accountId, liveKeyholder, sessionId]);
      if (same.rows[0]) {
        await copySnapshot(db, sessionId, same.rows[0].snapshot, liveKeyholder);
        return;
      }
    }
    const verified = !lockId || authority?.ok === true;
    if (!verified) {
      const newest = await db.query(SQL.newestKeyholderSnapshot, [accountId, sessionId]);
      if (newest.rows[0]) {
        await copySnapshot(db, sessionId, newest.rows[0].snapshot, newest.rows[0].keyholder_chaster_id);
        return;
      }
    }
    const account = await db.query(SQL.accountRules, [accountId]);
    await db.query(SQL.fillSnapshot, [
      sessionId,
      JSON.stringify(storedRules(account.rows[0]?.rules)),
      liveKeyholder
    ]);
  }

  async function seedParticipant(client, sessionId, accountId, prepared) {
    if (!STEAM_ID_RE.test(String(accountId || ''))) return;
    try {
      await withSavepoint(client, 'garrys_lock_seed', async () => {
        await client.query(SQL.seed, [sessionId, accountId]);
        await carrySnapshot(client, sessionId, accountId, prepared);
      });
    } catch (err) {
      if (!missingSchema(err)) throw err;
    }
  }

  async function authenticateServer(db, meta) {
    const secret = String(meta?.serverSecret || '');
    if (!secret) return null;
    const hash = hashServerSecret(secret);
    const found = await db.query(SQL.serverByHash, [hash]);
    const row = found.rows[0];
    if (!row || !secretsMatch(hash, row.secret_hash)) return null;
    await db.query(SQL.touchServer, [row.server_key, cleanHostname(meta?.hostname)]);
    return row;
  }

  function serverTrustsSession(server, session) {
    if (server?.verified !== true || !server.account_id || !session?.account_id) return false;
    if (server.account_id === session.account_id) return false;
    if (server.verified_by && server.verified_by === session.account_id) return false;
    return true;
  }

  async function reliefAuthority(session, approverAccountId) {
    const chasterClient = deps.chasterClient;
    if (!session?.chaster_lock_id || !chasterClient || typeof chasterClient.getLock !== 'function') {
      return { ok: false, reason: 'missing_authority_input' };
    }
    const cacheKey = `${session.account_id}\0${session.chaster_lock_id}\0`;
    const clock = Date.now();
    if (!approverAccountId) {
      const hit = lockCache.get(cacheKey);
      if (hit && clock - hit.at < 30000) return hit.value;
    }
    let value;
    try {
      value = await resolveReliefAuthority({
        db: deps.pool,
        chasterClient,
        wearerAccountId: session.account_id,
        approverAccountId: approverAccountId || null,
        lockId: session.chaster_lock_id,
        isAdmin: deps.isAdmin
      });
    } catch {
      value = { ok: false, reason: 'lock_fetch_failed' };
    }
    if (!approverAccountId && value?.reason !== 'lock_fetch_failed') {
      if (lockCache.size >= 500) lockCache.clear();
      lockCache.set(cacheKey, { at: clock, value });
    }
    return value;
  }

  async function limitReason(client, sessionId, rule, steamId) {
    const minutes = Math.floor(Number(rule.minutes) || 0);
    if (minutes < 1 || minutes > maxMinutes()) return 'above the server minute limit';
    const cooldown = Math.max(0, Math.floor(Number(rule.cooldown_s) || 0));
    if (cooldown > 0) {
      const recent = await client.query(SQL.cooldown, [sessionId, rule.id, steamId || '', cooldown]);
      if (recent.rows.length) return 'cooldown';
    }
    const cap = capPerHour(rule);
    if (cap !== 0) {
      const count = await client.query(SQL.ruleCount, [sessionId, rule.id]);
      if ((Number(count.rows[0]?.count) || 0) >= cap) return 'hourly cap';
    }
    const used = await client.query(SQL.hourSum, [sessionId, rule.action]);
    if ((Number(used.rows[0]?.minutes) || 0) + minutes > hourCapMinutes(rule.action)) return 'server hourly backstop';
    return '';
  }

  async function recordAudit(client, session, eventName, payload) {
    if (typeof deps.recordAudit !== 'function') return;
    try {
      await withSavepoint(client, 'garrys_lock_audit', () => deps.recordAudit(client, session.id, eventName, payload));
    } catch {
      // The public audit log is best-effort. A future RLS denial there must not drop the rules write.
    }
  }

  async function recordOne(client, session, event, context, pendingApply) {
    if (event.overflow || !EVENT_RE.test(event.name)) {
      return { id: event.id, disposition: 'rejected', consequences: [] };
    }
    const steamId = STEAM_ID_RE.test(event.steamId) ? event.steamId : '';
    const scoped = eventNeedsPlayer(event.name, steamId);
    if (scoped && !context.opted.has(steamId)) {
      return { id: event.id, disposition: 'ignored', consequences: [] };
    }
    const payload = stripForeignSteamIds(sanitizePayload(event.payload), context.opted);
    const storedSteam = scoped ? steamId : null;
    const inserted = await client.query(SQL.insertEvent, [
      session.id,
      event.id,
      event.name,
      storedSteam,
      context.gamemode,
      context.variant,
      JSON.stringify(payload)
    ]);
    if (!inserted.rows[0]) return { id: event.id, disposition: 'duplicate', consequences: [] };
    await recordAudit(client, session, event.name, {
      gamemode: context.gamemode,
      variant: context.variant,
      steamId: storedSteam || ''
    });
    const consequences = [];
    for (const rule of context.rules) {
      if (!ruleMatches(rule, { name: event.name, gamemode: context.gamemode, payload })) continue;
      const blocked = await limitReason(client, session.id, rule, storedSteam || '');
      const fetchFailed = context.authority?.reason === 'lock_fetch_failed';
      const decision = blocked
        ? { status: 'skipped', reason: blocked }
        : decideStatus(rule, context.serverVerified, {
          keyholderHeld: fetchFailed || (context.authority.ok === true && context.authority.selfLock !== true),
          keyholderVerified: fetchFailed || context.authority.ok === true,
          reason: fetchFailed ? undefined : context.authority.reason
        });
      const awaitingClaim = decision.status === 'apply';
      const status = awaitingClaim ? 'pending_approval' : decision.status;
      const keyholderChasterId = rule.action === 'remove_time' && context.authority?.ok === true && context.authority.selfLock !== true
        ? (context.authority.keyholderId || null)
        : null;
      const row = await client.query(SQL.insertConsequence, [
        session.id,
        inserted.rows[0].id,
        rule.id,
        rule.action,
        rule.minutes,
        rule.minutes * 60,
        status,
        decision.reason,
        storedSteam,
        keyholderChasterId
      ]);
      const item = publicConsequence(row.rows[0], rule, event.name);
      consequences.push(item);
      if (awaitingClaim) pendingApply.push({
        session,
        item,
        actorAccountId: null,
        tokenAccountId: session.account_id,
        lockId: context.lockId
      });
    }
    return { id: event.id, disposition: 'recorded', consequences };
  }

  async function markFinished(item, status, reason) {
    const finished = await deps.pool.query(SQL.finishConsequence, [item.id, status, reason]).catch(() => ({ rows: [] }));
    item.status = finished.rows[0] ? status : 'apply_unknown';
    return true;
  }

  async function runApply(job) {
    const { session, item, actorAccountId, tokenAccountId } = job;
    const claimed = await deps.pool.query(SQL.claim, [item.id, session.id, actorAccountId || null, job.lockId]);
    const row = claimed.rows[0];
    if (!row) return false;
    item.action = row.action;
    item.minutes = Number(row.minutes) || 0;
    item.status = 'applying';
    const relief = item.action === 'remove_time';
    if (!session.chaster_lock_id || (relief && !tokenAccountId)) {
      return markFinished(item, 'failed', session.chaster_lock_id ? 'no chaster token' : 'no chaster lock');
    }
    try {
      const extension = !relief && typeof deps.findExtensionSession === 'function'
        ? await deps.findExtensionSession(session.account_id, session.chaster_lock_id)
        : null;
      await deps.applyAction(
        relief ? tokenAccountId : session.account_id,
        session.chaster_lock_id,
        { name: item.action, seconds: item.minutes * 60 },
        extension?.session_id || null
      );
      return markFinished(item, 'applied', item.action === 'remove_time' ? 'verified server' : 'penalty');
    } catch (err) {
      const reason = String(err?.message || 'Chaster did not confirm').slice(0, 180);
      return markFinished(item, isUnknownChasterOutcome(err) ? 'apply_unknown' : 'failed', reason);
    }
  }

  async function ingest(session, body, meta = {}) {
    const prepared = prepareBatch(body);
    const client = await deps.pool.connect();
    const pendingApply = [];
    let results = [];
    try {
      const server = await authenticateServer(client, meta);
      if (!server) return { status: 401, body: { error: "Invalid Garry's Lock server secret" } };
      const lockId = session.chaster_lock_id;
      const authority = await reliefAuthority(session, null);
      await client.query('BEGIN');
      await client.query(SQL.lock, [`garrys-lock:${session.id}`]);
      await sweepStaleApplies(deps.pool);
      const optedRows = await client.query(SQL.opted, [session.id]);
      const rulesRow = await client.query(SQL.rules, [session.id]);
      if (authority?.ok === true && authority.selfLock !== true && authority.keyholderId) {
        await client.query(SQL.rememberKeyholder, [session.id, authority.keyholderId]);
      }
      const context = {
        opted: new Set(optedRows.rows.map(row => row.steam_id)),
        rules: effectiveRules(rulesRow.rows[0]),
        serverVerified: serverTrustsSession(server, session) && authority.ok === true && authority.selfLock === true,
        authority,
        lockId,
        gamemode: prepared.gamemode,
        variant: prepared.variant
      };
      results = [];
      for (const event of prepared.events) {
        results.push(await recordOne(client, session, event, context, pendingApply));
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (missingSchema(err)) return { status: 503, body: { error: "Garry's Lock rules are not installed yet" } };
      throw err;
    } finally {
      client.release();
    }
    for (const job of pendingApply) await runApply(job);
    return { status: 200, body: { success: true, results } };
  }

  async function dispatchBridgeEvent(session, body, meta = {}) {
    if (session?.game_id === 'gmod') return ingest(session, body, meta);
    const eventType = String(body?.eventType || 'event').toLowerCase().replace(/[^a-z0-9_.:-]/g, '').slice(0, 60) || 'event';
    const payload = body?.payload && typeof body.payload === 'object' ? body.payload : {};
    if (typeof deps.recordAudit !== 'function') throw httpError(500, 'Could not record Locked Launch event');
    await deps.recordAudit(deps.pool, session.id, eventType, payload);
    return { status: 200, body: { success: true } };
  }

  async function bridgeExtras(session, meta = {}) {
    const empty = { optedIn: [], rules: [], lastConsequence: null };
    try {
      const server = await authenticateServer(deps.pool, meta);
      if (!server) return empty;
      const [opted, rules, last] = await Promise.all([
        deps.pool.query(SQL.opted, [session.id]),
        deps.pool.query(SQL.rules, [session.id]),
        deps.pool.query(SQL.lastConsequence, [session.id])
      ]);
      const row = last.rows[0];
      return {
        optedIn: opted.rows.map(entry => entry.steam_id),
        rules: summarizeRules(effectiveRules(rules.rows[0])),
        lastConsequence: row ? {
          action: row.action,
          minutes: Number(row.minutes) || 0,
          status: row.status,
          event: row.event_name || ''
        } : null
      };
    } catch (err) {
      if (missingSchema(err)) return empty;
      throw err;
    }
  }

  async function statusForSteam(steamId) {
    if (!STEAM_ID_RE.test(String(steamId || ''))) return null;
    try {
      const session = await deps.pool.query(SQL.statusSession, [steamId]);
      if (!session.rows[0]) return null;
      let ruleCount = 0;
      try {
        const rules = await deps.pool.query(SQL.statusRules, [session.rows[0].id]);
        ruleCount = Number(rules.rows[0]?.count) || 0;
      } catch (err) {
        if (!missingSchema(err)) throw err;
      }
      return { active: true, ruleCount };
    } catch (err) {
      if (!missingSchema(err)) throw err;
      const owned = await deps.pool.query(SQL.statusOwned, [steamId]);
      return owned.rows[0] ? { active: true, ruleCount: 0 } : null;
    }
  }

  function mayApprove(authority) {
    return authority?.ok === true && authority.authorized === true && Boolean(authority.tokenAccountId);
  }

  async function localActor(session, accountId) {
    if (session.account_id === accountId) return 'wearer';
    if (await approverIsStaff(accountId)) return 'admin';
    let linked = null;
    try {
      linked = await linkedChasterId(deps.pool, accountId);
    } catch {
      linked = null;
    }
    if (!linked) return '';
    const found = await deps.pool.query(SQL.keyholderActor, [session.id, linked]);
    return found.rows[0] ? 'keyholder' : '';
  }

  async function requireOwnerSession(req) {
    const id = sessionIdOrThrow(req.params?.id);
    const result = await deps.pool.query(SQL.ownedSession, [id, req.steamId]);
    const session = result.rows[0];
    if (!session || session.game_id !== 'gmod') throw httpError(404, 'Locked Launch session not found');
    return session;
  }

  async function loadGmodSession(req) {
    const id = sessionIdOrThrow(req.params?.id);
    const result = await deps.pool.query(SQL.anySession, [id]);
    const session = result.rows[0];
    if (!session || session.game_id !== 'gmod') throw httpError(404, 'Locked Launch session not found');
    return session;
  }

  async function requireVisibleSession(req) {
    const session = await loadGmodSession(req);
    const lockId = session.chaster_lock_id;
    const actor = await localActor(session, req.steamId);
    if (!actor) throw httpError(404, 'Locked Launch session not found');
    session.checkedLockId = lockId;
    session.actor = actor;
    return session;
  }

  function sendError(res, err, fallback) {
    const status = Number(err?.statusCode) || 500;
    if (status >= 500) console.error("Garry's Lock request failed:", err?.message || err);
    if (missingSchema(err)) {
      res.status(503).json({ error: "Garry's Lock rules are not installed yet" });
      return;
    }
    res.status(status).json({
      error: status >= 500 && err?.statusCode !== 503 ? fallback : err.message
    });
  }

  function begin(res) {
    res.setHeader('Cache-Control', 'no-store');
  }

  async function requireRulesAccess(req, write) {
    const id = sessionIdOrThrow(req.params?.id);
    const result = await deps.pool.query(SQL.anySession, [id]);
    const session = result.rows[0];
    if (!session || session.game_id !== 'gmod') throw httpError(404, 'Locked Launch session not found');
    let storedKeyholderId = null;
    if (write) {
      const held = await deps.pool.query(SQL.heldKeyholder, [session.id]);
      storedKeyholderId = String(held.rows[0]?.keyholder_chaster_id || '').trim() || null;
      if (storedKeyholderId && session.account_id === req.steamId) throw httpError(403, RULES_WEARER);
    }
    const actor = await localActor(session, req.steamId);
    if (!actor) throw httpError(404, 'Locked Launch session not found');
    if (!write) return session;
    const authority = await reliefAuthority(session, req.steamId);
    if (authority?.reason === 'lock_fetch_failed') throw httpError(503, RULES_WAIT);
    if (authority?.ok !== true) throw httpError(403, RULES_UNVERIFIED);
    if (session.account_id === req.steamId && authority.selfLock !== true) throw httpError(403, RULES_WEARER);
    const storedKeeper = actor === 'keyholder' && Boolean(storedKeyholderId) && authority.selfLock === true;
    if (!mayApprove(authority) && !storedKeeper) {
      if (session.account_id === req.steamId) throw httpError(403, RULES_WEARER);
      throw httpError(404, 'Locked Launch session not found');
    }
    session.rulesLock = storedKeyholderId ? 'keyholder' : (authority.selfLock === true ? 'self' : 'keyholder');
    session.approverRole = storedKeeper ? 'keyholder' : authority.approverRole;
    session.storedKeyholderId = storedKeyholderId || (authority.selfLock === true ? null : (authority.keyholderId || null));
    return session;
  }

  async function httpGetRules(req, res) {
    begin(res);
    try {
      const session = await requireRulesAccess(req, false);
      const rules = await deps.pool.query(SQL.rules, [session.id]);
      res.json({ rules: effectiveRules(rules.rows[0]) });
    } catch (err) {
      sendError(res, err, "Could not load Garry's Lock rules");
    }
  }

  async function httpPutRules(req, res) {
    begin(res);
    try {
      const session = await requireRulesAccess(req, true);
      const rules = normalizeRules(req.body?.rules);
      const stored = await deps.pool.query(SQL.rules, [session.id]);
      const current = effectiveRules(stored.rows[0]);
      if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'expected')) {
        if (!Array.isArray(req.body.expected) || JSON.stringify(normalizeRules(req.body.expected)) !== JSON.stringify(normalizeRules(current))) {
          throw httpError(409, RULES_CONFLICT);
        }
      }
      if (session.rulesLock === 'keyholder') {
        const keyholder = session.approverRole === 'keyholder';
        if (rulesLoosen(rules, current) && !(keyholder && req.body?.approveLoosening === true)) {
          throw httpError(403, RULES_LOOSEN);
        }
      }
      const previous = stored.rows[0]?.snapshot == null ? null : JSON.stringify(storedRules(stored.rows[0].snapshot));
      const saved = await deps.pool.query(SQL.upsertRules, [session.id, JSON.stringify(rules), previous]);
      if (!saved.rows[0]) throw httpError(409, RULES_CONFLICT);
      if (session.storedKeyholderId) {
        await deps.pool.query(SQL.rememberKeyholder, [session.id, session.storedKeyholderId]);
      }
      res.json({ success: true, rules });
    } catch (err) {
      sendError(res, err, "Could not save Garry's Lock rules");
    }
  }

  async function httpPutAccountRules(req, res) {
    begin(res);
    try {
      const rules = normalizeRules(req.body?.rules);
      let held;
      try {
        held = await deps.pool.query(SQL.anyKeyholder, [req.steamId]);
      } catch (err) {
        if (missingSchema(err)) throw err;
        throw httpError(503, RULES_WAIT);
      }
      const config = await deps.pool.query(SQL.lockConfig, [req.steamId]);
      const lockId = String(config.rows[0]?.chaster_lock_id || '').trim();
      if (!lockId && held.rows[0]) throw httpError(403, RULES_WEARER);
      if (lockId) {
        const authority = await reliefAuthority({ account_id: req.steamId, chaster_lock_id: lockId }, req.steamId);
        if (authority?.reason === 'lock_fetch_failed') throw httpError(503, RULES_WAIT);
        if (authority?.ok !== true) throw httpError(403, RULES_UNVERIFIED);
        if (authority.selfLock !== true) throw httpError(403, RULES_WEARER);
      }
      await deps.pool.query(SQL.saveAccountRules, [req.steamId, JSON.stringify(rules)]);
      res.json({ success: true, rules });
    } catch (err) {
      sendError(res, err, "Could not save Garry's Lock rules");
    }
  }

  async function httpStatus(req, res) {
    begin(res);
    try {
      const owned = await deps.pool.query(SQL.statusOwned, [req.steamId]);
      const ownedId = owned.rows[0]?.id || null;
      const ownedRules = ownedId ? await deps.pool.query(SQL.rules, [ownedId]) : { rows: [] };
      let linked = null;
      try { linked = await linkedChasterId(deps.pool, req.steamId); } catch { linked = null; }
      const held = linked ? await deps.pool.query(SQL.keyholderSession, [linked]) : { rows: [] };
      const heldId = held.rows[0]?.id || null;
      const heldRules = heldId ? await deps.pool.query(SQL.rules, [heldId]) : { rows: [] };
      let pendingInvites = [];
      try {
        const invited = await deps.pool.query(SQL.pendingInvites, [req.steamId]);
        pendingInvites = invited.rows.map(row => ({ sessionId: row.session_id }));
      } catch (err) {
        if (!missingSchema(err)) throw err;
      }
      res.json({
        sessionId: ownedId,
        snapshot: effectiveRules(ownedRules.rows[0]),
        keyholderSessionId: heldId,
        keyholderSnapshot: heldId ? effectiveRules(heldRules.rows[0]) : [],
        pendingInvites
      });
    } catch (err) {
      sendError(res, err, "Could not load Garry's Lock status");
    }
  }

  async function httpGetParticipants(req, res) {
    begin(res);
    try {
      const session = await requireOwnerSession(req);
      const rows = await deps.pool.query(SQL.listParticipants, [session.id]);
      res.json({
        participants: rows.rows.map(row => ({
          steamId: row.steam_id,
          optedIn: row.opted_in !== false,
          createdAt: row.created_at
        }))
      });
    } catch (err) {
      sendError(res, err, "Could not load Garry's Lock players");
    }
  }

  async function httpPostParticipant(req, res) {
    begin(res);
    try {
      const session = await requireOwnerSession(req);
      const steamId = String(req.body?.steamId || '');
      if (!STEAM_ID_RE.test(steamId)) throw httpError(400, 'Enter a SteamID64 beginning with 7656119');
      const optedIn = steamId === req.steamId;
      await carrySnapshot(deps.pool, session.id, session.account_id);
      await deps.pool.query(SQL.addParticipant, [session.id, steamId, optedIn]);
      res.json({ success: true, steamId, optedIn, pending: !optedIn });
    } catch (err) {
      sendError(res, err, "Could not add that player");
    }
  }

  async function httpConfirmParticipant(req, res) {
    begin(res);
    try {
      const id = sessionIdOrThrow(req.params?.id);
      const steamId = String(req.steamId || '');
      if (!STEAM_ID_RE.test(steamId)) throw httpError(400, 'Sign in with a Steam account before confirming');
      const result = await deps.pool.query(SQL.anySession, [id]);
      const session = result.rows[0];
      if (!session || session.game_id !== 'gmod' || !['created', 'active'].includes(session.status)) {
        throw httpError(404, 'Locked Launch session not found');
      }
      const updated = await deps.pool.query(SQL.confirmParticipant, [session.id, steamId]);
      if (!updated.rows[0]) throw httpError(404, 'Ask the session owner to add your SteamID before confirming');
      res.json({ success: true, steamId, optedIn: true });
    } catch (err) {
      sendError(res, err, 'Could not confirm that player');
    }
  }

  async function httpDeleteParticipant(req, res) {
    begin(res);
    try {
      const session = await requireOwnerSession(req);
      const steamId = String(req.params?.steamId || '');
      if (!STEAM_ID_RE.test(steamId)) throw httpError(400, 'Enter a SteamID64 beginning with 7656119');
      await deps.pool.query(SQL.removeParticipant, [session.id, steamId]);
      res.json({ success: true, steamId });
    } catch (err) {
      sendError(res, err, "Could not remove that player");
    }
  }

  function consequenceJson(row) {
    return {
      id: row.id,
      action: row.action,
      minutes: Number(row.minutes) || 0,
      status: row.status,
      reason: row.reason || '',
      ruleId: row.rule_id,
      event: row.event_name || '',
      createdAt: row.created_at
    };
  }

  async function httpGetConsequences(req, res) {
    begin(res);
    try {
      const session = await requireVisibleSession(req);
      const rows = await deps.pool.query(SQL.listConsequences, [session.id]);
      res.json({ consequences: rows.rows.map(consequenceJson) });
    } catch (err) {
      sendError(res, err, "Could not load Garry's Lock consequences");
    }
  }

  async function httpApprove(req, res) {
    begin(res);
    try {
      const session = await requireVisibleSession(req);
      const lockId = session.checkedLockId;
      const authority = await reliefAuthority(session, req.steamId);
      if (authority?.reason === 'lock_fetch_failed') throw httpError(503, CHASTER_WAIT);
      if (!mayApprove(authority)) {
        throw httpError(403, 'Only the Chaster keyholder or an admin can approve time removal');
      }
      const id = String(req.params?.consequenceId || '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw httpError(404, 'Consequence not found');
      await sweepStaleApplies(deps.pool);
      const item = { id, action: '', minutes: 0, status: 'pending_approval' };
      const claimed = await runApply({
        session,
        item,
        actorAccountId: req.steamId,
        tokenAccountId: authority.tokenAccountId,
        lockId
      });
      if (!claimed) throw httpError(409, 'That consequence is no longer waiting for approval');
      res.json({
        success: item.status === 'applied',
        consequence: { id: item.id, action: item.action, minutes: item.minutes, status: item.status }
      });
    } catch (err) {
      sendError(res, err, "Could not apply that consequence");
    }
  }

  async function httpReject(req, res) {
    begin(res);
    try {
      const session = await requireVisibleSession(req);
      const authority = await reliefAuthority(session, req.steamId);
      if (authority?.reason === 'lock_fetch_failed') throw httpError(503, CHASTER_WAIT);
      if (!mayApprove(authority)) {
        if (session.actor === 'wearer' || session.actor === 'admin') {
          throw httpError(403, 'Only the Chaster keyholder or an admin can approve time removal');
        }
        throw httpError(404, 'Locked Launch session not found');
      }
      const id = String(req.params?.consequenceId || '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw httpError(404, 'Consequence not found');
      const rejected = await deps.pool.query(SQL.reject, [id, session.id, req.steamId]);
      if (!rejected.rows[0]) throw httpError(409, 'That consequence is no longer waiting for approval');
      res.json({ success: true, consequence: { id, status: 'rejected' } });
    } catch (err) {
      sendError(res, err, "Could not reject that consequence");
    }
  }

  async function httpRegisterServer(req, res) {
    begin(res);
    try {
      const accountId = String(req.steamId || '');
      if (!STEAM_ID_RE.test(accountId)) throw httpError(400, 'Sign in with a Steam account before registering a server');
      if (registrationCoolingDown(accountId)) throw httpError(429, SERVER_RATE_ERROR);
      const secret = crypto.randomBytes(24).toString('base64url');
      const serverKey = crypto.randomUUID();
      const client = await deps.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(SQL.lock, [`garrys-lock-servers:${accountId}`]);
        const existing = await client.query(SQL.countServers, [accountId]);
        if ((Number(existing.rows[0]?.count) || 0) >= SERVER_CAP) throw httpError(409, SERVER_CAP_ERROR);
        await client.query(SQL.insertServer, [serverKey, accountId, hashServerSecret(secret), cleanHostname(req.body?.hostname)]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      res.json({
        serverId: serverKey,
        secret,
        hint: 'Copy this server secret now. It is stored only as a hash and is not shown again.'
      });
    } catch (err) {
      sendError(res, err, "Could not register that game server");
    }
  }

  async function httpVerifyServer(req, res) {
    begin(res);
    try {
      const admin = typeof deps.isAdmin === 'function' && await deps.isAdmin(req.steamId);
      if (!admin) throw httpError(403, 'Only an admin can verify a game server');
      const serverKey = cleanServerKey(req.params?.serverKey);
      if (!serverKey) throw httpError(400, 'Server id must be 8 to 64 letters, numbers, underscores, or dashes');
      const current = await deps.pool.query(SQL.serverByKey, [serverKey]);
      const server = current.rows[0];
      if (!server) throw httpError(404, 'Register the game server before verifying it');
      const worn = await deps.pool.query(SQL.wornSession, [req.steamId]);
      if (server.account_id === req.steamId || worn.rows[0]) {
        throw httpError(403, 'An admin cannot verify a server they own or wear a session on');
      }
      const verified = req.body?.verified === true;
      const updated = await deps.pool.query(SQL.verifyServer, [serverKey, verified, req.steamId]);
      if (!updated.rows[0]) throw httpError(404, 'Register the game server before verifying it');
      res.json({ success: true, serverKey, verified: updated.rows[0].verified === true, accountId: updated.rows[0].account_id });
    } catch (err) {
      sendError(res, err, 'Could not update the game server');
    }
  }

  return {
    SQL,
    prepareSeed,
    seedParticipant,
    ingest,
    dispatchBridgeEvent,
    bridgeExtras,
    statusForSteam,
    httpGetRules,
    httpPutRules,
    httpPutAccountRules,
    httpStatus,
    httpGetParticipants,
    httpPostParticipant,
    httpConfirmParticipant,
    httpDeleteParticipant,
    httpGetConsequences,
    httpApprove,
    httpReject,
    httpRegisterServer,
    httpVerifyServer
  };
}

module.exports = { createGarrysLockService, SQL, missingSchema, hashServerSecret };
