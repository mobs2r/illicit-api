'use strict';
const crypto = require('node:crypto');
const { cardData, renderCard } = require('./player-card');
const { DEFAULTS } = require('./notifications');
const hash = token => crypto.createHash('sha256').update(token).digest('hex');
function createCardLinks(deps) {
  let rendering = 0;
  async function issue({sessionId,recipient,steamId,analysisId,purpose='notification'}) {
    const token = crypto.randomBytes(32).toString('hex');
    await deps.pool.query(`INSERT INTO chasterstrike_card_links(token_hash,session_id,recipient_user_id,steam_id,analysis_id,purpose) VALUES($1,$2,$3,$4,$5,$6)`,[hash(token),sessionId,recipient,steamId,analysisId,purpose]);
    return {imageUrl:`https://illicit.up.railway.app/api/chasterstrike/cards/${token}.png`};
  }
  async function dataFor(token) {
    if(!/^[a-f0-9]{64}$/.test(token))return null;
    const found=await deps.pool.query(`SELECT c.*,s.lock_id,s.chaster_user_id AS wearer_id,l.* FROM chasterstrike_card_links c
      JOIN chasterstrike_extension_sessions s USING(session_id) JOIN chasterstrike_demo_logs l ON l.id=c.analysis_id
      WHERE c.token_hash=$1 AND c.expires_at>NOW() AND s.status='active' AND s.deleted_at IS NULL`,[hash(token)]);
    const row=found.rows[0];
    if(!row || row.chaster_lock_id!==row.lock_id || row.stats?.automation?.extensionSessionId!==row.session_id)return null;
    const remote=await deps.chasterApi(`/sessions/${encodeURIComponent(row.session_id)}`), lock=(remote?.session||remote)?.lock;
    if(lock?._id!==row.lock_id || lock.status!=='locked' || lock.user?._id!==row.wearer_id || ![lock.user?._id,lock.keyholder?._id].includes(row.recipient_user_id))return null;
    if(await deps.steamIdentity(row.recipient_user_id,row.lock_id)!==row.steam_id || await deps.steamIdentity(row.wearer_id,row.lock_id)!==row.player_steam_id)return null;
    const pref=await deps.pool.query('SELECT enabled,discreet,performance,identity_only FROM chasterstrike_card_preferences WHERE session_id=$1 AND chaster_user_id=$2 AND steam_id=$3',[row.session_id,row.recipient_user_id,row.steam_id]);
    if(row.purpose==='notification'&&!pref.rows[0]?.enabled)return null;
    return cardData(row,{...DEFAULTS,...pref.rows[0]},lock);
  }
  function register(app) {
    app.get('/api/chasterstrike/cards/:token.png',async(req,res)=>{
      res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow, noarchive'});
      if(rendering>=3 || !deps.rateLimit(`strike-card:${req.ip}`,60000,60))return res.status(429).end();
      rendering++;
      try { const data=await dataFor(req.params.token);if(!data)return res.status(404).end();res.type('png').send(await renderCard(data)); }
      catch {res.status(503).end();}
      finally {rendering--;}
    });
  }
  return {issue,dataFor,register};
}
module.exports={createCardLinks};
