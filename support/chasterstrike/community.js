'use strict';
const {participants}=require('./workspace');
const {publicStats}=require('./public-feed');
// Both the match and the current wearer preference must permit publication.
const SHARED=`FROM chasterstrike_demo_logs l
  WHERE l.public_feed=true AND l.action_status IN ('applied','partial','skipped') AND EXISTS (
    SELECT 1 FROM chasterstrike_card_preferences p JOIN chasterstrike_extension_sessions s USING(session_id)
    WHERE s.session_id=l.stats->'automation'->>'extensionSessionId' AND s.lock_id=l.chaster_lock_id
      AND s.chaster_user_id=p.chaster_user_id AND p.steam_id=l.player_steam_id
      AND s.status='active' AND s.deleted_at IS NULL AND p.public_feed=true
      AND p.discreet=false AND p.identity_only=false)`;
async function loadCommunity(pool,{kind='leaderboard',page=0}={}) {
  const offset=Math.max(0,Math.min(200,Number.isSafeInteger(page)?page:0))*5;
  if(kind==='matches'){
    const {rows}=await pool.query(`SELECT l.id,l.map_name,l.player_name,l.stats,l.analyzed_at,l.public_identity AS identity_only
      ${SHARED} ORDER BY l.analyzed_at DESC,l.id DESC LIMIT 6 OFFSET $1`,[offset]);
    return {kind,hasNext:rows.length>5,items:rows.slice(0,5).map(row=>({id:row.id,...publicStats(row.stats,row)}))};
  }
  const {rows}=await pool.query(`SELECT l.player_steam_id,
      (array_agg(l.player_name ORDER BY l.analyzed_at DESC,l.id DESC))[1] AS name,
      COUNT(*)::int AS matches,COUNT(*) FILTER(WHERE l.stats->>'result'='win')::int AS wins,
      COALESCE(SUM((l.stats->>'kills')::int),0)::int AS kills,
      COALESCE(SUM((l.stats->>'deaths')::int),0)::int AS deaths
    ${SHARED} AND l.public_identity=false GROUP BY l.player_steam_id
    ORDER BY wins DESC,kills DESC,l.player_steam_id LIMIT 6 OFFSET $1`,[offset]);
  return {kind:'leaderboard',hasNext:rows.length>5,items:rows.slice(0,5).map((r,i)=>({
    rank:offset+i+1,name:String(r.name||'Player').slice(0,80),matches:r.matches,wins:r.wins,kills:r.kills,deaths:r.deaths
  }))};
}
function registerCommunity(app,authenticate,deps){
  app.post('/api/chasterstrike/extension/community',authenticate,async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    try{
      const who=participants(req.chasterExtensionSession);
      if(req.chasterExtensionSession.session.lock.status!=='locked')return res.status(403).json({error:'Lock inactive.'});
      if(!deps.rateLimit(`strike-community:${who.actor}`,60000,30))return res.status(429).json({error:'Try again shortly.'});
      await deps.ensureSchema();
      res.json(await loadCommunity(deps.pool,req.body));
    }catch(error){res.status(error.statusCode||503).json({error:'Leaderboard unavailable.'});}
  });
}
module.exports={registerCommunity,loadCommunity,SHARED};
