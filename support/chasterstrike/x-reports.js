'use strict';
const {participants}=require('./workspace');
const {cardData,renderCard}=require('./player-card');
const {id}=require('./x-client');
const finalStates=['applied','partial','failed','skipped'];
const publicMaps=new Set('de_mirage de_dust2 de_inferno de_nuke de_overpass de_train de_vertigo de_cache de_cbble de_anubis de_ancient cs_office cs_italy'.split(' '));
const fail=(statusCode,message)=>Object.assign(new Error(message),{statusCode});
function publicCard(log,prefs={}){
  // Construct from an allowlist, never redact the original private card.
  const stats=log.stats||{},safe={map_name:publicMaps.has(log.map_name)?log.map_name:null,analyzed_at:log.analyzed_at,action_status:'skipped',stats:{}};
  for(const key of ['kills','deaths','assists','roundsWon','roundsLost','matchTime']){
    const value=stats[key];if(typeof value==='number'&&Number.isFinite(value)&&value>=0)safe.stats[key]=value;
  }
  safe.stats.result=['win','loss','tie'].includes(stats.result)?stats.result:'unknown';
  // No names, rank identifiers, links, action outcomes, or participant roster.
  const data=cardData(safe,{discreet:true,identity_only:true,performance:prefs.performance!==false},{hideTimeLogs:true});
  const kd=prefs.performance!==false&&safe.stats.deaths>0?(Math.min(1000,safe.stats.kills||0)/Math.min(1000,safe.stats.deaths)).toFixed(2):'—';
  return {...data,selfLock:false,testLock:false,time:kd,timeLabel:'K / D',tone:'neutral',date:''};
}
function caption(data){return `Chaster-Strike | ${data.mapName} | ${data.outcome||'MATCH'}${data.stats?'\n'+data.stats:''}`.slice(0,260);}
function currentConsent(row,job){
  return Boolean(row&&row.session_status==='active'&&!row.deleted_at&&row.lock_id===row.chaster_lock_id
    &&row.stats?.automation?.extensionSessionId===job.session_id&&String(row.revision)===String(job.revision)
    &&row.x_user_id===job.x_user_id&&row[job.channel==='dm'?'dm_enabled':'public_enabled']===true
    &&finalStates.includes(row.action_status)&&new Date(row.analyzed_at)>=new Date(row[job.channel==='dm'?'dm_since':'public_since'])
    &&(job.channel!=='public'||row.chaster_user_id===row.wearer_id));
}
function createXReports(deps){
  const {pool,bot}=deps;let running=false;
  async function linked(chasterId,lockId,client=pool){
    const account=await deps.accountForChaster(client,chasterId,lockId);if(!account)return null;
    const rows=(await client.query("SELECT i.provider_user_id FROM auth_identities i JOIN players p ON p.steam_id=i.account_id WHERE i.account_id=$1 AND i.provider='x' AND p.deleted_at IS NULL AND p.banned_at IS NULL LIMIT 2",[account])).rows;
    return rows.length===1&&id(rows[0].provider_user_id)?rows[0].provider_user_id:null;
  }
  async function preference(source){
    const who=participants(source),recipient=await linked(who.actor,who.lockId);
    const row=(await pool.query('SELECT dm_enabled,public_enabled,x_user_id FROM chasterstrike_x_preferences WHERE session_id=$1 AND chaster_user_id=$2',[who.id,who.actor])).rows[0];
    const ready=await bot.status(),same=recipient&&recipient===row?.x_user_id;
    const last=(await pool.query('SELECT channel,status,last_result,sent_at FROM chasterstrike_x_deliveries WHERE session_id=$1 AND recipient_user_id=$2 ORDER BY created_at DESC LIMIT 2',[who.id,who.actor])).rows;
    return {linked:Boolean(recipient),available:ready.connected,dm:same&&row.dm_enabled===true||false,public:same&&row.public_enabled===true||false,canPublish:who.role==='wearer',deliveries:last.map(r=>({channel:r.channel,status:r.status,sentAt:r.sent_at||null}))};
  }
  async function save(source,input){
    const who=participants(source);
    if(typeof input?.dm!=='boolean'||typeof input?.public!=='boolean')throw fail(400,'Choose valid Xwitter settings.');
    if(input.public&&who.role!=='wearer')throw fail(403,'Only the wearer can publish their match.');
    if((input.dm||input.public)&&!(await bot.status()).connected)throw fail(409,'The Xwitter bot is not connected yet.');
    const recipient=await linked(who.actor,who.lockId);
    if((input.dm||input.public)&&!recipient)throw fail(409,'Link your Xwitter account in Omerta Chat first.');
    await deps.saveSession(pool,source);
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      if(recipient)await client.query(`INSERT INTO chasterstrike_x_preferences(session_id,chaster_user_id,x_user_id,dm_enabled,public_enabled)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(session_id,chaster_user_id) DO UPDATE SET
        x_user_id=EXCLUDED.x_user_id,dm_enabled=EXCLUDED.dm_enabled,public_enabled=EXCLUDED.public_enabled,
        dm_since=CASE WHEN EXCLUDED.dm_enabled AND (NOT chasterstrike_x_preferences.dm_enabled OR chasterstrike_x_preferences.x_user_id<>EXCLUDED.x_user_id) THEN NOW() ELSE chasterstrike_x_preferences.dm_since END,
        public_since=CASE WHEN EXCLUDED.public_enabled AND (NOT chasterstrike_x_preferences.public_enabled OR chasterstrike_x_preferences.x_user_id<>EXCLUDED.x_user_id) THEN NOW() ELSE chasterstrike_x_preferences.public_since END,
        revision=chasterstrike_x_preferences.revision+CASE WHEN (chasterstrike_x_preferences.dm_enabled,chasterstrike_x_preferences.public_enabled,chasterstrike_x_preferences.x_user_id) IS DISTINCT FROM (EXCLUDED.dm_enabled,EXCLUDED.public_enabled,EXCLUDED.x_user_id) THEN 1 ELSE 0 END,updated_at=NOW()`,[who.id,who.actor,recipient,input.dm,input.public]);
      else await client.query('UPDATE chasterstrike_x_preferences SET dm_enabled=false,public_enabled=false,revision=revision+1,updated_at=NOW() WHERE session_id=$1 AND chaster_user_id=$2',[who.id,who.actor]);
      await client.query(`UPDATE chasterstrike_x_deliveries d SET status='cancelled',last_result='consent_changed'
        FROM chasterstrike_x_preferences p WHERE d.session_id=$1 AND d.recipient_user_id=$2 AND p.session_id=d.session_id AND p.chaster_user_id=d.recipient_user_id
        AND d.status IN ('queued','preparing') AND (d.revision<>p.revision OR d.x_user_id<>p.x_user_id OR NOT CASE WHEN d.channel='dm' THEN p.dm_enabled ELSE p.public_enabled END)`,[who.id,who.actor]);
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    return preference(source);
  }
  function register(app,authenticate){
    app.post('/api/chasterstrike/extension/x-reports',authenticate,async(req,res)=>{
      res.setHeader('Cache-Control','no-store');try{await deps.ensureSchema();const who=participants(req.chasterExtensionSession);
        if(!deps.rateLimit(`strike-x-preferences:${who.actor}`,60000,6))throw fail(429,'Try again shortly.');
        res.json({xReports:await save(req.chasterExtensionSession,req.body)});
      }catch(error){res.status(error.statusCode||503).json({error:error.statusCode?error.message:'Could not update Xwitter reports.'});}
    });
  }
  async function scan(){
    await pool.query(`UPDATE chasterstrike_x_deliveries SET status='unknown',last_result='interrupted' WHERE status IN ('preparing','sending') AND attempted_at<NOW()-INTERVAL '5 minutes'`);
    await pool.query(`UPDATE chasterstrike_x_deliveries SET status='expired' WHERE status='queued' AND (created_at<NOW()-INTERVAL '24 hours' OR attempts>=12)`);
    await pool.query(`INSERT INTO chasterstrike_x_deliveries(session_id,recipient_user_id,analysis_id,channel,x_user_id,revision)
      SELECT p.session_id,p.chaster_user_id,l.id,c.channel,p.x_user_id,p.revision FROM chasterstrike_x_preferences p
      JOIN chasterstrike_extension_sessions s USING(session_id)
      JOIN chasterstrike_demo_logs l ON l.chaster_lock_id=s.lock_id AND l.stats->'automation'->>'extensionSessionId'=s.session_id
      CROSS JOIN (VALUES('dm'),('public')) c(channel)
      WHERE s.status='active' AND s.deleted_at IS NULL AND l.source_type='share_code'
      AND l.action_status IN ('applied','partial','failed','skipped') AND l.analyzed_at>NOW()-INTERVAL '24 hours'
      AND CASE WHEN c.channel='dm' THEN p.dm_enabled AND l.analyzed_at>=p.dm_since
        ELSE p.public_enabled AND p.chaster_user_id=s.chaster_user_id AND l.analyzed_at>=p.public_since END
      AND NOT EXISTS (SELECT 1 FROM chasterstrike_x_deliveries d WHERE d.analysis_id=l.id AND d.channel=c.channel
        AND (c.channel='public' OR d.session_id=p.session_id AND d.recipient_user_id=p.chaster_user_id))
      ORDER BY l.analyzed_at LIMIT 100 ON CONFLICT DO NOTHING`);
  }
  const rowSql=`SELECT p.*,s.lock_id,s.chaster_user_id AS wearer_id,s.status AS session_status,s.deleted_at,l.*,
      cp.discreet,cp.performance,cp.identity_only
      FROM chasterstrike_x_preferences p JOIN chasterstrike_extension_sessions s USING(session_id)
      JOIN chasterstrike_demo_logs l ON l.id=$2
      LEFT JOIN chasterstrike_card_preferences cp ON cp.session_id=p.session_id AND cp.chaster_user_id=p.chaster_user_id
      WHERE p.session_id=$1 AND p.chaster_user_id=$3`;
  async function deliver(job){
    let sending=false;const finish=(status,reason,providerId=null)=>pool.query(`UPDATE chasterstrike_x_deliveries SET status=$2,last_result=$3,provider_id=$4,sent_at=CASE WHEN $2='sent' THEN NOW() ELSE sent_at END,next_attempt_at=NOW()+INTERVAL '5 minutes' WHERE id=$1 AND status IN ('preparing','sending')`,[job.id,status,reason,providerId]);
    try{
      const row=(await pool.query(rowSql,[job.session_id,job.analysis_id,job.recipient_user_id])).rows[0];
      if(!currentConsent(row,job))return finish('cancelled','consent_changed');
      const remote=await deps.chasterApi(`/sessions/${encodeURIComponent(job.session_id)}`),lock=(remote?.session||remote)?.lock;
      if(lock?._id!==row.lock_id||lock.status!=='locked'||lock.user?._id!==row.wearer_id||![lock.user?._id,lock.keyholder?._id].includes(job.recipient_user_id))return finish('cancelled','inactive');
      if(await linked(job.recipient_user_id,row.lock_id)!==job.x_user_id||await deps.steamIdentity(row.wearer_id,row.lock_id)!==row.player_steam_id)return finish('cancelled','identity_changed');
      const prefs={discreet:row.discreet!==false,performance:row.performance!==false,identity_only:row.identity_only===true};
      const data=job.channel==='public'?publicCard(row,prefs):cardData(row,prefs,lock);
      const image=await (deps.render||renderCard)(data);
      const send=await bot.prepare(job.channel,job.x_user_id,image,caption(data));
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        // Serialize final send with preference opt-out; no historical resends.
        const latest=(await client.query(rowSql+' FOR UPDATE OF p',[job.session_id,job.analysis_id,job.recipient_user_id])).rows[0];
        if(!currentConsent(latest,job)||await linked(job.recipient_user_id,row.lock_id,client)!==job.x_user_id){await client.query('ROLLBACK');return finish('cancelled','consent_changed');}
        // Commit sending separately so a crash/ambiguous network response is never resent.
        const claimed=await pool.query("UPDATE chasterstrike_x_deliveries SET status='sending' WHERE id=$1 AND status='preparing' RETURNING id",[job.id]);
        if(!claimed.rows.length){await client.query('ROLLBACK');return;}
        sending=true;const providerId=await send();await finish('sent','sent',providerId);await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
    }catch(error){return finish(sending?'unknown':error.retryable||!error.reason?'queued':'rejected',sending?'unconfirmed':['rate_limited','connection_error','authorization_required','api_access_required','permission_denied','wrong_bot_account','consent_changed'].includes(error.reason)?error.reason:'unavailable');}
  }
  async function tick(){
    if(running||!deps.enabled())return;running=true;
    try{await deps.ensureSchema();if(!(await bot.status()).connected)return;await scan();
      for(let n=0;n<4;n++){
        const job=(await pool.query(`UPDATE chasterstrike_x_deliveries SET status='preparing',attempted_at=NOW(),attempts=attempts+1
          WHERE id=(SELECT id FROM chasterstrike_x_deliveries WHERE status='queued' AND next_attempt_at<=NOW() ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`)).rows[0];
        if(!job)break;await deliver(job);
      }
    }finally{running=false;}
  }
  return {preference,save,register,tick,scan,deliver};
}
module.exports={createXReports,publicCard,caption,currentConsent};
