'use strict';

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
  capPerHour
} = require('./rules');

const SQL = {
  seed: `INSERT INTO chasterstrike.garrys_lock_participants (session_id, steam_id, opted_in)
         VALUES ($1, $2, true)
         ON CONFLICT (session_id, steam_id) DO UPDATE SET opted_in = true`,
  lock: 'SELECT pg_advisory_xact_lock(hashtext($1))',
  expire: `UPDATE chasterstrike.garrys_lock_consequences
           SET status = 'failed', reason = 'timed out before Chaster confirmed', updated_at = NOW()
           WHERE status = 'processing' AND updated_at < NOW() - INTERVAL '10 minutes'`,
  touchServer: `INSERT INTO chasterstrike.garrys_lock_servers (server_key, hostname, last_seen)
                VALUES ($1, NULLIF($2, ''), NOW())
                ON CONFLICT (server_key) DO UPDATE
                SET hostname = COALESCE(NULLIF(EXCLUDED.hostname, ''), chasterstrike.garrys_lock_servers.hostname),
                    last_seen = NOW()`,
  serverVerified: 'SELECT verified FROM chasterstrike.garrys_lock_servers WHERE server_key = $1',
  opted: 'SELECT steam_id FROM chasterstrike.garrys_lock_participants WHERE session_id = $1 AND opted_in = true',
  rules: 'SELECT rules FROM chasterstrike.garrys_lock_rules WHERE session_id = $1',
  lastConsequence: `SELECT c.action, c.minutes, c.status, e.event_name
                    FROM chasterstrike.garrys_lock_consequences c
                    LEFT JOIN chasterstrike.garrys_lock_events e ON e.id = c.event_id
                    WHERE c.session_id = $1
                      AND c.status IN ('applied', 'pending_approval', 'processing', 'failed')
                    ORDER BY c.created_at DESC
                    LIMIT 1`,
  insertEvent: `INSERT INTO chasterstrike.garrys_lock_events
                  (session_id, client_event_id, event_name, steam_id, gamemode, variant, payload)
                VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
                ON CONFLICT (session_id, client_event_id) DO NOTHING
                RETURNING id`,
  cooldown: `SELECT 1 FROM chasterstrike.garrys_lock_consequences
             WHERE session_id = $1 AND rule_id = $2 AND COALESCE(steam_id, '') = $3
               AND status IN ('applied', 'processing', 'pending_approval')
               AND created_at > NOW() - make_interval(secs => $4)
             LIMIT 1`,
  ruleCount: `SELECT COUNT(*)::int AS count FROM chasterstrike.garrys_lock_consequences
              WHERE session_id = $1 AND rule_id = $2
                AND status IN ('applied', 'processing', 'pending_approval')
                AND created_at > NOW() - INTERVAL '1 hour'`,
  hourSum: `SELECT COALESCE(SUM(minutes), 0)::int AS minutes FROM chasterstrike.garrys_lock_consequences
            WHERE session_id = $1 AND action = $2
              AND status IN ('applied', 'processing', 'pending_approval')
              AND created_at > NOW() - INTERVAL '1 hour'`,
  insertConsequence: `INSERT INTO chasterstrike.garrys_lock_consequences
                       (session_id, event_id, rule_id, action, minutes, seconds, status, reason, steam_id, updated_at)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
                     RETURNING id, status`,
  finishConsequence: `UPDATE chasterstrike.garrys_lock_consequences
                      SET status = $2, reason = $3, updated_at = NOW()
                      WHERE id = $1 AND status = 'processing'
                      RETURNING id`,
  upsertRules: `INSERT INTO chasterstrike.garrys_lock_rules (session_id, rules, updated_at)
                VALUES ($1, $2::jsonb, NOW())
                ON CONFLICT (session_id) DO UPDATE SET rules = EXCLUDED.rules, updated_at = NOW()`,
  listParticipants: `SELECT steam_id, opted_in, created_at FROM chasterstrike.garrys_lock_participants
                     WHERE session_id = $1 ORDER BY created_at ASC`,
  addParticipant: `INSERT INTO chasterstrike.garrys_lock_participants (session_id, steam_id, opted_in)
                   VALUES ($1, $2, true)
                   ON CONFLICT (session_id, steam_id) DO UPDATE SET opted_in = true`,
  removeParticipant: 'DELETE FROM chasterstrike.garrys_lock_participants WHERE session_id = $1 AND steam_id = $2',
  listConsequences: `SELECT c.id, c.action, c.minutes, c.status, c.reason, c.rule_id, c.created_at, e.event_name
                     FROM chasterstrike.garrys_lock_consequences c
                     LEFT JOIN chasterstrike.garrys_lock_events e ON e.id = c.event_id
                     WHERE c.session_id = $1
                     ORDER BY c.created_at DESC
                     LIMIT 40`,
  loadConsequence: 'SELECT * FROM chasterstrike.garrys_lock_consequences WHERE id = $1 AND session_id = $2',
  claim: `UPDATE chasterstrike.garrys_lock_consequences
          SET status = 'processing',
              decided_by = COALESCE($3, decided_by),
              decided_at = CASE WHEN $3 IS NULL THEN decided_at ELSE NOW() END,
              updated_at = NOW()
          WHERE id = $1 AND session_id = $2 AND status IN ('pending_approval')
          RETURNING *`,
  reject: `UPDATE chasterstrike.garrys_lock_consequences
           SET status = 'rejected', decided_by = $3, decided_at = NOW(), updated_at = NOW(), reason = 'rejected by keyholder'
           WHERE id = $1 AND session_id = $2 AND status IN ('pending_approval')
           RETURNING id, status`,
  verifyServer: `INSERT INTO chasterstrike.garrys_lock_servers (server_key, verified, verified_by, verified_at, last_seen)
                 VALUES ($1, $2, $3, CASE WHEN $2 THEN NOW() ELSE NULL END, NOW())
                 ON CONFLICT (server_key) DO UPDATE
                 SET verified = EXCLUDED.verified,
                     verified_by = EXCLUDED.verified_by,
                     verified_at = EXCLUDED.verified_at`,
  ownedSession: 'SELECT * FROM locked_launch_sessions WHERE id = $1 AND account_id = $2 LIMIT 1',
  anySession: 'SELECT * FROM locked_launch_sessions WHERE id = $1 LIMIT 1',
  keyholderIdentity: `SELECT 1 FROM auth_identities
                      WHERE account_id = $1 AND provider = 'chaster' AND provider_user_id = $2
                      LIMIT 1`,
  keyholderLinked: `SELECT 1 FROM auth_identities
                    WHERE provider = 'chaster' AND provider_user_id = $1
                    LIMIT 1`,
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
  statusRules: `SELECT COALESCE(jsonb_array_length(rules), 0)::int AS count
                FROM chasterstrike.garrys_lock_rules WHERE session_id = $1`
};

