'use strict';
const {participants}=require('./workspace');
const {cardData,renderCard}=require('./player-card');
function registerCardPreview(app,authenticate,deps){
  let rendering=0;
  app.post('/api/chasterstrike/extension/playercard',authenticate,async(req,res)=>{
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
    try{
      const source=req.chasterExtensionSession,who=participants(source),lock=source.session.lock;
      if(lock.status!=='locked'||!/^[a-f0-9-]{36}$/i.test(req.body.analysisId||''))return res.status(404).end();
      if(rendering>=3||!deps.rateLimit(`strike-preview:${who.actor}`,60000,30))return res.status(429).end();
      const result=await deps.pool.query(`SELECT * FROM chasterstrike_demo_logs WHERE id=$1 AND chaster_lock_id=$2
        AND stats->'automation'->>'extensionSessionId'=$3 LIMIT 1`,[req.body.analysisId,who.lockId,who.id]);
      const row=result.rows[0];
      if(!row||row.player_steam_id!==await deps.steamIdentity(who.wearer,who.lockId))return res.status(404).end();
      const pref=await deps.pool.query('SELECT discreet,performance,identity_only FROM chasterstrike_card_preferences WHERE session_id=$1 AND chaster_user_id=$2',[who.id,who.actor]);
      if(rendering>=3)return res.status(429).end();
      rendering++;
      try{res.type('png').send(await (deps.render||renderCard)(cardData(row,{discreet:false,performance:true,...pref.rows[0]},lock)));}
      finally{rendering--;}
    }catch(error){res.status(error.statusCode===403?403:503).end();}
  });
}
module.exports={registerCardPreview};
