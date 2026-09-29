'use strict';

const { normalizeRank } = require('./ranks');
const clean = (value, max = 80) => String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
const steamId = value => /^7656119\d{10}$/.test(String(value || ''));

function publicStats(stats, row) {
  const source = stats && typeof stats === 'object' ? stats : {};
  const rank = normalizeRank(source.rank, source.mapName);
  return {
    mapName: clean(row.map_name || source.mapName, 80) || null,
    gameMode: clean(source.gameMode, 40) || 'unknown',
    result: ['win', 'loss', 'tie'].includes(source.result) ? source.result : 'unknown',
    rank: row.discreet || row.identity_only ? null : rank,
    kills: Math.max(0, Math.min(100000, Number(source.kills) || 0)),
    deaths: Math.max(0, Math.min(100000, Number(source.deaths) || 0)),
    assists: Math.max(0, Math.min(100000, Number(source.assists) || 0)),
    displayName: row.discreet || row.identity_only ? null : clean(row.player_name || source.playerName, 80),
    analyzedAt: row.analyzed_at || null
  };
}

async function publicChasterParticipants(stats, lockId, deps) {
  const roster = Array.isArray(stats?.roster) ? stats.roster : [];
  const ids = [...new Set(roster.map(row => String(row.steamId || '')).filter(id => steamId(id) && id !== String(stats?.playerSteamId || '')))].slice(0, 64);
  if (!ids.length || !lockId) return [];
  const prefs = await deps.pool.query(`SELECT DISTINCT ON(p.steam_id)
      p.steam_id,p.chaster_user_id,p.discreet,p.public_feed,s.session_id,s.lock_id
    FROM chasterstrike_card_preferences p JOIN chasterstrike_extension_sessions s USING(session_id)
    WHERE p.steam_id=ANY($1::text[]) AND p.public_feed=true AND p.discreet=false AND p.identity_only=false
      AND s.lock_id=$2 AND s.status='active' AND s.deleted_at IS NULL
    ORDER BY p.steam_id,p.updated_at DESC,p.session_id`, [ids, lockId]);
  if (!prefs.rows.length) return [];
  const session = await deps.chasterApi(`/sessions/${encodeURIComponent(prefs.rows[0].session_id)}`).catch(() => null);
  const lock = (session?.session || session)?.lock;
  if (!lock || String(lock._id || '') !== String(lockId) || lock.status !== 'locked') return [];
  const wearerId = String(lock.user?._id || '');
  const holderId = String(lock.keyholder?._id || '');
  const result = [];
  for (const pref of prefs.rows) {
    const role = pref.chaster_user_id === wearerId ? 'Wearer' : pref.chaster_user_id === holderId ? 'Keyholder' : null;
    if (!role) continue;
    if (await deps.steamIdentity(pref.chaster_user_id, lockId).catch(() => null) !== pref.steam_id) continue;
    const profile = role === 'Wearer' ? lock.user : lock.keyholder;
    result.push({ username: clean(profile?.username || 'Chaster user'), role });
  }
  return result.slice(0, 16);
}

function registerPublicFeed(app, deps) {
  const access = [deps.requireUser, deps.requireAdultAccess].filter(Boolean);
  app.get('/api/chasterstrike/public-feed', ...access, async (req, res) => {
    res.set({ 'Cache-Control': 'public, max-age=15', 'Referrer-Policy': 'no-referrer' });
    try {
      await deps.ensureSchema();
      if (!deps.rateLimit(`strike-public-feed:${req.ip}`, 60000, 30)) return res.status(429).json({ error: 'Try again shortly.' });
      const limit = Math.max(1, Math.min(50, Number.parseInt(req.query.limit, 10) || 20));
      const offset = Math.max(0, Math.min(1000, Number.parseInt(req.query.offset, 10) || 0));
      const rows = await deps.pool.query(`SELECT * FROM (SELECT DISTINCT ON(l.id) l.id,l.map_name,l.player_name,l.stats,l.action_status,l.analyzed_at,
          l.public_identity AS identity_only,l.public_feed
        FROM chasterstrike_demo_logs l
        WHERE l.public_feed=true AND l.action_status IN ('applied','partial','skipped')
        ORDER BY l.id,l.analyzed_at DESC) feed ORDER BY analyzed_at DESC LIMIT $1 OFFSET $2`, [limit, offset]);
      res.json({ items: rows.rows.map(row => ({ id: row.id, ...publicStats(row.stats, row) })), limit, offset });
    } catch (error) { res.status(error.statusCode || 503).json({ error: error.statusCode ? error.message : 'Public feed unavailable.' }); }
  });
  app.get('/chaster-strike/feed', ...access, (_req, res) => res.type('html').send(`<!doctype html><meta name="viewport" content="width=device-width"><title>Chaster-Strike Community</title>
<style>body{margin:0;background:#12101a;color:#eee;font:16px system-ui;padding:32px}main{max-width:960px;margin:auto}h1{font-weight:500}.card{border:1px solid #514662;border-radius:16px;background:#211d2d;padding:18px;margin:12px 0}.meta{color:#bfb3d8}.stats{color:#f39dbd;font-weight:600}</style><main><h1>Chaster-Strike Community</h1><p class="meta">Public match cards shared by Chaster-Strike players.</p><section id="feed">Loading…</section><script>fetch('/api/chasterstrike/public-feed').then(r=>r.json()).then(d=>{const root=document.querySelector('#feed');root.innerHTML=d.items?.length?d.items.map(x=>'<article class="card"><strong>'+String(x.mapName||'CS2')+'</strong><div class="meta">'+String(x.displayName||'Anonymous')+' · '+String(x.result||'Complete')+'</div><div class="stats">'+x.kills+' K / '+x.deaths+' D / '+x.assists+' A</div></article>').join(''):'<p class="meta">No public matches yet.</p>'}).catch(()=>document.querySelector('#feed').textContent='Feed unavailable.');</script></main>`));
}

module.exports = { registerPublicFeed, publicChasterParticipants, publicStats };
