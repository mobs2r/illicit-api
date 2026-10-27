'use strict';
const { participants } = require('./workspace');
const { publicBotProfile } = require('./bot-profile');
const { createDeliveryExperience, notificationOptions, noticeAllowed } = require('./delivery-experience');
const fail = (code, message) => Object.assign(new Error(message), { statusCode: code });
const DEFAULTS = Object.freeze({ enabled: true, discreet: true, performance: true, publicFeed: false });
const BOT_URL = 'https://steamcommunity.com/id/ChasterStrike/';
const finalStates = new Set(['applied','partial','failed','skipped']);
const number = value => Math.max(0, Math.min(100000, Math.trunc(Number(value) || 0)));

function messageFor(log, preferences, lock) {
  if (preferences.discreet || lock.displayRemainingTime !== true || lock.hideTimeLogs !== false) {
    return 'Your CS2 match report is ready. Open your extension for the details.';
  }
  const stats = log.stats || {};
  const map = /^[a-z0-9_]{1,40}$/i.test(log.map_name || '') ? log.map_name : 'CS2';
  const result = { win: 'Win', loss: 'Loss', tie: 'Draw' }[stats.result] || 'Complete';
  const lines = [`Chaster-Strike | ${map} | ${result}`];
  if (preferences.performance) {
    lines.push(`${number(stats.kills)} kills / ${number(stats.deaths)} deaths / ${number(stats.assists)} assists.`);
    if (number(stats.clutchesWon)) lines.push(`${number(stats.clutchesWon)} clutch win${number(stats.clutchesWon) === 1 ? '' : 's'}. Nicely held!`);
    else if (stats.result === 'win') lines.push('Nice win! Your match has been analyzed.');
    else lines.push('Match analyzed. Your next game is a fresh chance.');
  }
  const actions = Array.isArray(log.applied_actions) ? log.applied_actions : [];
  if (log.action_status === 'pending') lines.push('Awaiting review. No automatic time change.');
  else if (log.action_status === 'failed') lines.push('The lock change could not be confirmed. Check the extension before taking action.');
  else {
    for (const name of ['add_time','remove_time']) {
      const seconds = actions.filter(a => a.name === name).reduce((sum, a) => sum + Math.max(0, Math.min(31536000, Number(a.seconds) || 0)), 0);
      if (seconds) lines.push(`${Math.round(seconds / 60 * 10) / 10} minutes ${name === 'add_time' ? 'added to' : 'removed from'} your lock.`);
    }
    if (actions.some(a => a.name === 'freeze')) lines.push('Your lock was frozen.');
    if (log.action_status === 'partial') lines.push('Only the changes above are confirmed. Another action could not be confirmed; check the extension.');
    else if (!actions.length) lines.push('No lock change applied.');
  }
  const participants = Array.isArray(stats.chasterParticipants) ? stats.chasterParticipants : [];
  if (participants.length) lines.push(`Chaster players in this match: ${participants.map(row => `${String(row.username || 'Player').slice(0, 80)} (${String(row.role || 'Player').slice(0, 24)})`).join(', ')}.`);
  lines.push('Open Chaster-Strike for the breakdown.');
  return lines.join('\n');
}

