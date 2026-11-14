'use strict';
const fail = (status, message) => Object.assign(new Error(message), { statusCode: status });
const CATEGORIES = new Set(['harassment', 'hate', 'spam', 'sexual', 'violence', 'other']);

function createChatSafety(pool) {
  async function blocks(accountId, db = pool) {
    if (!accountId) return [];
    return (await db.query('SELECT target_id FROM chat_user_blocks WHERE account_id = $1', [accountId])).rows.map(row => row.target_id);
  }
  async function assertContact(accountId, targetId, db = pool) {
    const result = await db.query(`SELECT 1 FROM chat_user_blocks WHERE
      (account_id = $1 AND target_id = $2) OR (account_id = $2 AND target_id = $1) LIMIT 1`, [accountId, targetId]);
    if (result.rows.length) throw fail(403, 'Direct contact is unavailable for these accounts.');
  }
  async function target(accountId, targetId) {
    if (!targetId || targetId === accountId || typeof targetId !== 'string' || targetId.length > 100) throw fail(400, 'Choose another player.');
    if (!(await pool.query('SELECT steam_id FROM players WHERE steam_id = $1 AND deleted_at IS NULL', [targetId])).rows.length) throw fail(404, 'Player not found.');
  }
  async function block(accountId, targetId, enabled) {
    await target(accountId, targetId);
    if (enabled) await pool.query('INSERT INTO chat_user_blocks (account_id,target_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [accountId, targetId]);
    else await pool.query('DELETE FROM chat_user_blocks WHERE account_id=$1 AND target_id=$2', [accountId, targetId]);
    return blocks(accountId);
  }
  async function report(accountId, input, adultAccess) {
    await target(accountId, input.targetId);
    const category = String(input.category || '');
    const details = String(input.details || '').replace(/[\u0000-\u001f<>]/g, ' ').trim();
    if (!CATEGORIES.has(category) || details.length < 5 || details.length > 1500) throw fail(400, 'Choose a reason and include 5–1500 characters of detail.');
    let message = null;
    if (input.messageId !== undefined && input.messageId !== null) {
      if (!/^\d{1,15}$/.test(String(input.messageId))) throw fail(400, 'Invalid message.');
      message = (await pool.query('SELECT id, steam_id, recipient_steam_id, channel, body FROM chat_messages WHERE id=$1 AND deleted_at IS NULL', [input.messageId])).rows[0];
      if (!message || message.steam_id !== input.targetId || (message.recipient_steam_id && message.recipient_steam_id !== accountId)
        || (message.channel === 'nsfw' && !adultAccess)) throw fail(404, 'Message unavailable.');
    }
    const result = await pool.query(`INSERT INTO chat_user_reports (reporter_id,target_id,category,details,message_id,evidence,channel)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (reporter_id,target_id) WHERE channel <> 'profile' DO NOTHING RETURNING id`,
    [accountId, input.targetId, category, details, message?.id || null, String(message?.body || '').slice(0,1500), message?.channel || 'general']);
    if (!result.rows.length) throw fail(409, 'You have already reported this account. Your original report is kept for review.');
    return { submitted: true };
  }
  return { blocks, assertContact, block, report };
}

function registerChatSafetyRoutes(app, { pool, requireUser, moderation, safety, rateLimit, adultAccess, changed }) {
  const handle = work => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try { res.json(await work(req)); }
    catch (error) { res.status(error.statusCode || 503).json({ error: error.statusCode ? error.message : 'Chat safety tools are temporarily unavailable.' }); }
  };
  const reviewAccess = async req => {
    const role = await moderation.role(req.steamId);
    if (!role.canModerate) throw fail(403, 'Site moderation permission required.');
    return adultAccess(req);
  };
  app.get('/api/chat/safety', requireUser, handle(async req => {
    const [blocked, reported, role] = await Promise.all([
      pool.query(`SELECT b.target_id, p.username FROM chat_user_blocks b JOIN players p ON p.steam_id=b.target_id WHERE b.account_id=$1`, [req.steamId]),
      pool.query("SELECT target_id FROM chat_user_reports WHERE reporter_id=$1 AND channel <> 'profile'", [req.steamId]), moderation.role(req.steamId)
    ]);
    return { blocked: blocked.rows, reported: reported.rows.map(row => row.target_id), canReview: role.canModerate };
  }));
  app.post('/api/chat/blocks', requireUser, handle(async req => {
    if (!rateLimit(`chat-block:${req.steamId}`,60000,30)) throw fail(429,'Please wait before changing more blocks.');
    if (typeof req.body.blocked !== 'boolean') throw fail(400,'Choose block or unblock.');
    const blocked = await safety.block(req.steamId, req.body.targetId, req.body.blocked);
    changed(req.steamId, blocked);
    return { blocked };
  }));
  app.post('/api/chat/reports', requireUser, handle(async req => {
    if (!rateLimit(`chat-report:${req.steamId}`,3600000,10)) throw fail(429,'Please wait before submitting more reports.');
    return safety.report(req.steamId, req.body, await adultAccess(req));
  }));
  app.get('/api/chat/reports', requireUser, handle(async req => {
    const adult = await reviewAccess(req);
    const status = ['open','reviewing','resolved','dismissed'].includes(req.query.status) ? req.query.status : 'open';
    const before = /^\d{1,15}$/.test(String(req.query.before || '')) ? req.query.before : null;
    const rows = (await pool.query(`SELECT r.*, p.username AS target_name FROM chat_user_reports r JOIN players p ON p.steam_id=r.target_id
      WHERE r.status=$1 AND ($2::boolean OR r.channel <> 'nsfw') AND ($3::bigint IS NULL OR r.id < $3::bigint) ORDER BY r.id DESC LIMIT 50`, [status,adult,before])).rows;
    return { reports: rows, nextCursor: rows.length === 50 ? String(rows.at(-1).id) : null };
  }));
  app.post('/api/chat/reports/:id/review', requireUser, handle(async req => {
    const adult = await reviewAccess(req);
    if (!/^\d{1,15}$/.test(req.params.id) || !['reviewing','resolved','dismissed'].includes(req.body.status)) throw fail(400,'Invalid review.');
    const result = await pool.query(`UPDATE chat_user_reports SET status=$2,reviewed_by=$3,reviewed_at=now()
      WHERE id=$1 AND ($4::boolean OR channel <> 'nsfw') RETURNING id`, [req.params.id,req.body.status,req.steamId,adult]);
    if (!result.rows.length) throw fail(404,'Report unavailable.');
    return { updated: true };
  }));
}
module.exports = { createChatSafety, registerChatSafetyRoutes };
