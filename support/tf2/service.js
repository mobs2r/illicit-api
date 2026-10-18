'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { acceptBridgeEvent } = require('./bridge');
const { listProfileDemos } = require('./demos-tf');
const { listPlayerLogs, loadPlayerLog } = require('./logs-tf');
const { buildPlan, demoOverlapsSession, instantInSession, normalizeRules, rulesAreTighter } = require('./rules');
const { linkedChasterId, resolveReliefAuthority } = require('../chasterstrike/keyholder');
const { isReliefAdmin } = require('../chasterstrike/is-relief-admin');
const { matchText, statsText, statusText } = require('./text');

const STEAM_ID = /^7656119\d{10}$/;

function enabledByEnv(env = process.env) {
  if (env.PRODUCT_PROFILE === 'atlantis') return false;
  return !['0', 'false', 'no', 'off'].includes(String(env.TF2_DISCOVERY_ENABLED ?? 'true').trim().toLowerCase());
}

function publicMatch(row) {
  const stats = { ...(row.stats || {}) };
  delete stats.chat;
  delete stats.demoUrl;
  return {
    id: row.id,
    source: row.source,
    map: row.map_name || stats.map || '',
    playedAt: row.played_at,
    actionStatus: row.action_status,
    netSeconds: Number(row.plan?.netSeconds) || 0,
    lines: Array.isArray(row.plan?.lines) ? row.plan.lines : [],
    kills: Number(stats.kills) || 0,
    deaths: Number(stats.deaths) || 0,
    assists: Number(stats.assists) || 0,
    classes: stats.classes || {},
    weaponDeaths: stats.weaponDeaths || {},
    deathTimeline: Array.isArray(stats.deathTimeline) ? stats.deathTimeline.slice(0, 80) : []
  };
}

