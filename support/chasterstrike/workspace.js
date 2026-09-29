'use strict';
const crypto = require('node:crypto');
const { normalizeExtensionConfiguration } = require('./extension');
const { contractIsTighter } = require('./rules');
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

function participants(source) {
  const lock = source?.session?.lock || {};
  const wearer = String(lock.user?._id || '');
  const holder = String(lock.keyholder?._id || '');
  const actor = String(source?.userId || '');
  const role = source?.role;
  if (!wearer || !lock._id || !source?.session?.sessionId && !source?.session?._id) throw fail(403, 'Reopen this extension from your lock.');
  if (!(role === 'wearer' && actor === wearer || role === 'keyholder' && actor === holder)) throw fail(403, 'This session does not authorize access.');
  return { wearer, holder, actor, role, selfLock: role === 'wearer' && !holder, id: String(source.session.sessionId || source.session._id), lockId: String(lock._id) };
}

function editableConfiguration(source, previous, input) {
  const who = participants(source);
  const next = normalizeExtensionConfiguration(input);
  if (who.role === 'wearer' && !who.selfLock) {
    if (JSON.stringify(next.dailyTask) !== JSON.stringify(previous.dailyTask)) throw fail(403, 'Only your keyholder can change the daily task.');
    if (!contractIsTighter(next, previous) || previous.manualApproval && !next.manualApproval
      || !previous.leaderboardEnabled && next.leaderboardEnabled) throw fail(403, 'Only your keyholder can relax the current settings.');
  }
  return next;
}

