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
function feedMatch(row) {
  const stats=publicStats(row.stats,row),source=row.stats||{};
  const count=value=>typeof value==='number'&&Number.isFinite(value)?Math.max(0,Math.min(100000,Math.floor(value))):null;
  return {id:row.id,...stats,
    steamUrl:!row.discreet&&!row.identity_only&&/^7656119\d{10}$/.test(row.player_steam_id||'')?`https://steamcommunity.com/profiles/${row.player_steam_id}`:null,
    roundsWon:count(source.roundsWon),roundsLost:count(source.roundsLost),
    headshots:count(source.headshots),mvps:count(source.mvps),clutchesWon:count(source.clutchesWon)};
}
async function loadCommunity(pool,{page=0}={}) {
  const offset=Math.max(0,Math.min(200,Number.isSafeInteger(page)?page:0))*5;
  const {rows}=await pool.query(`SELECT l.id,l.map_name,l.player_name,l.player_steam_id,l.stats,l.analyzed_at,l.public_identity AS identity_only
    ${SHARED} ORDER BY l.analyzed_at DESC,l.id DESC LIMIT 6 OFFSET $1`,[offset]);
  return {kind:'matches',hasNext:rows.length>5,items:rows.slice(0,5).map(feedMatch)};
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
    }catch(error){res.status(error.statusCode||503).json({error:'Community feed unavailable.'});}
  });
}
module.exports={registerCommunity,loadCommunity,feedMatch,SHARED};