function missingSchema(err) {
  return err?.code === '42P01' || err?.code === '3F000';
}

function cleanSessionId(value) {
  return String(value || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 80);
}

function metadataObject(session) {
  const raw = session?.metadata;
  if (!raw) return {};
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) || {}; } catch { return {}; }
  }
  return typeof raw === 'object' ? raw : {};
}

function lockSnapshot(session) {
  return metadataObject(session).chaster || {};
}

function profileId(profile) {
  return String(profile?.id || '').trim();
}

function lockParties(lock) {
  const keyholderId = profileId(lock.keyholderProfile);
  const wearerId = profileId(lock.wearerProfile);
  const selfLock = !keyholderId || (Boolean(wearerId) && keyholderId === wearerId);
  return { keyholderId, wearerId, selfLock, keyholderHeld: !selfLock };
}

function storedRules(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return []; }
  }
  return Array.isArray(value) ? value.filter(rule => rule && typeof rule === 'object') : [];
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

function createGarrysLockService(deps) {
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

  async function seedParticipant(client, sessionId, accountId) {
    if (!STEAM_ID_RE.test(String(accountId || ''))) return;
    try {
      await withSavepoint(client, 'garrys_lock_seed', () => client.query(SQL.seed, [sessionId, accountId]));
    } catch (err) {
      if (!missingSchema(err)) throw err;
    }
  }

  async function touchServer(db, meta) {
    const serverKey = cleanServerKey(meta?.serverKey);
    if (!serverKey) return '';
    await db.query(SQL.touchServer, [serverKey, cleanHostname(meta?.hostname)]);
    return serverKey;
  }

  async function serverIsVerified(db, serverKey) {
    if (!serverKey) return false;
    const row = await db.query(SQL.serverVerified, [serverKey]);
    return row.rows[0]?.verified === true;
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
      const decision = blocked
        ? { status: 'skipped', reason: blocked }
        : decideStatus(rule, context.verified, { keyholderVerified: context.keyholderVerified });
      const awaitingClaim = decision.status === 'apply';
      const status = awaitingClaim ? 'pending_approval' : decision.status;
      const row = await client.query(SQL.insertConsequence, [
        session.id,
        inserted.rows[0].id,
        rule.id,
        rule.action,
        rule.minutes,
        rule.minutes * 60,
        status,
        decision.reason,
        storedSteam
      ]);
      const item = publicConsequence(row.rows[0], rule, event.name);
      consequences.push(item);
      if (awaitingClaim) pendingApply.push({ session, item, actorAccountId: null });
    }
    return { id: event.id, disposition: 'recorded', consequences };
  }

  async function runApply(job) {
    const { session, item, actorAccountId } = job;
    const claimed = await deps.pool.query(SQL.claim, [item.id, session.id, actorAccountId || null]);
    const row = claimed.rows[0];
    if (!row) return false;
    item.action = row.action;
    item.minutes = Number(row.minutes) || 0;
    item.status = 'processing';
    if (!session.chaster_lock_id) {
      await deps.pool.query(SQL.finishConsequence, [item.id, 'failed', 'no chaster lock']).catch(() => {});
      item.status = 'failed';
      return true;
    }
    try {
      const extension = typeof deps.findExtensionSession === 'function'
        ? await deps.findExtensionSession(session.account_id, session.chaster_lock_id)
        : null;
      const tokenAccount = extension?.session_id ? session.account_id : (actorAccountId || session.account_id);
      await deps.applyAction(
        tokenAccount,
        session.chaster_lock_id,
        { name: item.action, seconds: item.minutes * 60 },
        extension?.session_id || null
      );
      const finished = await deps.pool.query(SQL.finishConsequence, [item.id, 'applied', item.action === 'remove_time' ? 'verified server' : 'penalty']);
      item.status = finished.rows[0] ? 'applied' : 'failed';
    } catch (err) {
      const reason = String(err?.message || 'Chaster did not confirm').slice(0, 180);
      await deps.pool.query(SQL.finishConsequence, [item.id, 'failed', reason]).catch(() => {});
      item.status = 'failed';
    }
    return true;
  }

  async function ingest(session, body, meta = {}) {
    const prepared = prepareBatch(body);
    const client = await deps.pool.connect();
    const pendingApply = [];
    let results = [];
    try {
      await client.query('BEGIN');
      await client.query(SQL.lock, [`garrys-lock:${session.id}`]);
      await client.query(SQL.expire);
      const serverKey = await touchServer(client, meta);
      const verified = await serverIsVerified(client, serverKey);
      const optedRows = await client.query(SQL.opted, [session.id]);
      const rulesRow = await client.query(SQL.rules, [session.id]);
      const context = {
        opted: new Set(optedRows.rows.map(row => row.steam_id)),
        rules: storedRules(rulesRow.rows[0]?.rules),
        verified,
        keyholderVerified: await keyholderCanBeVerified(client, session),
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

  async function bridgeExtras(session, meta = {}) {
    const empty = { optedIn: [], rules: [], lastConsequence: null };
    try {
      await touchServer(deps.pool, meta);
      const [opted, rules, last] = await Promise.all([
        deps.pool.query(SQL.opted, [session.id]),
        deps.pool.query(SQL.rules, [session.id]),
        deps.pool.query(SQL.lastConsequence, [session.id])
      ]);
      const row = last.rows[0];
      return {
        optedIn: opted.rows.map(entry => entry.steam_id),
        rules: summarizeRules(storedRules(rules.rows[0]?.rules)),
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

  async function isStaff(accountId) {
    return typeof deps.isAdmin === 'function' && await deps.isAdmin(accountId);
  }

  async function keyholderCanBeVerified(db, session) {
    const parties = lockParties(lockSnapshot(session));
    if (!parties.keyholderHeld) return true;
    try {
      const linked = await db.query(SQL.keyholderLinked, [parties.keyholderId]);
      return linked.rows.length > 0;
    } catch {
      return false;
    }
  }

  async function isVerifiedKeyholder(accountId, keyholderId) {
    if (!keyholderId) return false;
    const identity = await deps.pool.query(SQL.keyholderIdentity, [accountId, keyholderId]);
    return identity.rows.length > 0;
  }

  async function canApprove(session, accountId) {
    if (await isStaff(accountId)) return true;
    const parties = lockParties(lockSnapshot(session));
    if (!parties.keyholderHeld) return session.account_id === accountId;
    return isVerifiedKeyholder(accountId, parties.keyholderId);
  }

  async function requireOwnerSession(req) {
    const id = cleanSessionId(req.params?.id);
    if (!id) throw httpError(404, 'Locked Launch session not found');
    const result = await deps.pool.query(SQL.ownedSession, [id, req.steamId]);
    const session = result.rows[0];
    if (!session || session.game_id !== 'gmod') throw httpError(404, 'Locked Launch session not found');
    return session;
  }

  async function requireVisibleSession(req) {
    const id = cleanSessionId(req.params?.id);
    if (!id) throw httpError(404, 'Locked Launch session not found');
    const result = await deps.pool.query(SQL.anySession, [id]);
    const session = result.rows[0];
    if (!session || session.game_id !== 'gmod') throw httpError(404, 'Locked Launch session not found');
    if (session.account_id === req.steamId) return session;
    if (await canApprove(session, req.steamId)) return session;
    throw httpError(404, 'Locked Launch session not found');
  }

  function sendError(res, err, fallback) {
    const status = Number(err?.statusCode) || 500;
    if (status >= 500) console.error("Garry's Lock request failed:", err?.message || err);
    const schema = missingSchema(err);
    res.status(schema ? 503 : status).json({
      error: schema
        ? "Garry's Lock rules are not installed yet"
        : (status >= 500 ? fallback : err.message)
    });
  }

  function begin(res) {
    res.setHeader('Cache-Control', 'no-store');
  }

  async function requireRulesAccess(req, write) {
    const id = cleanSessionId(req.params?.id);
    if (!id) throw httpError(404, 'Locked Launch session not found');
    const result = await deps.pool.query(SQL.anySession, [id]);
    const session = result.rows[0];
    if (!session || session.game_id !== 'gmod') throw httpError(404, 'Locked Launch session not found');
    if (!write && session.account_id === req.steamId) return session;
    if (await canApprove(session, req.steamId)) return session;
    if (session.account_id === req.steamId) {
      throw httpError(403, 'Only the Chaster keyholder or a staff admin can edit these rules');
    }
    throw httpError(404, 'Locked Launch session not found');
  }

  async function httpGetRules(req, res) {
    begin(res);
    try {
      const session = await requireRulesAccess(req, false);
      const rules = await deps.pool.query(SQL.rules, [session.id]);
      res.json({ rules: storedRules(rules.rows[0]?.rules) });
    } catch (err) {
      sendError(res, err, "Could not load Garry's Lock rules");
    }
  }

  async function httpPutRules(req, res) {
    begin(res);
    try {
      const session = await requireRulesAccess(req, true);
      const rules = normalizeRules(req.body?.rules);
      await deps.pool.query(SQL.upsertRules, [session.id, JSON.stringify(rules)]);
      res.json({ success: true, rules });
    } catch (err) {
      sendError(res, err, "Could not save Garry's Lock rules");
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
      await deps.pool.query(SQL.addParticipant, [session.id, steamId]);
      res.json({ success: true, steamId });
    } catch (err) {
      sendError(res, err, "Could not add that player");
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
      if (!await canApprove(session, req.steamId)) {
        throw httpError(403, 'Only the Chaster keyholder or a staff admin can approve time removal');
      }
      const id = String(req.params?.consequenceId || '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw httpError(404, 'Consequence not found');
      await deps.pool.query(SQL.expire);
      const item = { id, action: '', minutes: 0, status: 'pending_approval' };
      const claimed = await runApply({ session, item, actorAccountId: req.steamId });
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
      if (!await canApprove(session, req.steamId)) {
        throw httpError(403, 'Only the Chaster keyholder or a staff admin can approve time removal');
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

  async function httpVerifyServer(req, res) {
    begin(res);
    try {
      const admin = typeof deps.isAdmin === 'function' && await deps.isAdmin(req.steamId);
      if (!admin) throw httpError(403, 'Only an admin can verify a game server');
      const serverKey = cleanServerKey(req.params?.serverKey);
      if (!serverKey) throw httpError(400, 'Server key must be 8 to 64 letters, numbers, underscores, or dashes');
      const verified = req.body?.verified === true;
      await deps.pool.query(SQL.verifyServer, [serverKey, verified, req.steamId]);
      res.json({ success: true, serverKey, verified });
    } catch (err) {
      sendError(res, err, 'Could not update the game server');
    }
  }

  return {
    SQL,
    seedParticipant,
    ingest,
    bridgeExtras,
    statusForSteam,
    canApprove,
    httpGetRules,
    httpPutRules,
    httpGetParticipants,
    httpPostParticipant,
    httpDeleteParticipant,
    httpGetConsequences,
    httpApprove,
    httpReject,
    httpVerifyServer
  };
}

module.exports = { createGarrysLockService, SQL, missingSchema };