function createNotifications(deps) {
  const { pool } = deps;
  const experience = createDeliveryExperience(deps);
  let running = false;
  let botCache,botCheckedAt=0,botRequest;
  async function botHealth(force = false) {
    if(!deps.enabled())return {configured:false,online:false,autoAccept:false};
    if(!force&&botCache&&Date.now()-botCheckedAt<10000)return botCache;
    if(!botRequest)botRequest=(async()=>{
      try{const result=await deps.transport('/messages/health',{refresh:force});botCache=publicBotProfile({...result,configured:true});}
      catch{botCache={configured:true,online:null,autoAccept:false};}
      botCheckedAt=Date.now();return botCache;
    })().finally(()=>{botRequest=null;});
    return botRequest;
  }
  async function preference(source) {
    const who = participants(source);
    const result = await pool.query('SELECT enabled, discreet, performance, identity_only, share_connection, public_feed, notification_options FROM chasterstrike_card_preferences WHERE session_id=$1 AND chaster_user_id=$2', [who.id, who.actor]);
    const latest = await pool.query('SELECT status, last_result, sent_at FROM chasterstrike_card_deliveries WHERE session_id=$1 AND recipient_user_id=$2 ORDER BY created_at DESC LIMIT 1', [who.id,who.actor]);
    return { ...DEFAULTS, ...result.rows[0], options:notificationOptions(result.rows[0]||DEFAULTS), shareConnection:result.rows[0]?.share_connection===true, publicFeed:result.rows[0]?.public_feed===true, identityOnly:result.rows.length?result.rows[0].identity_only===true:true, available: deps.enabled(), bot:await botHealth(), botUrl: BOT_URL, delivery: latest.rows[0] || null };
  }
  async function initialize(source) {
    const who=participants(source);
    if(source.session.lock.status!=='locked')return;
    const steamId=await deps.steamIdentity(who.actor,who.lockId);
    if(!/^7656119\d{10}$/.test(steamId||''))return;
    await pool.query(`INSERT INTO chasterstrike_card_preferences
      (session_id,chaster_user_id,steam_id,enabled,discreet,identity_only,performance)
      VALUES($1,$2,$3,true,true,true,true) ON CONFLICT(session_id,chaster_user_id) DO NOTHING`,[who.id,who.actor,steamId]);
  }
  async function changePreference(source,key,value,expectedSteam) {
    const columns={cards:'enabled',private:'discreet',performance:'performance',publicFeed:'public_feed'};
    if(!Object.hasOwn(columns,key)||typeof value!=='boolean')throw fail(400,'Use cards, private, performance or public feed with on/off.');
    const who=participants(source),steamId=await deps.steamIdentity(who.actor,who.lockId);
    if(!steamId||steamId!==expectedSteam)throw fail(401,'Reconnect your Steam account in the extension.');
    if(key==='cards'&&value&&!deps.enabled())throw fail(409,'Messaging is unavailable. Try again shortly.');
    await deps.saveSession(pool,source);
    const column=columns[key],client=await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO chasterstrike_card_preferences(session_id,chaster_user_id,steam_id,${column},identity_only)
        VALUES($1,$2,$3,$4,true) ON CONFLICT(session_id,chaster_user_id) DO UPDATE SET
        steam_id=EXCLUDED.steam_id,${column}=EXCLUDED.${column},updated_at=NOW()
        ${key==='private'?',identity_only=true':''}
        ${key==='cards'?',enabled_at=CASE WHEN chasterstrike_card_preferences.enabled THEN chasterstrike_card_preferences.enabled_at ELSE NOW() END':''}`,[who.id,who.actor,steamId,value]);
      if(key==='cards'&&!value)await client.query("UPDATE chasterstrike_card_deliveries SET status='cancelled' WHERE session_id=$1 AND recipient_user_id=$2 AND status='queued'",[who.id,who.actor]);
      await client.query('COMMIT');
    } catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
  }
  async function queueMessage({ lockId, recipientUserId, analysisId = null, message, kind = 'notice', dedupeKey }) {
    const recipient = String(recipientUserId || '').trim();
    const lock = String(lockId || '').trim();
    const text = String(message || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1500);
    if (!recipient || !lock || !text || !deps.enabled()) return null;
    const result = await pool.query(`SELECT p.session_id,p.steam_id FROM chasterstrike_card_preferences p
      JOIN chasterstrike_extension_sessions s USING(session_id)
      WHERE s.lock_id=$1 AND s.status='active' AND s.deleted_at IS NULL AND p.chaster_user_id=$2
      AND CASE WHEN $3='dispute' THEN COALESCE(p.notification_options->>'disputes',p.enabled::text)='true' ELSE p.enabled END
      ORDER BY s.updated_at DESC LIMIT 1`, [lock, recipient, kind]);
    const row = result.rows[0];
    if (!row || !/^7656119\d{10}$/.test(row.steam_id)) return null;
    const key = String(dedupeKey || `${kind}:${lock}:${recipient}:${analysisId || text}`).slice(0, 240);
    const inserted = await pool.query(`INSERT INTO chasterstrike_bot_messages
      (session_id,lock_id,recipient_user_id,steam_id,analysis_id,kind,message,dedupe_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(dedupe_key) DO NOTHING RETURNING id`,
      [row.session_id, lock, recipient, row.steam_id, analysisId, ['notice','dispute'].includes(kind) ? kind : 'notice', text, key]);
    return inserted.rows[0]?.id || null;
  }
  function register(app, authenticate) {
    experience.register(app, authenticate);
    const endpoint = fn => async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        await deps.ensureSchema();
        const who = participants(req.chasterExtensionSession);

        if (!deps.rateLimit(`strike-notifications:${who.actor}`, 60000, 6)) throw fail(429, 'Try again in a minute.');
        await fn(req, res, who);
      } catch (e) { res.status(e.statusCode || 500).json({ error: e.statusCode ? e.message : 'Could not update notifications.' }); }
    };
    app.post('/api/chasterstrike/extension/notifications', authenticate, endpoint(async (req, res, who) => {
      const input = req.body;
      for (const key of ['enabled','discreet','performance']) if (typeof input[key] !== 'boolean') throw fail(400, 'Choose valid notification settings.');
      if(input.identityOnly!==undefined && typeof input.identityOnly!=='boolean')throw fail(400,'Choose valid privacy settings.');
      const identityOnly=input.identityOnly===true;
      if(input.shareConnection!==undefined&&typeof input.shareConnection!=='boolean')throw fail(400,'Choose valid connection privacy.');
      if(input.publicFeed!==undefined&&typeof input.publicFeed!=='boolean')throw fail(400,'Choose valid public feed privacy.');
      const steamId = await deps.steamIdentity(who.actor, who.lockId);
      if (input.enabled && (!steamId || !deps.enabled())) throw fail(409, 'Connect Steam and wait for the messaging service.');
      if (!steamId) {
        await pool.query('UPDATE chasterstrike_card_preferences SET enabled=false, discreet=$3, performance=$4, identity_only=$5, share_connection=COALESCE($6,share_connection), public_feed=COALESCE($7,public_feed), updated_at=NOW() WHERE session_id=$1 AND chaster_user_id=$2', [who.id,who.actor,input.discreet,input.performance,identityOnly,input.shareConnection??null,input.publicFeed??null]);
      } else {
        await deps.saveSession(pool, req.chasterExtensionSession);
        await pool.query(`INSERT INTO chasterstrike_card_preferences(session_id,chaster_user_id,steam_id,enabled,discreet,performance,identity_only,share_connection,public_feed)
          VALUES($1,$2,$3,$4,$5,$6,$7,COALESCE($8,false),COALESCE($9,false)) ON CONFLICT(session_id,chaster_user_id) DO UPDATE SET chaster_user_id=EXCLUDED.chaster_user_id,
          steam_id=EXCLUDED.steam_id, enabled=EXCLUDED.enabled, discreet=EXCLUDED.discreet, performance=EXCLUDED.performance, identity_only=EXCLUDED.identity_only,
          enabled_at=CASE WHEN chasterstrike_card_preferences.enabled THEN chasterstrike_card_preferences.enabled_at ELSE NOW() END,
          share_connection=COALESCE($8,chasterstrike_card_preferences.share_connection),public_feed=COALESCE($9,chasterstrike_card_preferences.public_feed),updated_at=NOW()`, [who.id,who.actor,steamId,input.enabled,input.discreet,input.performance,identityOnly,input.shareConnection??null,input.publicFeed??null]);
      }
      if (!input.enabled) await pool.query("UPDATE chasterstrike_card_deliveries SET status='cancelled' WHERE session_id=$1 AND recipient_user_id=$2 AND status='queued'",[who.id,who.actor]);
      res.json({ notifications: await preference(req.chasterExtensionSession) });
    }));
    app.post('/api/chasterstrike/extension/notifications/check', authenticate, endpoint(async (req,res,who) => {
      const steamId = await deps.steamIdentity(who.actor,who.lockId);
      if (!steamId || !deps.enabled()) throw fail(409, 'Connect Steam first.');
      const result = await deps.transport('/messages/status', { steamId, accept: true });
      res.json({status:result.status, bot:await botHealth(true)});
    }));
  }
  async function scan() {
    await pool.query(`INSERT INTO chasterstrike_card_deliveries(session_id,recipient_user_id,analysis_id,phase)
      SELECT p.session_id,p.chaster_user_id,l.id,CASE WHEN l.action_status='pending' THEN 'review' ELSE 'result' END
      FROM chasterstrike_card_preferences p
      JOIN chasterstrike_extension_sessions s ON s.session_id=p.session_id
      JOIN chasterstrike_demo_logs l ON l.chaster_lock_id=s.lock_id
        AND l.stats->'automation'->>'extensionSessionId'=s.session_id
      WHERE p.enabled AND s.status='active' AND s.deleted_at IS NULL AND l.source_type='share_code'
        AND l.analyzed_at>=p.enabled_at AND l.analyzed_at>NOW()-INTERVAL '24 hours'
        AND (l.action_status IN ('applied','partial','failed','skipped') OR
          (l.action_status='pending' AND l.analyzed_at<NOW()-INTERVAL '2 minutes'))
        AND NOT EXISTS (SELECT 1 FROM chasterstrike_card_deliveries n WHERE n.session_id=p.session_id AND n.recipient_user_id=p.chaster_user_id AND n.analysis_id=l.id
          AND n.phase=CASE WHEN l.action_status='pending' THEN 'review' ELSE 'result' END)
      ORDER BY l.analyzed_at LIMIT 200
      ON CONFLICT(session_id,recipient_user_id,analysis_id,phase) DO NOTHING`);
    await pool.query("UPDATE chasterstrike_card_deliveries SET status='unknown',last_result='interrupted' WHERE status='sending' AND attempted_at<NOW()-INTERVAL '5 minutes'");
    await pool.query("UPDATE chasterstrike_card_deliveries SET status='expired' WHERE status='queued' AND (COALESCE(retry_requested_at,created_at)<NOW()-INTERVAL '24 hours' OR attempts>=48)");
    await pool.query("UPDATE chasterstrike_bot_messages SET status='unknown',last_result='interrupted' WHERE status='sending' AND attempted_at<NOW()-INTERVAL '5 minutes'");
    await pool.query("UPDATE chasterstrike_bot_messages SET status='expired' WHERE status='queued' AND (created_at<NOW()-INTERVAL '24 hours' OR attempts>=48)");
  }
  async function deliver(job) {
    const finish = (status, reason) => pool.query(`UPDATE chasterstrike_card_deliveries SET status=$2,last_result=$3,
      sent_at=CASE WHEN $2='sent' THEN NOW() ELSE sent_at END,next_attempt_at=NOW()+INTERVAL '2 minutes' WHERE id=$1`, [job.id,status,reason]);
    let sending = false;
    try {
      const rows = await pool.query(`SELECT p.*,s.lock_id,s.chaster_user_id AS wearer_id,s.status AS session_status,s.deleted_at,l.*
        FROM chasterstrike_card_preferences p JOIN chasterstrike_extension_sessions s USING(session_id)
        JOIN chasterstrike_demo_logs l ON l.id=$2 WHERE p.session_id=$1 AND p.chaster_user_id=$3`, [job.session_id,job.analysis_id,job.recipient_user_id]);
      const row = rows.rows[0];
      if (!row?.enabled || row.session_status !== 'active' || row.deleted_at
        || row.stats?.automation?.extensionSessionId !== job.session_id || row.chaster_lock_id !== row.lock_id
        || new Date(row.analyzed_at) < new Date(row.enabled_at)) return finish('cancelled','disabled');
      if (job.phase === 'review' ? row.action_status !== 'pending' : !finalStates.has(row.action_status)) return finish('cancelled','superseded');
      const remote = await deps.chasterApi(`/sessions/${encodeURIComponent(job.session_id)}`);
      const live = remote?.session || remote;
      const lock = live?.lock;
      if (String(lock?._id || '') !== row.lock_id || String(lock?.user?._id || '') !== row.wearer_id || ![lock?.user?._id,lock?.keyholder?._id].includes(row.chaster_user_id) || lock.status !== 'locked') return finish('cancelled','inactive');
      const steamId = await deps.steamIdentity(row.chaster_user_id,row.lock_id);
      if (steamId !== row.steam_id || await deps.steamIdentity(row.wearer_id,row.lock_id) !== row.player_steam_id) return finish('cancelled','identity_changed');
      const current = await pool.query(`SELECT p.enabled,p.discreet,p.performance,l.action_status,l.applied_actions FROM chasterstrike_card_preferences p
        JOIN chasterstrike_demo_logs l ON l.id=$4 WHERE p.session_id=$1 AND p.chaster_user_id=$2 AND p.steam_id=$3`,[job.session_id,row.chaster_user_id,steamId,job.analysis_id]);
      if (!current.rows[0]?.enabled) return finish('cancelled','disabled');
      if (job.phase === 'review' ? current.rows[0].action_status !== 'pending' : !finalStates.has(current.rows[0].action_status)) return finish('cancelled','superseded');
      const card = await deps.cards.issue({sessionId:job.session_id,recipient:row.chaster_user_id,steamId,analysisId:job.analysis_id});
      sending = true;
      const result = await deps.transport('/messages',{id:job.id,steamId,...card});
      if (result.status === 'sent') return finish('sent','sent');
      if (result.retryable === true && ['offline','add_friend','rate_limited','busy','unavailable'].includes(result.status)) return finish('queued',result.status);
      return finish(result.status === 'rejected' ? 'rejected' : 'unknown', 'unconfirmed');
    } catch {
      return finish(sending ? 'unknown' : 'queued', sending ? 'unconfirmed' : 'waiting');
    }
  }
  async function tick() {
    if (running || !deps.enabled()) return;
    running = true;
    try {
      await deps.ensureSchema();
      await scan();
      await pool.query("DELETE FROM chasterstrike_card_links WHERE expires_at<NOW()");
      for (let n=0;n<10;n++) {
        const claimed = await pool.query(`UPDATE chasterstrike_card_deliveries SET status='sending',attempted_at=NOW(),attempts=attempts+1
          WHERE id=(SELECT id FROM chasterstrike_card_deliveries WHERE status='queued' AND next_attempt_at<=NOW()
            ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
        if (!claimed.rows[0]) break;
        await deliver(claimed.rows[0]);
      }
      await experience.scanAlerts();
      for (let n=0;n<10;n++) {
        const claimed = await pool.query(`UPDATE chasterstrike_bot_messages SET status='sending',attempted_at=NOW(),attempts=attempts+1
          WHERE id=(SELECT id FROM chasterstrike_bot_messages WHERE status='queued' AND next_attempt_at<=NOW()
            ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
        const job = claimed.rows[0];
        if (!job) break;
        const current = await pool.query(`SELECT p.enabled,p.notification_options,p.steam_id,s.status,s.deleted_at,s.lock_id
          FROM chasterstrike_card_preferences p JOIN chasterstrike_extension_sessions s USING(session_id)
          WHERE p.session_id=$1 AND p.chaster_user_id=$2 LIMIT 1`, [job.session_id, job.recipient_user_id]);
        const live = current.rows[0];
        if (!live || !noticeAllowed(live,job) || live.status !== 'active' || live.deleted_at || live.lock_id !== job.lock_id || live.steam_id !== job.steam_id) {
          await pool.query("UPDATE chasterstrike_bot_messages SET status='cancelled',last_result='consent_changed' WHERE id=$1", [job.id]);
          continue;
        }
        let result;
        // Notices use the same current-member boundary as cards, not a stale recipient link.
        try {
          const remote = await deps.chasterApi(`/sessions/${encodeURIComponent(job.session_id)}`);
          const lock = (remote?.session || remote)?.lock;
          if (lock?._id !== job.lock_id || lock.status !== 'locked' || ![lock.user?._id,lock.keyholder?._id].includes(job.recipient_user_id)
            || await deps.steamIdentity(job.recipient_user_id,job.lock_id) !== job.steam_id) {
            await pool.query("UPDATE chasterstrike_bot_messages SET status='cancelled',last_result='identity_changed' WHERE id=$1",[job.id]);
            continue;
          }
        } catch {
          await pool.query("UPDATE chasterstrike_bot_messages SET status='queued',next_attempt_at=NOW()+INTERVAL '2 minutes',last_result='waiting' WHERE id=$1",[job.id]);
          continue;
        }
        try { result = await deps.transport('/messages', { id: job.id, steamId: job.steam_id, message: job.message }); }
        catch { result = { status: 'queued', retryable: true }; }
        const retry = result?.retryable === true && ['offline','add_friend','rate_limited','busy','unavailable'].includes(result.status);
        const status = result?.status === 'sent' ? 'sent' : retry ? 'queued' : (result?.status === 'rejected' ? 'rejected' : 'unknown');
        await pool.query(`UPDATE chasterstrike_bot_messages SET status=$2,last_result=$3,
          sent_at=CASE WHEN $2='sent' THEN NOW() ELSE sent_at END,next_attempt_at=NOW()+INTERVAL '2 minutes' WHERE id=$1`, [job.id,status,String(result?.status || 'unconfirmed').slice(0,80)]);
      }
    } finally { running = false; }
  }
  return { preference, initialize, register, tick, deliver, scan, changePreference, queueMessage, overview:experience.overview };
}

function resolverTransport(url, token, fetchImpl = fetch) {
  return async (route, body) => {
    const target = new URL(route, url);
    if (target.protocol !== 'https:' && process.env.NODE_ENV === 'production') throw new Error('Messaging requires HTTPS.');
    const response = await fetchImpl(target, { method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify(body),signal:AbortSignal.timeout(25000) });
    if (!response.ok) throw new Error('Messaging service unavailable.');
    return response.json();
  };
}
module.exports = { createNotifications, messageFor, resolverTransport, DEFAULTS };
