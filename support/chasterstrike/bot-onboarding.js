'use strict';
const validSteam = value => /^7656119\d{10}$/.test(value || '');

function createBotOnboarding(deps) {
  const {pool} = deps;
  let running = false;
  async function enroll(row) {
    const remote = await deps.chasterApi(`/sessions/${encodeURIComponent(row.session_id)}`);
    const lock = (remote?.session || remote)?.lock;
    if (lock?._id !== row.lock_id || lock.user?._id !== row.chaster_user_id || lock.status !== 'locked') return true;
    const steamId = await deps.steamIdentity(row.chaster_user_id, row.lock_id);
    if (!validSteam(steamId)) return false;
    // Existing opt-outs and privacy choices always win over new-lock defaults.
    await pool.query(`INSERT INTO chasterstrike_card_preferences
      (session_id,chaster_user_id,steam_id,enabled,discreet,identity_only,performance)
      VALUES($1,$2,$3,true,true,true,true) ON CONFLICT(session_id,chaster_user_id) DO NOTHING`,
      [row.session_id,row.chaster_user_id,steamId]);
    await pool.query(`INSERT INTO chasterstrike_friend_requests(steam_id,session_id,chaster_user_id,lock_id)
      SELECT $3,$1,$2,$4 FROM chasterstrike_card_preferences
      WHERE session_id=$1 AND chaster_user_id=$2 AND steam_id=$3 AND enabled=true
      ON CONFLICT(steam_id) DO NOTHING`,[row.session_id,row.chaster_user_id,steamId,row.lock_id]);
    return true;
  }
  async function invite(job) {
    let result, attempted = false;
    try {
      const current = await pool.query(`SELECT p.enabled,p.steam_id,s.status,s.deleted_at,s.lock_id,s.chaster_user_id
        FROM chasterstrike_card_preferences p JOIN chasterstrike_extension_sessions s USING(session_id)
        WHERE p.session_id=$1 AND p.chaster_user_id=$2`,[job.session_id,job.chaster_user_id]);
      const row=current.rows[0];
      if(!row?.enabled || row.status!=='active' || row.deleted_at || row.lock_id!==job.lock_id
        || row.chaster_user_id!==job.chaster_user_id || row.steam_id!==job.steam_id) return finish('cancelled');
      const remote=await deps.chasterApi(`/sessions/${encodeURIComponent(job.session_id)}`);
      const lock=(remote?.session||remote)?.lock;
      if(lock?._id!==job.lock_id || lock.user?._id!==job.chaster_user_id || lock.status!=='locked'
        || await deps.steamIdentity(job.chaster_user_id,job.lock_id)!==job.steam_id) return finish('cancelled');
      attempted=true;
      result=await deps.transport('/messages/friend',{steamId:job.steam_id});
    } catch {
      // A lost response may still mean Steam sent the request. Never blindly resend.
      return finish(attempted?'unknown':job.attempts>=12?'unknown':'queued');
    }
    const status=['ready','sent','blocked','unknown'].includes(result?.status)?result.status
      :result?.retryable===true&&['offline','rate_limited','busy'].includes(result.status)&&job.attempts<12?'queued':'unknown';
    return finish(status);
    function finish(status) {
      return pool.query(`UPDATE chasterstrike_friend_requests SET status=$2,updated_at=NOW(),
        next_attempt_at=NOW()+INTERVAL '2 minutes' WHERE steam_id=$1`,[job.steam_id,status]);
    }
  }
  async function tick() {
    if(running||!deps.enabled())return;
    running=true;
    try {
      await deps.ensureSchema();
      await pool.query(`INSERT INTO chasterstrike_bot_onboarding(session_id)
        SELECT session_id FROM chasterstrike_extension_sessions WHERE status='active' AND deleted_at IS NULL
        AND lock_id IS NOT NULL AND chaster_user_id IS NOT NULL ON CONFLICT(session_id) DO NOTHING`);
      for(let i=0;i<5;i++){
        const claimed=await pool.query(`UPDATE chasterstrike_bot_onboarding SET next_attempt_at=NOW()+INTERVAL '5 minutes'
          WHERE session_id=(SELECT o.session_id FROM chasterstrike_bot_onboarding o
            JOIN chasterstrike_extension_sessions s USING(session_id)
            WHERE o.status='queued' AND o.next_attempt_at<=NOW() AND s.status='active' AND s.deleted_at IS NULL
            ORDER BY o.next_attempt_at LIMIT 1 FOR UPDATE OF o SKIP LOCKED)
          RETURNING session_id`);
        if(!claimed.rows[0])break;
        const {rows}=await pool.query('SELECT session_id,lock_id,chaster_user_id FROM chasterstrike_extension_sessions WHERE session_id=$1',[claimed.rows[0].session_id]);
        if(rows[0]&&await enroll(rows[0]))await pool.query("UPDATE chasterstrike_bot_onboarding SET status='done' WHERE session_id=$1",[rows[0].session_id]);
      }
      await pool.query("UPDATE chasterstrike_friend_requests SET status='unknown' WHERE status='sending' AND updated_at<NOW()-INTERVAL '5 minutes'");
      for(let i=0;i<3;i++){
        const {rows}=await pool.query(`UPDATE chasterstrike_friend_requests SET status='sending',updated_at=NOW(),attempts=attempts+1
          WHERE steam_id=(SELECT steam_id FROM chasterstrike_friend_requests WHERE status='queued' AND next_attempt_at<=NOW()
            ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
        if(!rows[0])break;
        await invite(rows[0]);
      }
    } finally {running=false;}
  }
  return {tick,enroll,invite};
}
module.exports={createBotOnboarding};
