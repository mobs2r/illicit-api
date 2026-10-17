'use strict';
const {participants}=require('./workspace');
const {cardData,renderCard}=require('./player-card');
const {id,publicPostText}=require('./x-client');
const finalStates=['applied','partial','failed','skipped'];
const fail=(statusCode,message)=>Object.assign(new Error(message),{statusCode});
function publicCard(log,lock){
  // Public publication is a separate explicit opt-in. It uses the complete
  // Steam-style card, while cardData still allowlists every rendered field.
  return cardData(log,{discreet:false,identity_only:false,performance:true},lock);
}
function caption(data){return publicPostText(`Chaster-Strike | ${data.mapName} | ${data.outcome||'MATCH'}${data.stats?'\n'+data.stats:''}`).slice(0,260);}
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
    let account=await deps.accountForChaster(client,chasterId,lockId);
    // Standalone extension users can still bind to their existing Omerta
    // account through the exact Steam identity they verified in both places.
    if(!account&&deps.steamIdentity){
      const steamId=await deps.steamIdentity(chasterId,lockId);
      if(/^7656119\d{10}$/.test(steamId||''))account=steamId;
    }
    if(!account)return null;
    const rows=(await client.query("SELECT i.provider_user_id FROM auth_identities i JOIN players p ON p.steam_id=i.account_id WHERE i.account_id=$1 AND i.provider='x' AND p.deleted_at IS NULL AND p.banned_at IS NULL LIMIT 2",[account])).rows;
    return rows.length===1&&id(rows[0].provider_user_id)?rows[0].provider_user_id:null;
  }
  async function preference(source){
    const who=participants(source),recipient=await linked(who.actor,who.lockId);
    const row=(await pool.query('SELECT dm_enabled,public_enabled,x_user_id FROM chasterstrike_x_preferences WHERE session_id=$1 AND chaster_user_id=$2',[who.id,who.actor])).rows[0];
    const ready=await bot.status(),same=recipient&&recipient===row?.x_user_id;
    const last=(await pool.query('SELECT channel,status,last_result,sent_at FROM chasterstrike_x_deliveries WHERE session_id=$1 AND recipient_user_id=$2 ORDER BY created_at DESC LIMIT 2',[who.id,who.actor])).rows;
    const posting=deps.postsEnabled?.()===true;
    return {linked:Boolean(recipient),available:ready.connected,dm:false,public:posting&&same&&row?.public_enabled===true,canPublish:who.role==='wearer',deliveries:last.map(r=>({channel:r.channel,status:r.status,sentAt:r.sent_at||null}))};
  }
  async function presence(){
    // Stored grant only. status() reads chasterstrike_x_bot and does not call X.
    const ready=await bot.status().catch(()=>({configured:false,connected:false}));
    const inbox=deps.inboxEnabled?.()===true,posts=deps.postsEnabled?.()===true,connected=ready.connected===true;
    const health=!ready.configured?'unavailable':!connected?'offline':inbox||posts?'ready':'paused';
    return {handle:'ChasterStrike',configured:ready.configured===true,connected,inbox:inbox?'enabled':'paused',posts:posts?'enabled':'paused',health};
  }
  async function save(source,input){
    const who=participants(source);
    if(typeof input?.dm!=='boolean'||typeof input?.public!=='boolean')throw fail(400,'Choose valid Xwitter settings.');
    const publish=deps.postsEnabled?.()===true&&input.public===true;
    if(publish&&who.role!=='wearer')throw fail(403,'Only the wearer can publish their match.');
    if(publish&&!(await bot.status()).connected)throw fail(409,'The Xwitter bot is not connected yet.');
    const recipient=await linked(who.actor,who.lockId);
    if(publish&&!recipient)throw fail(409,'Link your Xwitter account in Omerta Chat first.');
    await deps.saveSession(pool,source);
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      if(recipient)await client.query(`INSERT INTO chasterstrike_x_preferences(session_id,chaster_user_id,x_user_id,dm_enabled,public_enabled)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(session_id,chaster_user_id) DO UPDATE SET
        x_user_id=EXCLUDED.x_user_id,dm_enabled=EXCLUDED.dm_enabled,public_enabled=EXCLUDED.public_enabled,
        dm_since=CASE WHEN EXCLUDED.dm_enabled AND (NOT chasterstrike_x_preferences.dm_enabled OR chasterstrike_x_preferences.x_user_id<>EXCLUDED.x_user_id) THEN NOW() ELSE chasterstrike_x_preferences.dm_since END,
        public_since=CASE WHEN EXCLUDED.public_enabled AND (NOT chasterstrike_x_preferences.public_enabled OR chasterstrike_x_preferences.x_user_id<>EXCLUDED.x_user_id) THEN NOW() ELSE chasterstrike_x_preferences.public_since END,
        revision=chasterstrike_x_preferences.revision+CASE WHEN (chasterstrike_x_preferences.dm_enabled,chasterstrike_x_preferences.public_enabled,chasterstrike_x_preferences.x_user_id) IS DISTINCT FROM (EXCLUDED.dm_enabled,EXCLUDED.public_enabled,EXCLUDED.x_user_id) THEN 1 ELSE 0 END,updated_at=NOW()`,[who.id,who.actor,recipient,false,publish]);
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
    if(deps.postsEnabled?.()!==true)return;
    await pool.query(`UPDATE chasterstrike_x_deliveries SET status='unknown',last_result='interrupted' WHERE status IN ('preparing','sending') AND attempted_at<NOW()-INTERVAL '5 minutes'`);
    await pool.query(`UPDATE chasterstrike_x_deliveries SET status='expired' WHERE status='queued' AND (created_at<NOW()-INTERVAL '24 hours' OR attempts>=12)`);
    await pool.query(`INSERT INTO chasterstrike_x_deliveries(session_id,recipient_user_id,analysis_id,channel,x_user_id,revision)
      SELECT p.session_id,p.chaster_user_id,l.id,c.channel,p.x_user_id,p.revision FROM chasterstrike_x_preferences p
      JOIN chasterstrike_extension_sessions s USING(session_id)
      JOIN chasterstrike_demo_logs l ON l.chaster_lock_id=s.lock_id AND l.stats->'automation'->>'extensionSessionId'=s.session_id
      CROSS JOIN (VALUES('public')) c(channel)
      WHERE s.status='active' AND s.deleted_at IS NULL AND l.source_type='share_code'
      AND l.action_status IN ('applied','partial','failed','skipped') AND l.analyzed_at>NOW()-INTERVAL '24 hours'
      AND p.public_enabled AND p.chaster_user_id=s.chaster_user_id AND l.analyzed_at>=p.public_since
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
    if(job.channel==='dm')return finish('cancelled','dm_paused');
    if(deps.postsEnabled?.()!==true)return finish('cancelled','posts_paused');
    try{
      const row=(await pool.query(rowSql,[job.session_id,job.analysis_id,job.recipient_user_id])).rows[0];
      if(!currentConsent(row,job))return finish('cancelled','consent_changed');
      const remote=await deps.chasterApi(`/sessions/${encodeURIComponent(job.session_id)}`),lock=(remote?.session||remote)?.lock;
      if(lock?._id!==row.lock_id||lock.status!=='locked'||lock.user?._id!==row.wearer_id||![lock.user?._id,lock.keyholder?._id].includes(job.recipient_user_id))return finish('cancelled','inactive');
      if(await linked(job.recipient_user_id,row.lock_id)!==job.x_user_id||await deps.steamIdentity(row.wearer_id,row.lock_id)!==row.player_steam_id)return finish('cancelled','identity_changed');
      const prefs={discreet:row.discreet!==false,performance:row.performance!==false,identity_only:row.identity_only===true};
      const data=job.channel==='public'?publicCard(row,lock):cardData(row,prefs,lock);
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
    try{await deps.ensureSchema();
      await pool.query('UPDATE chasterstrike_x_preferences SET dm_enabled=false, updated_at=NOW() WHERE dm_enabled');
      await pool.query(`UPDATE chasterstrike_x_deliveries SET status='cancelled', last_result='dm_paused' WHERE channel='dm' AND status IN ('queued','preparing')`);
      if(deps.postsEnabled?.()!==true){
        await pool.query('UPDATE chasterstrike_x_preferences SET public_enabled=false, updated_at=NOW() WHERE public_enabled');
        await pool.query(`UPDATE chasterstrike_x_deliveries SET status='cancelled', last_result='posts_paused' WHERE channel='public' AND status IN ('queued','preparing')`);
        return;
      }
      if(!(await bot.status()).connected)return;await scan();
      for(let n=0;n<4;n++){
        const job=(await pool.query(`UPDATE chasterstrike_x_deliveries SET status='preparing',attempted_at=NOW(),attempts=attempts+1
          WHERE id=(SELECT id FROM chasterstrike_x_deliveries WHERE status='queued' AND next_attempt_at<=NOW() ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`)).rows[0];
        if(!job)break;await deliver(job);
      }
    }finally{running=false;}
  }
  return {preference,save,register,tick,scan,deliver,presence};
}
module.exports={createXReports,publicCard,caption,currentConsent};