function createWorkspace(deps) {
  const { pool } = deps;
  const tickets = new Map();
  async function steamIdentity(chasterId, lockId) {
    if (!chasterId) return null;
    const account = await deps.accountForChaster(pool, chasterId, lockId);
    const linked = account ? await deps.linkedSteamId(account) : null;
    const direct = await pool.query('SELECT steam_id FROM chasterstrike_steam_identities WHERE chaster_user_id = $1', [chasterId]);
    if (linked && direct.rows[0] && linked !== direct.rows[0].steam_id) throw fail(409, 'Steam links differ. Reconnect the original Steam account.');
    return linked || direct.rows[0]?.steam_id || null;
  }
  async function decorate(source) {
    const who = participants(source);
    const row = await pool.query('SELECT config FROM chasterstrike_extension_preferences WHERE session_id = $1', [who.id]);
    source.session.config = normalizeExtensionConfiguration({ ...source.session.config, ...row.rows[0]?.config });
    const [wearerSteam, holderSteam] = await Promise.all([steamIdentity(who.wearer, who.lockId), steamIdentity(who.holder, who.lockId)]);
    let holder = null;
    if (holderSteam) {
      const account = await deps.accountForChaster(pool, who.holder, null);
      const profile = account ? await pool.query('SELECT uid FROM players WHERE steam_id = $1 AND deleted_at IS NULL LIMIT 1', [account]) : { rows: [] };
      holder = { steamId: holderSteam, omertaUid: profile.rows[0]?.uid || null };
    }
    return { who, wearerSteam, holderSteam, holder, actorSteam: who.role === 'wearer' ? wearerSteam : holderSteam };
  }
  async function hydrate(session) {
    const row = await pool.query('SELECT config FROM chasterstrike_extension_preferences WHERE session_id = $1', [session.session_id]);
    return { ...session, config: normalizeExtensionConfiguration({ ...session.config, ...row.rows[0]?.config }) };
  }
  async function saveSettings(source, input, expectedSteam) {
    const who=participants(source),actorSteam=await steamIdentity(who.actor,who.lockId);
    if (!actorSteam || expectedSteam && actorSteam!==expectedSteam) throw fail(401,'Connect Steam to save settings.');
    const client=await pool.connect();
    let config;
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`strike-settings:${who.id}`]);
      const current=await client.query('SELECT config FROM chasterstrike_extension_preferences WHERE session_id=$1 FOR UPDATE',[who.id]);
      const previous=normalizeExtensionConfiguration({...source.session.config,...current.rows[0]?.config});
      config=editableConfiguration(source,previous,typeof input==='function'?input(previous):input);
      await client.query(`INSERT INTO chasterstrike_extension_preferences(session_id,holder_id,config) VALUES($1,$2,$3::jsonb)
        ON CONFLICT(session_id) DO UPDATE SET holder_id=EXCLUDED.holder_id,config=EXCLUDED.config,updated_at=NOW()`,[who.id,who.holder || null,JSON.stringify(config)]);
      await client.query('COMMIT');
    } catch(e) { await client.query('ROLLBACK').catch(()=>{});throw e; } finally {client.release();}
    source.session.config=config;
    await deps.saveSession(pool,source);
    return config;
  }
  async function coop(stats, session) {
    stats.coop = { verified: false };
    if (!session.config?.coopBonusSeconds) return;
    const remote = await deps.chasterApi(`/sessions/${encodeURIComponent(session.session_id)}`);
    const live = remote?.session || remote;
    const lock = live?.lock;
    if (String(lock?._id || '') !== String(session.lock_id) || !lock?.keyholder?._id) return;
    const id = await steamIdentity(String(lock.keyholder._id), String(lock._id));
    stats.coop = { verified: Boolean(id && id !== stats.playerSteamId && stats.teammates?.includes(id)) };
  }
  async function leaderboard(source) {
    const who = participants(source);
    if (!who.holder || source.session.config.leaderboardEnabled === false) return [];
    const candidates = await pool.query(`SELECT s.session_id, s.lock_id, s.chaster_user_id, s.created_at
      FROM chasterstrike_extension_sessions s JOIN chasterstrike_extension_preferences p USING(session_id)
      WHERE p.holder_id = $1 AND s.status = 'active' AND s.deleted_at IS NULL
      AND COALESCE((p.config->>'leaderboardEnabled')::boolean, true) ORDER BY s.updated_at DESC LIMIT 20`, [who.holder]);
    const rows = [];
    for (const row of candidates.rows) {
      const remote = await deps.chasterApi(`/sessions/${encodeURIComponent(row.session_id)}`).catch(() => null);
      const live = remote?.session || remote;
      if (live?.lock?.keyholder?._id !== who.holder || String(live.lock._id) !== row.lock_id) continue;
      const stats = await pool.query(`SELECT COUNT(*)::int AS matches,
        COUNT(*) FILTER (WHERE stats->>'result' = 'win')::int AS wins,
        COALESCE(SUM((stats->>'kills')::int),0)::int AS kills,
        COALESCE(SUM((stats->>'deaths')::int),0)::int AS deaths
        FROM chasterstrike_demo_logs WHERE chaster_lock_id = $1 AND analyzed_at >= $2
        AND source_type = 'share_code'`, [row.lock_id, row.created_at]);
      rows.push({ name: String(live.lock.user?.username || 'Player').slice(0,80), you: row.chaster_user_id === who.actor, ...stats.rows[0] });
    }
    return rows.sort((a,b) => b.wins-a.wins || b.kills-a.kills).map((row,i) => ({ ...row, rank: i+1 }));
  }
  function register(app, authenticate) {
    const endpoint = fn => async (req,res) => {
      res.setHeader('Cache-Control','no-store');
      try { await deps.ensureSchema(); await fn(req,res); }
      catch(e) { res.status(e.statusCode || 500).json({ error: e.statusCode ? e.message : 'Could not update the extension. Please retry.' }); }
    };
    app.post('/api/chasterstrike/extension/login', authenticate, endpoint(async (req,res) => {
      const who = participants(req.chasterExtensionSession);
      for (const [key,value] of tickets) if (value.expires < Date.now()) tickets.delete(key);
      if (!deps.rateLimit(`strike-login:${who.actor}`,60000,5)) throw fail(429,'Please wait before signing in again.');
      const ticket = crypto.randomBytes(32).toString('hex');
      tickets.set(ticket,{ who, expires: Date.now()+600000 });
      res.json({ url: `/auth/chasterstrike/steam?ticket=${ticket}` });
    }));
    app.get('/auth/chasterstrike/steam', (req,res) => {
      const entry = tickets.get(String(req.query.ticket || ''));
      tickets.delete(String(req.query.ticket || ''));
      if (!entry || entry.expires < Date.now()) return res.status(401).send('Sign-in expired. Return to Chaster and try again.');
      const nonce = crypto.randomBytes(32).toString('hex');
      const callback = new URL(deps.callback); callback.searchParams.set('strikeState',nonce);
      req.session.strikeLogin = { ...entry, nonce, callback: callback.toString() };
      const params = new URLSearchParams({ 'openid.ns':'http://specs.openid.net/auth/2.0', 'openid.mode':'checkid_setup',
        'openid.return_to':callback.toString(), 'openid.realm':deps.realm,
        'openid.identity':'http://specs.openid.net/auth/2.0/identifier_select', 'openid.claimed_id':'http://specs.openid.net/auth/2.0/identifier_select' });
      req.session.save(error => error ? res.status(503).send('Sign-in unavailable.') : res.redirect(`https://steamcommunity.com/openid/login?${params}`));
    });
    app.post('/api/chasterstrike/extension/settings',authenticate,endpoint(async (req,res) => {
      const source=req.chasterExtensionSession;
      const config=await saveSettings(source,req.body.config || {});
      res.json({ config });
    }));
    app.post('/api/chasterstrike/extension/leaderboard',authenticate,endpoint(async(req,res)=>{
      const source=req.chasterExtensionSession;
      const {who}=await decorate(source);
      if(!deps.rateLimit(`strike-board:${who.actor}`,60000,3)) throw fail(429,'Refresh the leaderboard in a minute.');
      res.json({ leaderboard:await leaderboard(source) });
    }));
  }
  async function callback(req,res) {
    const entry=req.session.strikeLogin;
    delete req.session.strikeLogin;
    res.setHeader('Cache-Control','no-store');
    try {
      if(!entry || entry.expires<Date.now() || req.query.strikeState!==entry.nonce || req.query['openid.return_to']!==entry.callback) throw fail(401,'Expired sign-in');
      const steamId=await deps.verifyOpenId(req.query);
      const existing=await steamIdentity(entry.who.actor,entry.who.lockId);
      if(existing && existing!==steamId) throw fail(409,'Use the Steam account already connected to this Chaster account.');
      const owner=await deps.owner(pool,entry.who.actor,entry.who.lockId,false);
      const connection=owner ? await pool.query('SELECT steam_id FROM chasterstrike_steam_connections WHERE account_id=$1',[owner]) : {rows:[]};
      if(connection.rows[0] && connection.rows[0].steam_id!==steamId) throw fail(409,'Use the Steam account previously connected to match history.');
      const result=await pool.query(`INSERT INTO chasterstrike_steam_identities(chaster_user_id,steam_id) VALUES($1,$2)
        ON CONFLICT(chaster_user_id) DO UPDATE SET verified_at=NOW() WHERE chasterstrike_steam_identities.steam_id=EXCLUDED.steam_id RETURNING steam_id`,[entry.who.actor,steamId]);
      if(!result.rows.length) throw fail(409,'A different Steam account is already linked.');
      return res.type('html').send('<!doctype html><meta name="viewport" content="width=device-width"><title>Connected</title><body style="background:#2e2c3b;color:white;font:18px system-ui;padding:40px"><h1>Connected</h1><p>Return to Chaster-Strike. Your Steam account will appear automatically.</p></body>');
    } catch(e) { return res.status(e.statusCode || 401).type('text').send(e.statusCode ? e.message : 'Steam sign-in failed. Return to Chaster and try again.'); }
  }
  return { decorate, hydrate, coop, steamIdentity, register, callback, saveSettings };
}
module.exports={createWorkspace,participants,editableConfiguration};