function createPeenFortress(deps) {
  const now = () => deps.now?.() || Date.now();
  const sleep = deps.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const minIntervalMs = Math.max(250, Math.min(60_000, Number(deps.minIntervalMs || process.env.TF2_DISCOVERY_MIN_INTERVAL_MS) || 1500));
  const cacheMs = Math.max(0, Math.min(30 * 60 * 1000, Number(deps.cacheMs || process.env.TF2_DISCOVERY_CACHE_MS) || 120_000));
  const batchSize = Math.max(1, Math.min(10, Number(deps.batchSize || process.env.TF2_DISCOVERY_BATCH) || 4));
  const maxDemoBytes = Math.min(200 * 1024 * 1024, Math.max(1024 * 1024, Number(deps.maxDemoBytes || process.env.TF2_MAX_DEMO_BYTES) || 80 * 1024 * 1024));
  const cache = new Map();
  const lockCache = new Map();
  let nextHttpAt = 0;
  let backoffUntil = 0;
  let ticking = false;
  let sweptAt = Number.NEGATIVE_INFINITY;

  function httpEnabled() {
    return deps.enabled ? deps.enabled() !== false : enabledByEnv();
  }

  async function pace() {
    if (now() < backoffUntil) throw Object.assign(new Error('logs.tf or demos.tf asked us to slow down.'), { statusCode: 429 });
    const wait = nextHttpAt - now();
    if (wait > 0) await sleep(wait);
    nextHttpAt = now() + minIntervalMs;
  }

  async function cached(key, load) {
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return hit.value;
    await pace();
    try {
      const value = await load();
      cache.set(key, { value, expires: now() + cacheMs });
      return value;
    } catch (error) {
      if (Number(error.statusCode) === 429) backoffUntil = now() + 60_000;
      throw error;
    }
  }

  async function query(sql, params) {
    return deps.pool.query(sql, params);
  }

  async function rulesFor(accountId) {
    const result = await query('SELECT config FROM chasterstrike.peen_fortress_rules WHERE account_id = $1', [accountId]);
    return normalizeRules(result.rows[0]?.config || {});
  }

  async function readSessionRules(db, sessionId) {
    const result = await db.query(
      'SELECT config, keyholder_chaster_id FROM chasterstrike.peen_fortress_session_rules WHERE session_id = $1',
      [sessionId]
    );
    return result.rows[0] || null;
  }

  function rulesRow(row) {
    if (!row?.config || typeof row.config !== 'object' || Array.isArray(row.config)) return null;
    return {
      config: row.config,
      keyholder_chaster_id: row.keyholder_chaster_id || null
    };
  }

  async function priorLockRules(db, accountId, lockId, sessionId) {
    const cleanLock = String(lockId || '').trim();
    if (!accountId || !cleanLock) return null;
    const result = await db.query(
      `SELECT r.config, COALESCE(r.keyholder_chaster_id, held.keyholder_chaster_id) AS keyholder_chaster_id
       FROM public.locked_launch_sessions s
       JOIN chasterstrike.peen_fortress_session_rules r ON r.session_id = s.id
       LEFT JOIN LATERAL (
         SELECT keyholder_chaster_id FROM chasterstrike.peen_fortress_matches
         WHERE session_id = s.id AND keyholder_chaster_id IS NOT NULL
         LIMIT 1
       ) held ON true
       WHERE s.account_id = $1 AND s.game_id = 'tf2' AND s.chaster_lock_id = $2 AND s.id <> $3
       ORDER BY s.started_at DESC NULLS LAST
       LIMIT 1`,
      [accountId, cleanLock, sessionId || '']
    );
    return rulesRow(result.rows[0]);
  }

  async function newestKeyholderSnapshot(db, accountId, keyholderId, sessionId) {
    if (!accountId) return null;
    const result = await db.query(
      `SELECT r.config, COALESCE(r.keyholder_chaster_id, held.keyholder_chaster_id) AS keyholder_chaster_id
       FROM public.locked_launch_sessions s
       JOIN chasterstrike.peen_fortress_session_rules r ON r.session_id = s.id
       LEFT JOIN LATERAL (
         SELECT keyholder_chaster_id FROM chasterstrike.peen_fortress_matches
         WHERE session_id = s.id AND keyholder_chaster_id IS NOT NULL
         LIMIT 1
       ) held ON true
       WHERE s.account_id = $1 AND s.game_id = 'tf2' AND s.id <> $3
         AND COALESCE(r.keyholder_chaster_id, held.keyholder_chaster_id) IS NOT NULL
         AND ($2::text IS NULL OR COALESCE(r.keyholder_chaster_id, held.keyholder_chaster_id) = $2)
       ORDER BY s.started_at DESC NULLS LAST
       LIMIT 1`,
      [accountId, keyholderId || null, sessionId || '']
    );
    const row = rulesRow(result.rows[0]);
    if (!row?.keyholder_chaster_id) return null;
    return row;
  }

  async function accountRulesSource(db, accountId) {
    const result = await db.query('SELECT config FROM chasterstrike.peen_fortress_rules WHERE account_id = $1', [accountId]);
    return normalizeRules(result.rows[0]?.config || {});
  }

  async function liveKeyholder(accountId, lockId) {
    if (!lockId || !deps.chasterClient || typeof deps.chasterClient.getLock !== 'function') {
      return { ok: false, skipped: true, keyholderId: null };
    }
    try {
      const classified = await reliefAuthority(accountId, null, lockId);
      if (classified?.ok === true && classified.selfLock === true) return { ok: true, keyholderId: null };
      if (classified?.ok === true && classified.selfLock === false && classified.keyholderId) {
        return { ok: true, keyholderId: classified.keyholderId };
      }
      return { ok: false, keyholderId: null, reason: classified?.reason || 'unverified' };
    } catch (_) {
      return { ok: false, keyholderId: null, reason: 'lock_fetch_failed' };
    }
  }

  async function snapshotSession(db, sessionId, accountId, lockId) {
    const runner = db && typeof db.query === 'function' ? db : deps.pool;
    if (!sessionId || !accountId) return null;
    const existing = await readSessionRules(runner, sessionId);
    if (existing?.config) return normalizeRules(existing.config);
    const prior = await priorLockRules(runner, accountId, lockId, sessionId);
    const live = await liveKeyholder(accountId, lockId);
    let rules;
    let keyholderId = null;
    const priorHoldsKeyholder = Boolean(prior?.keyholder_chaster_id);
    if (prior && priorHoldsKeyholder) {
      rules = normalizeRules(prior.config);
      keyholderId = live.keyholderId || prior.keyholder_chaster_id;
    } else if (prior && live.ok && !live.keyholderId) {
      rules = normalizeRules(prior.config);
    } else if (live.ok && live.keyholderId) {
      const shared = await newestKeyholderSnapshot(runner, accountId, live.keyholderId, sessionId);
      rules = shared ? normalizeRules(shared.config) : await accountRulesSource(runner, accountId);
      keyholderId = live.keyholderId;
    } else if (live.ok) {
      rules = await accountRulesSource(runner, accountId);
    } else if (!live.skipped && lockId) {
      const error = new Error('Chaster could not be reached, so this session was not started.');
      error.statusCode = 503;
      throw error;
    } else if (prior) {
      rules = normalizeRules(prior.config);
      keyholderId = prior.keyholder_chaster_id || null;
    } else {
      rules = await accountRulesSource(runner, accountId);
    }
    await runner.query(
      `INSERT INTO chasterstrike.peen_fortress_session_rules (session_id, config, keyholder_chaster_id)
       VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (session_id) DO NOTHING`,
      [sessionId, JSON.stringify(rules), keyholderId]
    );
    const stored = await readSessionRules(runner, sessionId);
    return normalizeRules(stored?.config || rules);
  }

  async function rulesForSession(session) {
    if (!session?.id) return rulesFor(session?.account_id);
    return snapshotSession(deps.pool, session.id, session.account_id, session.chaster_lock_id);
  }

  function actionStatus(plan, lockId) {
    if (!plan?.actions?.length || !lockId) return plan?.actions?.length ? 'skipped' : (plan?.status || 'skipped');
    return plan.autoActions?.length ? 'pending' : plan.status;
  }

  function removalActions(plan) {
    if (Array.isArray(plan?.heldActions) && plan.heldActions.length) return plan.heldActions;
    return (Array.isArray(plan?.actions) ? plan.actions : []).filter(action => action?.name === 'remove_time');
  }

  async function claimMatch(id, states, lockId) {
    const cleanLockId = String(lockId || '').trim();
    if (!cleanLockId) return null;
    const allowed = (Array.isArray(states) ? states : []).filter(state => state !== 'apply_unknown' && state !== 'apply_failed');
    if (!allowed.length) return null;
    const result = await query(
      `UPDATE chasterstrike.peen_fortress_matches AS m
       SET action_status = 'applying', claimed_at = NOW()
       FROM locked_launch_sessions s
       WHERE m.id = $1 AND m.session_id = s.id
         AND s.chaster_lock_id = $3
         AND m.action_status = ANY($2::text[])
         AND m.action_status NOT IN ('apply_unknown', 'apply_failed')
       RETURNING m.id, m.account_id, m.plan, m.applied_actions, m.keyholder_chaster_id, s.chaster_lock_id`,
      [id, allowed, cleanLockId]
    );
    return result.rows[0] || null;
  }

  function applyFailureStatus(error, appliedCount) {
    if (appliedCount) return 'partial';
    const code = Number(error?.statusCode) || 0;
    if (code === 502 || code === 503 || code === 504 || ['ETIMEDOUT', 'ECONNRESET', 'ABORT_ERR'].includes(error?.code)) return 'apply_unknown';
    return 'apply_failed';
  }

  async function writeOutcome(id, status, applied, errorText) {
    const result = await query(
      `UPDATE chasterstrike.peen_fortress_matches
       SET action_status = $2, applied_actions = $3::jsonb,
           applied_at = CASE WHEN $2 = 'applied' THEN NOW() ELSE applied_at END,
           action_error = $4
       WHERE id = $1 AND action_status = 'applying'
       RETURNING id`,
      [id, status, JSON.stringify(applied || []), errorText]
    );
    return Boolean(result.rows[0]);
  }

  async function remember(match) {
    const inserted = await query(
      `INSERT INTO chasterstrike.peen_fortress_matches (
         session_id, account_id, steam_id, source, external_id, map_name, played_at, demo_sha256, stats, plan, action_status, keyholder_chaster_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12)
       ON CONFLICT (account_id, source, external_id) DO NOTHING
       RETURNING id`,
      [
        match.sessionId, match.accountId, match.steamId, match.source, match.externalId,
        match.map || null, match.playedAt ? new Date(match.playedAt * 1000) : null, match.sha256 || null,
        JSON.stringify(match.stats || {}), JSON.stringify(match.plan || {}), match.status, match.keyholderChasterId || null
      ]
    );
    if (!inserted.rows.length) return null;
    const id = inserted.rows[0].id;
    const relief = (match.plan.autoActions || []).some(action => action?.name === 'remove_time');
    if (match.status === 'pending' && relief && match.selfLock !== true) {
      await query(
        `UPDATE chasterstrike.peen_fortress_matches SET action_status = 'awaiting_approval'
         WHERE id = $1 AND action_status = 'pending'`,
        [id]
      );
      return id;
    }
    if (match.status === 'pending' && match.plan.autoActions?.length && match.lockId) {
      const claimed = await claimMatch(id, ['pending'], match.lockId);
      if (!claimed) return id;
      const applied = [];
      try {
        for (const action of match.plan.autoActions) {
          await deps.applyAction(claimed.account_id || match.accountId, claimed.chaster_lock_id || match.lockId, action);
          applied.push(action);
        }
        const status = match.plan.heldActions?.length ? 'awaiting_approval' : 'applied';
        await writeOutcome(id, status, applied, null);
      } catch (error) {
        await writeOutcome(id, applyFailureStatus(error, applied.length), applied, String(error.message || 'Chaster rejected the action').slice(0, 180)).catch(() => {});
      }
    }
    return id;
  }

  async function sessions(limit) {
    const result = await query(
      `SELECT s.id, s.account_id, s.chaster_lock_id, s.started_at, s.ended_at, s.ends_at, s.status,
              COALESCE(steam.provider_user_id, CASE WHEN s.account_id ~ '^7656119[0-9]{10}$' THEN s.account_id ELSE NULL END) AS steam_id
       FROM locked_launch_sessions s
       LEFT JOIN LATERAL (
         SELECT provider_user_id FROM auth_identities
         WHERE account_id = s.account_id AND provider = 'steam' AND provider_user_id ~ '^7656119[0-9]{10}$'
         ORDER BY last_login_at DESC NULLS LAST LIMIT 1
       ) steam ON true
       WHERE s.game_id = 'tf2' AND s.status IN ('created', 'active')
       ORDER BY s.started_at ASC
       LIMIT $1`,
      [limit]
    );
    return result.rows.filter(row => STEAM_ID.test(row.steam_id || ''));
  }

  async function sessionForSteam(steamId) {
    const result = await query(
      `SELECT s.id, s.account_id, s.chaster_lock_id, s.started_at, s.ended_at, s.ends_at, s.status,
              COALESCE(steam.provider_user_id, CASE WHEN s.account_id ~ '^7656119[0-9]{10}$' THEN s.account_id ELSE NULL END) AS steam_id
       FROM locked_launch_sessions s
       LEFT JOIN LATERAL (
         SELECT provider_user_id FROM auth_identities
         WHERE account_id = s.account_id AND provider = 'steam' AND provider_user_id ~ '^7656119[0-9]{10}$'
         ORDER BY last_login_at DESC NULLS LAST LIMIT 1
       ) steam ON true
       WHERE s.game_id = 'tf2' AND s.status IN ('created', 'active')
         AND COALESCE(steam.provider_user_id, CASE WHEN s.account_id ~ '^7656119[0-9]{10}$' THEN s.account_id ELSE NULL END) = $1
       ORDER BY s.started_at DESC LIMIT 1`,
      [steamId]
    );
    return result.rows[0] || null;
  }

  async function recent(accountId, limit = 5) {
    const result = await query(
      `SELECT id, source, map_name, played_at, stats, plan, action_status, applied_actions
       FROM chasterstrike.peen_fortress_matches
       WHERE account_id = $1 AND action_status <> 'awaiting_parse'
       ORDER BY created_at DESC LIMIT $2`,
      [accountId, limit]
    );
    return result.rows;
  }

  function selfLockOf(classified) {
    return classified?.ok === true && classified.selfLock === true;
  }

  function storedKeyholder(classified) {
    if (!selfLockOf(classified) && classified?.ok === true) return classified.keyholderId || null;
    return null;
  }

  async function sourceIsVerified(source, session) {
    if (source === 'upload') return false;
    let mark = false;
    if (typeof deps.sourceVerified === 'function') {
      try { mark = await deps.sourceVerified(source, session); } catch (_) { return false; }
    } else {
      try {
        const found = await query(
          `SELECT verified_by FROM chasterstrike.peen_fortress_verified_sources
           WHERE account_id = $1 AND source = $2 AND verified = true
           LIMIT 1`,
          [session.account_id, source]
        );
        const verifiedBy = found.rows[0]?.verified_by;
        mark = verifiedBy ? { verified: true, verifiedBy } : false;
      } catch (_) { return false; }
    }
    if (!mark || mark.verified !== true || !mark.verifiedBy) return false;
    try { return await reliefAdmin(mark.verifiedBy) === true; } catch (_) { return false; }
  }

  async function discoverSession(session) {
    if (deps.adult && await deps.adult(session.account_id) !== true) return;
    const rules = await rulesForSession(session);
    const classified = await reliefAuthority(session.account_id, null, session.chaster_lock_id);
    const selfLock = selfLockOf(classified);
    const cursor = (await query('SELECT last_log_id, last_demo_id FROM chasterstrike.peen_fortress_cursors WHERE steam_id = $1', [session.steam_id])).rows[0] || { last_log_id: 0, last_demo_id: 0 };
    const logs = await cached(`logs:${session.steam_id}`, () => listPlayerLogs(session.steam_id, { fetchImpl: deps.fetchImpl, limit: 50 }));
    let maxLog = Number(cursor.last_log_id) || 0;
    for (const item of logs) maxLog = Math.max(maxLog, item.id);
    for (const item of [...logs].reverse()) {
      if (item.id <= Number(cursor.last_log_id)) continue;
      if (!instantInSession(item.playedAt, session, now())) continue;
      const loaded = await cached(`log:${item.id}`, () => loadPlayerLog(item.id, session.steam_id, { fetchImpl: deps.fetchImpl }));
      const verified = await sourceIsVerified('logs_tf', session);
      const plan = buildPlan(loaded.stats, rules, { verified, selfLock });
      await remember({
        sessionId: session.id, accountId: session.account_id, steamId: session.steam_id, lockId: session.chaster_lock_id,
        source: 'logs_tf', externalId: `log:${item.id}`, map: loaded.stats.map, playedAt: loaded.stats.playedAt,
        stats: loaded.stats, plan, verified, selfLock, keyholderChasterId: storedKeyholder(classified),
        status: actionStatus(plan, session.chaster_lock_id)
      });
    }
    const demos = await cached(`demos:${session.steam_id}:${cursor.last_demo_id}`, () => listProfileDemos(session.steam_id, { fetchImpl: deps.fetchImpl, afterId: cursor.last_demo_id }));
    let maxDemo = Number(cursor.last_demo_id) || 0;
    for (const demo of demos) {
      maxDemo = Math.max(maxDemo, demo.id);
      if (demo.uploadedAt && !demoOverlapsSession(demo.uploadedAt, demo.duration, session, now())) continue;
      const parserReady = Boolean(deps.parserOrigin && deps.parserToken);
      if (!parserReady) {
        await remember({
          sessionId: session.id, accountId: session.account_id, steamId: session.steam_id,
          source: 'demos_tf', externalId: `demo:${demo.id}`, map: demo.map, playedAt: demo.uploadedAt,
          stats: { demoUrl: demo.url, demoId: demo.id, map: demo.map, source: 'demos_tf' },
          plan: { lines: [], netSeconds: 0, actions: [], autoActions: [], heldActions: [], status: 'awaiting_parse' },
          status: 'awaiting_parse'
        });
        continue;
      }
      const parsed = await requestParse({ demoUrl: demo.url, steamId: session.steam_id, source: 'demos_tf' });
      const verified = await sourceIsVerified('demos_tf', session);
      const plan = buildPlan(parsed.stats, rules, { verified, selfLock });
      await remember({
        sessionId: session.id, accountId: session.account_id, steamId: session.steam_id, lockId: session.chaster_lock_id,
        source: 'demos_tf', externalId: `demo:${demo.id}`, map: parsed.map, playedAt: demo.uploadedAt, sha256: parsed.sha256,
        stats: parsed.stats, plan, verified, selfLock, keyholderChasterId: storedKeyholder(classified),
        status: actionStatus(plan, session.chaster_lock_id)
      });
    }
    await query(
      `INSERT INTO chasterstrike.peen_fortress_cursors (steam_id, last_log_id, last_demo_id, last_polled_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (steam_id) DO UPDATE
       SET last_log_id = GREATEST(chasterstrike.peen_fortress_cursors.last_log_id, EXCLUDED.last_log_id),
           last_demo_id = GREATEST(chasterstrike.peen_fortress_cursors.last_demo_id, EXCLUDED.last_demo_id),
           last_polled_at = NOW()`,
      [session.steam_id, maxLog, maxDemo]
    );
  }

  async function requestParse(body) {
    const origin = String(deps.parserOrigin || process.env.TF2_DEMO_PARSER_URL || '').replace(/\/+$/, '');
    const token = deps.parserToken || process.env.TF2_DEMO_PARSER_TOKEN;
    if (!origin || !token) throw Object.assign(new Error('TF2 demo parser is not configured.'), { statusCode: 503 });
    const response = await (deps.fetchImpl || fetch)(`${origin}/parse`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout ? AbortSignal.timeout(180000) : undefined
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(String(payload.error || `Parser HTTP ${response.status}`).slice(0, 180)), { statusCode: response.status });
    return { sha256: payload.sha256, map: payload.map, stats: { ...payload.stats, source: body.source || 'demos_tf' } };
  }

  async function bridge() {
    const classifiedBySession = new Map();
    const result = await query(
      `SELECT e.id, e.event_type, e.payload, s.id AS session_id, s.account_id, s.chaster_lock_id, s.started_at, s.ended_at, s.ends_at,
              COALESCE(steam.provider_user_id, CASE WHEN s.account_id ~ '^7656119[0-9]{10}$' THEN s.account_id ELSE NULL END) AS steam_id
       FROM locked_launch_events e
       JOIN locked_launch_sessions s ON s.id = e.session_id
       LEFT JOIN LATERAL (
         SELECT provider_user_id FROM auth_identities
         WHERE account_id = s.account_id AND provider = 'steam' AND provider_user_id ~ '^7656119[0-9]{10}$'
         ORDER BY last_login_at DESC NULLS LAST LIMIT 1
       ) steam ON true
       WHERE s.game_id = 'tf2' AND e.event_type LIKE 'tf2.%'
         AND NOT EXISTS (SELECT 1 FROM chasterstrike.peen_fortress_bridge_events b WHERE b.source_event_id = e.id)
       ORDER BY e.id ASC LIMIT 40`,
      []
    );
    for (const row of result.rows) {
      if (deps.adult && await deps.adult(row.account_id) !== true) {
        await query(
          'INSERT INTO chasterstrike.peen_fortress_bridge_events (source_event_id, session_id, ignored) VALUES ($1, $2, $3) ON CONFLICT (source_event_id) DO NOTHING',
          [row.id, row.session_id, true]
        );
        continue;
      }
      const accepted = acceptBridgeEvent({ eventType: row.event_type, payload: row.payload }, row.steam_id);
      if (!accepted) {
        await query(
          'INSERT INTO chasterstrike.peen_fortress_bridge_events (source_event_id, session_id, ignored) VALUES ($1, $2, $3) ON CONFLICT (source_event_id) DO NOTHING',
          [row.id, row.session_id, true]
        );
        continue;
      }
      let rules;
      try {
        rules = await rulesForSession({
          id: row.session_id,
          account_id: row.account_id,
          chaster_lock_id: row.chaster_lock_id
        });
      } catch (error) {
        console.warn('TF2 bridge skipped an event:', String(error.message || error).slice(0, 160));
        continue;
      }
      await query(
        'INSERT INTO chasterstrike.peen_fortress_bridge_events (source_event_id, session_id, ignored) VALUES ($1, $2, $3) ON CONFLICT (source_event_id) DO NOTHING',
        [row.id, row.session_id, false]
      );
      const classKey = `${row.account_id}\0${row.chaster_lock_id || ''}`;
      if (!classifiedBySession.has(classKey)) {
        classifiedBySession.set(classKey, await reliefAuthority(row.account_id, null, row.chaster_lock_id));
      }
      const classified = classifiedBySession.get(classKey);
      const selfLock = selfLockOf(classified);
      const verified = await sourceIsVerified('bridge', row);
      const plan = buildPlan(accepted.stats, rules, { verified, selfLock });
      await remember({
        sessionId: row.session_id, accountId: row.account_id, steamId: row.steam_id, lockId: row.chaster_lock_id,
        source: 'bridge', externalId: `bridge:${row.id}`, map: '', playedAt: accepted.stats.playedAt,
        stats: accepted.stats, plan, verified, selfLock, keyholderChasterId: storedKeyholder(classified),
        status: actionStatus(plan, row.chaster_lock_id)
      });
    }
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      await sweepStaleApplying().catch(() => {});
      if (!httpEnabled()) return;
      await deps.ensureSchema?.();
      const rows = await sessions(batchSize);
      for (const session of rows) {
        try { await discoverSession(session); } catch (error) {
          if (Number(error.statusCode) === 429) break;
          console.warn('TF2 discovery skipped a session:', String(error.message || error).slice(0, 160));
        }
      }
      await bridge();
    } finally {
      ticking = false;
    }
  }

  async function adultOrThrow(accountId) {
    if (deps.adult && await deps.adult(accountId) !== true) {
      throw Object.assign(new Error('Verified 18+ access is required.'), { statusCode: 403 });
    }
  }

  async function command(kind, steamId) {
    if (!STEAM_ID.test(steamId || '')) return 'Open the extension and reconnect Steam.';
    if (deps.adult && await deps.adult(steamId) !== true) return 'Verify you are 18+ before TF2 lock tracking can answer.';
    const session = await sessionForSteam(steamId);
    if (!session) return 'No active TF2 session is linked to this Steam account.';
    const rows = await recent(session.account_id, 5);
    if (kind === 'tf2 stats') return statsText(rows);
    if (!rows[0]) return 'No TF2 match recorded for this session yet. Send !status to check the session.';
    return matchText(rows[0]);
  }

  async function sessionForLock(lockId) {
    const cleanLock = String(lockId || '').trim();
    if (!cleanLock) return null;
    const found = await query(
      `SELECT id, account_id, chaster_lock_id, status FROM public.locked_launch_sessions
       WHERE game_id = 'tf2' AND status IN ('created', 'active') AND chaster_lock_id = $1
       ORDER BY started_at DESC
       LIMIT 1`,
      [cleanLock]
    );
    return found.rows[0] || null;
  }

  async function sessionForKeyholder(accountId) {
    if (typeof deps.locksFor !== 'function') return null;
    let locks = [];
    try { locks = await deps.locksFor(accountId) || []; } catch (_) { return null; }
    for (const lock of locks) {
      const row = await sessionForLock(lock?.id);
      if (!row) continue;
      if (!await canEditRules(row, accountId)) continue;
      return row;
    }
    return null;
  }

  async function statusLine(steamId) {
    if (!STEAM_ID.test(steamId || '')) return null;
    if (deps.adult && await deps.adult(steamId) !== true) return null;
    const session = await sessionForSteam(steamId) || await sessionForKeyholder(steamId);
    if (!session) return null;
    const rules = await rulesForSession(session);
    const rows = await recent(session.account_id, 1);
    const pending = await query(
      `SELECT COUNT(*)::int AS total FROM chasterstrike.peen_fortress_matches WHERE account_id = $1 AND action_status = 'awaiting_approval'`,
      [session.account_id]
    );
    return statusText({
      active: true,
      sessionId: session.id,
      rules,
      pendingApproval: Number(pending.rows[0]?.total) || 0,
      last: rows[0] || null
    });
  }

  async function reliefAdmin(accountId) {
    if (typeof deps.isReliefAdmin === 'function') return await deps.isReliefAdmin(accountId) === true;
    return await isReliefAdmin(accountId, deps.pool) === true;
  }

  async function sweepStaleApplying() {
    const clock = now();
    if (clock - sweptAt < 60 * 1000) return;
    sweptAt = clock;
    await query(
      `UPDATE chasterstrike.peen_fortress_matches
       SET action_status = 'apply_unknown', action_error = 'apply_timeout'
       WHERE action_status = 'applying'
         AND (claimed_at IS NULL OR claimed_at < NOW() - INTERVAL '5 minutes')`
    );
  }

  async function reliefAuthority(wearerAccountId, approverAccountId, lockId) {
    if (!wearerAccountId || !lockId) return { ok: false, reason: 'missing_authority_input' };
    const cacheable = !approverAccountId;
    const cacheKey = `${wearerAccountId}\0${lockId}\0${approverAccountId || ''}`;
    const clock = now();
    if (cacheable) {
      const hit = lockCache.get(cacheKey);
      if (hit && clock - hit.at < 30000) return hit.value;
    }
    if (!deps.chasterClient || typeof deps.chasterClient.getLock !== 'function') {
      return { ok: false, reason: 'missing_authority_input' };
    }
    let value;
    try {
      value = await resolveReliefAuthority({
        db: deps.pool,
        chasterClient: deps.chasterClient,
        wearerAccountId,
        approverAccountId: approverAccountId || null,
        lockId,
        isAdmin: accountId => reliefAdmin(accountId)
      });
    } catch (_) {
      value = { ok: false, reason: 'lock_fetch_failed' };
    }
    if (cacheable && value?.reason !== 'lock_fetch_failed' && value?.approverRole !== 'staff') {
      if (lockCache.size >= 500) lockCache.clear();
      lockCache.set(cacheKey, { at: clock, value });
    }
    return value;
  }

  async function actorMayAct(match, accountId) {
    if (match?.account_id === accountId) return true;
    try {
      const linked = await linkedChasterId(deps.pool, accountId);
      if (linked && match?.keyholder_chaster_id && linked === match.keyholder_chaster_id) return true;
    } catch (_) {}
    try { return await reliefAdmin(accountId) === true; } catch (_) { return false; }
  }

  function canApplyRelief(auth) {
    if (!auth || auth.ok !== true || auth.authorized !== true || !auth.tokenAccountId) return false;
    if (auth.approverRole === 'staff' && auth.staffPath !== true) return false;
    return true;
  }

  async function storedKeyholderId(sessionId) {
    if (!sessionId) return null;
    const found = await query(
      `SELECT keyholder_chaster_id FROM chasterstrike.peen_fortress_session_rules
       WHERE session_id = $1 AND keyholder_chaster_id IS NOT NULL
       UNION ALL
       SELECT keyholder_chaster_id FROM chasterstrike.peen_fortress_matches
       WHERE session_id = $1 AND keyholder_chaster_id IS NOT NULL
       LIMIT 1`,
      [sessionId]
    );
    return found.rows[0]?.keyholder_chaster_id || null;
  }

  async function configuredLockId(accountId) {
    const found = await query(
      `SELECT chaster_lock_id FROM public.locked_launch_configs
       WHERE account_id = $1 AND game_id = 'tf2'
       LIMIT 1`,
      [accountId]
    );
    const lockId = String(found.rows[0]?.chaster_lock_id || '').trim();
    return lockId || null;
  }

  async function heldKeyholderSnapshot(accountId) {
    try {
      return { row: await newestKeyholderSnapshot(deps.pool, accountId, null, ''), error: false };
    } catch (_) {
      return { row: null, error: true };
    }
  }

  async function accountRulesDecision(accountId, approverAccountId) {
    let lockId = null;
    try {
      lockId = await configuredLockId(accountId);
    } catch (_) {
      return { allowed: false, mode: null, floor: null, reason: 'lock_fetch_failed' };
    }
    const held = await heldKeyholderSnapshot(accountId);
    if (held.error) return { allowed: false, mode: null, floor: null, reason: 'lock_fetch_failed' };
    let prior = null;
    if (lockId) {
      try {
        prior = await priorLockRules(deps.pool, accountId, lockId, '');
      } catch (_) {
        return { allowed: false, mode: null, floor: null, reason: 'lock_fetch_failed' };
      }
    }
    const floor = prior?.config || held.row?.config || null;
    const storedHolder = prior?.keyholder_chaster_id || null;
    if (!lockId) {
      if (held.row) return { allowed: false, mode: null, floor: held.row.config, reason: 'wearer' };
      if (accountId === approverAccountId) return { allowed: true, mode: 'any', floor, reason: null };
      try {
        if (await reliefAdmin(approverAccountId) === true) return { allowed: true, mode: 'any', floor, reason: null };
      } catch (_) {
        return { allowed: false, mode: null, floor, reason: 'unverified' };
      }
      return { allowed: false, mode: null, floor, reason: 'wearer' };
    }
    if (accountId === approverAccountId && storedHolder) return { allowed: false, mode: null, floor, reason: 'wearer' };
    const classified = await reliefAuthority(accountId, null, lockId);
    if (!classified || classified.ok !== true) {
      return { allowed: false, mode: null, floor, reason: classified?.reason || 'unverified' };
    }
    const keyholderLock = classified.selfLock !== true || Boolean(storedHolder);
    if (!keyholderLock) {
      if (held.row && accountId === approverAccountId) {
        return { allowed: true, mode: 'tighten', floor: held.row.config, reason: null };
      }
      if (accountId === approverAccountId) return { allowed: true, mode: 'any', floor, reason: null };
      try {
        if (await reliefAdmin(approverAccountId) === true) return { allowed: true, mode: held.row ? 'tighten' : 'any', floor: held.row?.config || floor, reason: null };
      } catch (_) {
        return { allowed: false, mode: null, floor, reason: 'unverified' };
      }
      return { allowed: false, mode: null, floor, reason: 'wearer' };
    }
    if (accountId === approverAccountId) return { allowed: false, mode: null, floor, reason: 'wearer' };
    let linked = null;
    try { linked = await linkedChasterId(deps.pool, approverAccountId); } catch (_) { linked = null; }
    const holderId = classified.keyholderId || storedHolder;
    if (linked && holderId && linked === holderId) return { allowed: true, mode: 'any', floor, reason: null };
    try {
      if (await reliefAdmin(approverAccountId) === true) return { allowed: true, mode: 'tighten', floor, reason: null };
    } catch (_) {
      return { allowed: false, mode: null, floor, reason: 'unverified' };
    }
    return { allowed: false, mode: null, floor, reason: 'wearer' };
  }

  async function rulesChange(session, approverAccountId) {
    if (session?.account_id === approverAccountId && await storedKeyholderId(session.id)) {
      return { allowed: false, mode: null };
    }
    const classified = await reliefAuthority(session.account_id, null, session.chaster_lock_id);
    if (!classified || classified.ok !== true) return { allowed: false, mode: null };
    if (classified.selfLock === true) {
      if (session.account_id === approverAccountId) return { allowed: true, mode: 'any' };
      try { if (await reliefAdmin(approverAccountId) === true) return { allowed: true, mode: 'any' }; } catch (_) { return { allowed: false, mode: null }; }
      const auth = await reliefAuthority(session.account_id, approverAccountId, session.chaster_lock_id);
      return { allowed: auth?.ok === true && auth.authorized === true, mode: 'any' };
    }
    if (session.account_id === approverAccountId) return { allowed: false, mode: null };
    let linked = null;
    try { linked = await linkedChasterId(deps.pool, approverAccountId); } catch (_) { linked = null; }
    if (linked && linked === classified.keyholderId) return { allowed: true, mode: 'any' };
    try {
      if (await reliefAdmin(approverAccountId) === true) return { allowed: true, mode: 'tighten' };
    } catch (_) { return { allowed: false, mode: null }; }
    return { allowed: false, mode: null };
  }

  async function canEditRules(session, approverAccountId) {
    return (await rulesChange(session, approverAccountId)).allowed === true;
  }

  function recordedRelief(res) {
    return res.json({ success: true, remoteLockChanged: false, recorded: true });
  }

  function rulesDenied(res, decision) {
    if (decision?.reason === 'lock_fetch_failed') {
      return res.status(503).json({ error: 'Chaster could not be reached, so these rules were not changed.' });
    }
    return res.status(403).json({ error: 'Only the keyholder can change TF2 rules.' });
  }

  async function saveAccountRules(accountId, rules) {
    await query(
      `INSERT INTO chasterstrike.peen_fortress_rules (account_id, config) VALUES ($1, $2::jsonb)
       ON CONFLICT (account_id) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()`,
      [accountId, JSON.stringify(rules)]
    );
  }

  async function rulesGet(req, res) {
    deps.setNoStore?.(res);
    try {
      await adultOrThrow(req.steamId);
      const requested = String(req.query?.sessionId || '').trim();
      if (requested && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requested)) {
        return res.status(400).json({ error: 'Invalid session id' });
      }
      let session = null;
      let canEdit = false;
      if (requested) {
        const found = await query(
          `SELECT id, account_id, chaster_lock_id FROM public.locked_launch_sessions
           WHERE id = $1 AND game_id = 'tf2' AND status IN ('created', 'active') LIMIT 1`,
          [requested]
        );
        if (found.rows[0] && await canEditRules(found.rows[0], req.steamId)) {
          session = found.rows[0];
          canEdit = true;
        }
      }
      if (!session) {
        const own = await sessionForSteam(req.steamId);
        if (own) {
          session = own;
          canEdit = await canEditRules(own, req.steamId);
        }
      }
      if (!session) session = await sessionForKeyholder(req.steamId);
      if (session && !canEdit) canEdit = await canEditRules(session, req.steamId);
      if (!session) return res.status(404).json({ error: 'No active TF2 session' });
      res.json({ sessionId: session.id, canEdit, rules: await rulesForSession(session) });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.statusCode === 403 ? error.message : 'Could not load TF2 rules' });
    }
  }

  async function rulesPut(req, res) {
    deps.setNoStore?.(res);
    try {
      await adultOrThrow(req.steamId);
      const sessionId = String(req.body?.sessionId || '').trim();
      if (sessionId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
        return res.status(400).json({ error: 'Invalid session id' });
      }
      const session = sessionId
        ? (await query(
          `SELECT id, account_id, chaster_lock_id FROM public.locked_launch_sessions WHERE id = $1 AND game_id = 'tf2' AND status IN ('created', 'active')`,
          [sessionId]
        )).rows[0]
        : await sessionForSteam(req.steamId);
      const rules = normalizeRules(req.body?.rules || req.body || {});
      if (!session) {
        if (sessionId) return res.status(404).json({ error: 'No active TF2 session' });
        const decision = await accountRulesDecision(req.steamId, req.steamId);
        if (!decision.allowed) return rulesDenied(res, decision);
        const floor = decision.floor ? normalizeRules(decision.floor) : await rulesFor(req.steamId);
        if (decision.mode === 'tighten' && !rulesAreTighter(rules, floor)) {
          return res.status(403).json({ error: 'Only this lock\'s keyholder can loosen TF2 rules.' });
        }
        await saveAccountRules(req.steamId, rules);
        return res.json({ success: true, rules });
      }
      const change = await rulesChange(session, req.steamId);
      if (!change.allowed) return res.status(403).json({ error: 'Only the keyholder can change TF2 rules.' });
      const decision = await accountRulesDecision(session.account_id, req.steamId);
      if (decision.reason === 'lock_fetch_failed') return rulesDenied(res, decision);
      await rulesForSession(session);
      const baseline = await readSessionRules(deps.pool, session.id);
      const raw = baseline?.config && typeof baseline.config === 'object' && !Array.isArray(baseline.config) ? baseline.config : null;
      const previous = normalizeRules(raw || await rulesForSession(session));
      if (change.mode === 'tighten' && !rulesAreTighter(rules, previous)) {
        return res.status(403).json({ error: 'Only this lock\'s keyholder can loosen TF2 rules.' });
      }
      const updated = await query(
        `UPDATE chasterstrike.peen_fortress_session_rules
         SET config = $2::jsonb, updated_at = NOW()
         WHERE session_id = $1 AND config = $3::jsonb
         RETURNING session_id`,
        [session.id, JSON.stringify(rules), JSON.stringify(raw || previous)]
      );
      if (!updated.rows[0]) {
        return res.status(409).json({ error: 'TF2 rules changed before this save. Reload the snapshot and try again.' });
      }
      if (decision.allowed && (decision.mode !== 'tighten' || rulesAreTighter(rules, decision.floor ? normalizeRules(decision.floor) : await rulesFor(session.account_id)))) {
        await saveAccountRules(session.account_id, rules);
      }
      res.json({ success: true, rules });
    } catch (error) {
      const status = error.statusCode || (/TF2 rule|time rule|flag/.test(error.message) ? 400 : 500);
      res.status(status).json({ error: status === 400 ? error.message : status === 403 ? error.message : 'Could not save TF2 rules' });
    }
  }

  async function matchesGet(req, res) {
    deps.setNoStore?.(res);
    try {
      await adultOrThrow(req.steamId);
      const session = await sessionForSteam(req.steamId);
      if (!session) return res.status(404).json({ error: 'No active TF2 session' });
      const rows = await recent(session.account_id, 8);
      res.json({ sessionId: session.id, matches: rows.map(publicMatch) });
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.statusCode === 403 ? error.message : 'Could not load TF2 matches' });
    }
  }

  async function approvePost(req, res) {
    deps.setNoStore?.(res);
    try {
      await adultOrThrow(req.steamId);
      const id = String(req.params.id || '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'Invalid match id' });
      const result = await query(
        `SELECT m.id, m.account_id, m.action_status, m.plan, m.applied_actions, m.keyholder_chaster_id, s.chaster_lock_id
         FROM chasterstrike.peen_fortress_matches m
         JOIN locked_launch_sessions s ON s.id = m.session_id
         WHERE m.id = $1`,
        [id]
      );
      const match = result.rows[0];
      if (!match) return res.status(404).json({ error: 'TF2 match not found' });
      if (!await actorMayAct(match, req.steamId)) return res.status(404).json({ error: 'TF2 match not found' });
      if (match.account_id === req.steamId && match.keyholder_chaster_id) {
        return res.status(403).json({ error: 'Only this lock\'s keyholder can approve TF2 time removal.' });
      }
      if (match.action_status !== 'awaiting_approval') return res.status(409).json({ error: 'This match is not waiting for approval' });
      if (!removalActions(match.plan).length) return res.status(409).json({ error: 'There is no time removal to approve' });
      const auth = await reliefAuthority(match.account_id, req.steamId, match.chaster_lock_id);
      if (auth?.reason === 'lock_fetch_failed') {
        return res.status(503).json({ error: 'Chaster could not be reached, so this time removal is still waiting' });
      }
      if (!canApplyRelief(auth)) {
        if (auth?.ok === true && auth.authorized !== true) {
          return res.status(403).json({ error: 'Only this lock\'s keyholder can approve TF2 time removal.' });
        }
        return recordedRelief(res);
      }
      const claimed = await claimMatch(id, ['awaiting_approval'], match.chaster_lock_id);
      if (!claimed) return res.status(409).json({ error: 'This match is not waiting for approval' });
      const claimedAuth = await reliefAuthority(claimed.account_id, req.steamId, claimed.chaster_lock_id);
      if (claimedAuth?.reason === 'lock_fetch_failed' || !canApplyRelief(claimedAuth) || !removalActions(claimed.plan).length) {
        await query(
          `UPDATE chasterstrike.peen_fortress_matches SET action_status = 'awaiting_approval', claimed_at = NULL WHERE id = $1 AND action_status = 'applying'`,
          [id]
        );
        if (claimedAuth?.reason === 'lock_fetch_failed') {
          return res.status(503).json({ error: 'Chaster could not be reached, so this time removal is still waiting' });
        }
        if (!removalActions(claimed.plan).length) return res.status(409).json({ error: 'There is no time removal to approve' });
        if (claimedAuth?.ok === true && claimedAuth.authorized !== true) {
          return res.status(403).json({ error: 'Only this lock\'s keyholder can approve TF2 time removal.' });
        }
        return recordedRelief(res);
      }
      const held = removalActions(claimed.plan);
      const applied = Array.isArray(claimed.applied_actions) ? [...claimed.applied_actions] : [];
      try {
        for (const action of held) {
          await deps.applyAction(claimedAuth.tokenAccountId, claimed.chaster_lock_id, action);
          applied.push(action);
        }
      } catch (error) {
        await writeOutcome(id, applyFailureStatus(error, applied.length), applied, String(error.message || 'Chaster rejected the action').slice(0, 180)).catch(() => {});
        throw error;
      }
      if (!await writeOutcome(id, 'applied', applied, null)) return res.status(409).json({ error: 'This match is not waiting for approval' });
      res.json({ success: true, remoteLockChanged: true, applied });
    } catch (error) {
      res.status(error.statusCode || 502).json({ error: error.statusCode === 403 ? error.message : 'Could not approve the TF2 time change' });
    }
  }

  async function demoPost(req, res) {
    deps.setNoStore?.(res);
    try {
      await adultOrThrow(req.steamId);
      if (deps.rateLimit && !deps.rateLimit(`tf2-demo:${req.steamId}`, 10 * 60 * 1000, 6)) {
        return res.status(429).json({ error: 'Too many TF2 demo uploads' });
      }
      const session = await sessionForSteam(req.steamId);
      if (!session) return res.status(404).json({ error: 'No active TF2 session' });
      const Busboy = require('busboy');
      let parser;
      try {
        parser = Busboy({ headers: req.headers, limits: { files: 1, fileSize: maxDemoBytes, fields: 4, parts: 6 } });
      } catch (_) {
        return res.status(415).json({ error: 'Send the TF2 demo as multipart/form-data.' });
      }
      const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'peen-fortress-upload-'));
      const filePath = path.join(directory, 'match.dem');
      const hash = crypto.createHash('sha256');
      try {
      const uploaded = await new Promise((resolve, reject) => {
        let fileDone = Promise.resolve();
        let sawFile = false;
        let tooBig = false;
        let settled = false;
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          if (error) reject(error);
          else resolve(value);
        };
        parser.on('file', (_name, file) => {
          sawFile = true;
          const output = fs.createWriteStream(filePath, { flags: 'wx', mode: 0o600 });
          fileDone = new Promise((resolveFile, rejectFile) => {
            output.on('finish', resolveFile);
            output.on('error', rejectFile);
            file.on('error', rejectFile);
          });
          file.on('limit', () => { tooBig = true; });
          file.on('data', chunk => hash.update(chunk));
          file.pipe(output);
        });
        parser.on('error', () => finish(Object.assign(new Error('The TF2 demo upload could not be read.'), { statusCode: 400 })));
        parser.on('close', async () => {
          try {
            await fileDone;
            if (!sawFile) throw Object.assign(new Error('Choose a TF2 demo file.'), { statusCode: 400 });
            if (tooBig) throw Object.assign(new Error('The TF2 demo exceeds the configured size limit.'), { statusCode: 413 });
            finish(null, true);
          } catch (error) {
            finish(error);
          }
        });
        req.pipe(parser);
      });
      void uploaded;
      const origin = String(deps.parserOrigin || process.env.TF2_DEMO_PARSER_URL || '').replace(/\/+$/, '');
      const token = deps.parserToken || process.env.TF2_DEMO_PARSER_TOKEN;
      if (!origin || !token) return res.status(503).json({ error: 'TF2 demo parser is not configured.' });
      const response = await (deps.fetchImpl || fetch)(`${origin}/parse/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'X-Steam-Id': session.steam_id },
        body: fs.createReadStream(filePath),
        duplex: 'half',
        signal: AbortSignal.timeout ? AbortSignal.timeout(180000) : undefined
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return res.status(response.status === 422 ? 422 : 502).json({ error: String(payload.error || 'The demo could not be parsed.').slice(0, 180) });
      const rules = await rulesForSession(session);
      const stats = { ...payload.stats, source: 'upload' };
      const classified = await reliefAuthority(session.account_id, null, session.chaster_lock_id);
      const verified = false;
      const plan = buildPlan(stats, rules, { verified, selfLock: selfLockOf(classified) });
      const sha = payload.sha256 || hash.digest('hex');
      await remember({
        sessionId: session.id, accountId: session.account_id, steamId: session.steam_id, lockId: session.chaster_lock_id,
        source: 'upload', externalId: `upload:${sha}`, map: payload.map, playedAt: null, sha256: sha,
        stats, plan, verified, selfLock: selfLockOf(classified), keyholderChasterId: storedKeyholder(classified),
        status: actionStatus(plan, session.chaster_lock_id)
      });
      res.json({ success: true, sha256: sha, needsApproval: plan.needsApproval === true, netSeconds: plan.netSeconds });
      } finally {
        await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => {});
      }
    } catch (error) {
      const status = error.statusCode || 500;
      const safe = status === 400 || status === 403 || status === 413 || status === 415;
      res.status(status).json({ error: safe ? error.message : 'Could not accept the TF2 demo' });
    }
  }

  async function verifySource(req, res) {
    deps.setNoStore?.(res);
    try {
      await adultOrThrow(req.steamId);
      const source = String(req.body?.source || '');
      if (!['logs_tf', 'demos_tf', 'bridge'].includes(source)) return res.status(400).json({ error: 'Unknown TF2 source' });
      const accountId = String(req.body?.accountId || req.steamId || '');
      if (!STEAM_ID.test(accountId)) return res.status(400).json({ error: 'Unknown TF2 account' });
      let admin = false;
      try { admin = await reliefAdmin(req.steamId) === true; }
      catch (_) { return res.status(503).json({ error: 'Admin authorization is temporarily unavailable' }); }
      if (admin !== true) return res.status(403).json({ error: 'Only an admin can verify a TF2 source' });
      const verified = req.body?.verified !== false;
      await query(
        `INSERT INTO chasterstrike.peen_fortress_verified_sources (account_id, source, verified_by, verified)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (account_id, source) DO UPDATE
         SET verified_by = EXCLUDED.verified_by, verified = EXCLUDED.verified, verified_at = NOW()`,
        [accountId, source, req.steamId, verified]
      );
      res.json({ success: true, source, accountId, verified });
    } catch (error) {
      const status = error.statusCode || 500;
      res.status(status).json({ error: status === 403 ? error.message : 'Could not verify the TF2 source' });
    }
  }

  return { approvePost, command, demoPost, matchesGet, rulesGet, rulesPut, snapshotSession, statusLine, tick, verifySource };
}

module.exports = { createPeenFortress, enabledByEnv, publicMatch };
