'use strict';
const {participants}=require('./workspace');
const {publicLock}=require('./extension');
const clean=value=>String(value||'Player').replace(/[\u0000-\u001f\u007f]/g,'').slice(0,80);
function publicRoster(roster,shared,viewerSteam){
  return roster.slice(0,64).filter(row=>/^7656119\d{10}$/.test(row.steamId||''))
    .map(row=>({name:clean(row.name),steamUrl:`https://steamcommunity.com/profiles/${row.steamId}`,kills:Math.max(0,Math.min(10000,Number(row.kills)||0)),deaths:Math.max(0,Math.min(10000,Number(row.deaths)||0)),assists:Math.max(0,Math.min(10000,Number(row.assists)||0)),you:row.steamId===viewerSteam,chasterShared:shared.has(row.steamId),...(shared.get?.(row.steamId)||{})}))
    .sort((a,b)=>b.kills-a.kills||a.deaths-b.deaths||b.assists-a.assists).map((row,i)=>({rank:i+1,...row}));
}
function registerMatchLeaderboard(app,authenticate,deps){
  app.post('/api/chasterstrike/extension/match-leaderboard',authenticate,async(req,res)=>{
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
    try{
      const source=req.chasterExtensionSession,who=participants(source);
      if(source.session.lock.status!=='locked'||!/^[a-f0-9-]{36}$/i.test(req.body.analysisId||''))return res.status(404).json({error:'Match unavailable.'});
      if(!deps.rateLimit(`strike-match-board:${who.actor}`,60000,30))return res.status(429).json({error:'Try again shortly.'});
      const {config}=await deps.hydrate({session_id:who.id,config:source.session.config});
      if(config.leaderboardEnabled===false)return res.json({players:[],disabled:true});
      const result=await deps.pool.query(`SELECT player_steam_id,stats FROM chasterstrike_demo_logs WHERE id=$1 AND chaster_lock_id=$2
        AND stats->'automation'->>'extensionSessionId'=$3 LIMIT 1`,[req.body.analysisId,who.lockId,who.id]);
      const row=result.rows[0];
      if(!row||row.player_steam_id!==await deps.steamIdentity(who.wearer,who.lockId))return res.status(404).json({error:'Match unavailable.'});
      const roster=Array.isArray(row.stats?.roster)?row.stats.roster.slice(0,64):[];
      const ids=[...new Set(roster.map(r=>r.steamId).filter(id=>/^7656119\d{10}$/.test(id||'')))];
      const shared=new Map();
      if(ids.length){
        const prefs=await deps.pool.query(`SELECT DISTINCT ON(p.steam_id) p.steam_id,p.chaster_user_id,p.share_connection,p.discreet,s.session_id,s.lock_id
          FROM chasterstrike_card_preferences p JOIN chasterstrike_extension_sessions s USING(session_id)
          WHERE p.steam_id=ANY($1::text[]) AND s.status='active' AND s.deleted_at IS NULL
          ORDER BY p.steam_id,p.updated_at DESC,p.session_id`,[ids]);
        for(const pref of prefs.rows){
          if(!pref.share_connection||pref.discreet)continue;
          try{
            const remote=await deps.chasterApi(`/sessions/${encodeURIComponent(pref.session_id)}`),lock=(remote?.session||remote)?.lock;
            if(lock?._id!==pref.lock_id||lock.status!=='locked'||![lock.user?._id,lock.keyholder?._id].includes(pref.chaster_user_id))continue;
            if(await deps.steamIdentity(pref.chaster_user_id,pref.lock_id)===pref.steam_id){
              const person=lock.user?._id===pref.chaster_user_id?lock.user:lock.keyholder;
              const profile={chasterUrl:person?.username?`https://chaster.app/user/${encodeURIComponent(person.username)}`:null};
              // A shared connection does not authorize sharing a complete extension lock.
              // Only the authenticated viewer's already-redacted lock may supply time.
              const visible=source.lockForUser;
              profile.timer=lock.user?._id!==pref.chaster_user_id?{state:'unavailable',remainingSeconds:null}:
                pref.lock_id===who.lockId&&visible?publicLock(visible).timer:{state:'hidden',remainingSeconds:null};
              shared.set(pref.steam_id,profile);
            }
          }catch{}
        }
      }
      res.json({players:publicRoster(roster,shared,await deps.steamIdentity(who.actor,who.lockId)),unavailable:!roster.length});
    }catch(error){res.status(error.statusCode===403?403:503).json({error:'Match leaderboard unavailable.'});}
  });
}
module.exports={registerMatchLeaderboard,publicRoster};
