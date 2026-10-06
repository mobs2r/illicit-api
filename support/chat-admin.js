'use strict';

// Staff-only chat moderation panel API (/admin/chat). Site moderators and admins
// get a cross-channel view; every write still goes through the shared
// chat-moderation authorization so staff cannot moderate peers or admins.
const fail = (status, message) => Object.assign(new Error(message), { statusCode: status });
const STATUSES = new Set(['visible', 'hidden', 'all']);
const TERM_CATEGORIES = new Set(['abuse', 'hate', 'spam', 'sexual', 'violence', 'other']);
const CHANNEL = /^(general|trade|nsfw|room_[a-f0-9]{32})$/;
const cursor = value => /^\d{1,15}$/.test(String(value || '')) ? String(value) : null;
const text = (value, max) => String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const likePattern = value => `%${value.replace(/[\\%_]/g, match => '\\' + match)}%`;

function createChatAdmin(pool, moderation, { isValidPlayerId = id => /^[A-Za-z0-9:_.@#-]{1,200}$/.test(id), excludedChannels = [] } = {}) {
  // Product-level channel exclusions (Atlantis never shows #trade or #nsfw, even to admins).
  const excluded = [...excludedChannels];
  const playerId = value => isValidPlayerId(String(value || '')) ? String(value) : null;
  async function staff(accountId) {
    const role = await moderation.role(accountId);
    if (!role.canModerate && !role.canBan) throw fail(403, 'Site chat moderator permission required.');
    return role;
  }

  async function transaction(work) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally { db.release(); }
  }

  async function overview(adult) {
    const result = await pool.query(`SELECT
      (SELECT count(*) FROM chat_messages WHERE recipient_steam_id IS NULL AND deleted_at IS NULL
        AND created_at > NOW() - INTERVAL '24 hours' AND ($1::boolean OR channel <> 'nsfw'))::int AS messages_24h,
      (SELECT count(*) FROM chat_messages WHERE recipient_steam_id IS NULL AND moderation_status = 'hidden'
        AND moderated_at > NOW() - INTERVAL '24 hours' AND ($1::boolean OR channel <> 'nsfw'))::int AS hidden_24h,
      (SELECT count(*) FROM chat_user_reports WHERE status IN ('open', 'reviewing') AND ($1::boolean OR channel <> 'nsfw'))::int AS open_reports,
      (SELECT count(*) FROM chat_room_bans WHERE expires_at IS NULL OR expires_at > NOW())::int
        + (SELECT count(*) FROM chat_bans WHERE expires_at IS NULL OR expires_at > NOW())::int AS active_restrictions`, [adult]);
    return result.rows[0];
  }

  async function messages(query, adult) {
    const status = STATUSES.has(query.status) ? query.status : 'all';
    const channel = CHANNEL.test(String(query.channel || '')) && !excluded.includes(query.channel) ? query.channel : null;
    const user = playerId(query.user);
    const search = text(query.q, 120) || null;
    const limit = Math.max(1, Math.min(100, Number.parseInt(query.limit, 10) || 50));
    const result = await pool.query(`SELECT cm.id, cm.steam_id, cm.channel, cm.message_kind, cm.body, cm.gif_url,
        cm.moderation_status, cm.moderation_reason, cm.moderated_at, cm.created_at, cm.edited_at,
        p.username, p.avatar, p.is_admin, mp.username AS moderated_by_name,
        r.provider AS room_provider, rp.username AS room_owner_name
      FROM chat_messages cm
      LEFT JOIN players p ON p.steam_id = cm.steam_id
      LEFT JOIN players mp ON mp.steam_id = cm.moderated_by
      LEFT JOIN chat_stream_rooms r ON r.channel = cm.channel
      LEFT JOIN players rp ON rp.steam_id = r.owner_account_id
      WHERE cm.recipient_steam_id IS NULL AND cm.channel <> 'dm' AND cm.deleted_at IS NULL
        AND ($1::boolean OR cm.channel <> 'nsfw')
        AND ($2::text IS NULL OR cm.channel = $2::text)
        AND ($3::text IS NULL OR cm.steam_id = $3::text)
        AND ($4::text IS NULL OR cm.body ILIKE $4::text)
        AND ($5::text = 'all' OR cm.moderation_status = $5::text)
        AND ($6::bigint IS NULL OR cm.id < $6::bigint)
        AND cm.channel <> ALL($8::text[])
      ORDER BY cm.id DESC LIMIT $7`,
    [adult, channel, user, search && likePattern(search), status, cursor(query.before), limit, excluded]);
    return { messages: result.rows, nextCursor: result.rows.length === limit ? String(result.rows.at(-1).id) : null };
  }

  async function restoreMessage(actorId, messageId, adult) {
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw fail(400, 'Invalid message.');
    return transaction(async db => {
      const found = await db.query(`SELECT id, steam_id, channel, recipient_steam_id FROM chat_messages
        WHERE id = $1 AND deleted_at IS NULL AND moderation_status = 'hidden' FOR UPDATE`, [messageId]);
      const message = found.rows[0];
      if (!message || message.recipient_steam_id) throw fail(404, 'Hidden public message not found.');
      if (message.channel === 'nsfw' && !adult) throw fail(403, 'Fresh 18+ access is required.');
      await moderation.authorize(actorId, message.steam_id, message.channel, 'canModerate', db);
      await db.query(`UPDATE chat_messages SET moderation_status = 'visible', moderation_reason = NULL,
        moderated_by = $2, moderated_at = NOW() WHERE id = $1`, [messageId, actorId]);
      await db.query(`INSERT INTO chat_moderation_audit (actor_account_id, target_account_id, channel, action, reason, message_id)
        VALUES ($1, $2, $3, 'restore', 'Message restored', $4)`, [actorId, message.steam_id, message.channel, messageId]);
      return { id: Number(message.id), channel: message.channel };
    });
  }

  // Hide a user's recent public messages in one pass (spam/raid cleanup).
  async function purgeUser(actorId, targetId, hours, reason, adult) {
    if (!Number.isFinite(hours) || hours < 1 || hours > 168) throw fail(400, 'Choose between 1 hour and 7 days.');
    return transaction(async db => {
      await moderation.authorize(actorId, targetId, 'general', 'canModerate', db);
      const hidden = await db.query(`UPDATE chat_messages SET moderation_status = 'hidden', moderation_reason = $2,
          moderated_by = $3, moderated_at = NOW()
        WHERE steam_id = $1 AND recipient_steam_id IS NULL AND channel <> 'dm' AND deleted_at IS NULL
          AND moderation_status = 'visible' AND created_at > NOW() - $4::numeric * INTERVAL '1 hour'
          AND ($5::boolean OR channel <> 'nsfw')
        RETURNING id, steam_id, channel`, [targetId, reason, actorId, hours, adult]);
      if (hidden.rows.length) {
        await db.query(`INSERT INTO chat_moderation_audit (actor_account_id, target_account_id, channel, action, reason, message_id)
          SELECT $1, $2, m.channel, 'hide', $3, m.id FROM unnest($4::bigint[], $5::text[]) AS m(id, channel)`,
        [actorId, targetId, reason, hidden.rows.map(row => row.id), hidden.rows.map(row => row.channel)]);
      }
      return hidden.rows.map(row => ({ id: Number(row.id), steamId: row.steam_id, channel: row.channel, recipientSteamId: '' }));
    });
  }

  async function restrictions(adult) {
    const result = await pool.query(`SELECT b.account_id, p.username, b.channel, b.reason, b.expires_at, b.created_at,
        bp.username AS banned_by_name, false AS global
      FROM chat_room_bans b JOIN players p ON p.steam_id = b.account_id LEFT JOIN players bp ON bp.steam_id = b.banned_by
      WHERE (b.expires_at IS NULL OR b.expires_at > NOW()) AND ($1::boolean OR b.channel <> 'nsfw')
      UNION ALL
      SELECT b.steam_id, p.username, '*', COALESCE(b.reason, ''), b.expires_at, b.created_at, bp.username, true
      FROM chat_bans b JOIN players p ON p.steam_id = b.steam_id LEFT JOIN players bp ON bp.steam_id = b.banned_by
      WHERE b.expires_at IS NULL OR b.expires_at > NOW()
      ORDER BY created_at DESC LIMIT 200`, [adult]);
    return result.rows;
  }

  async function searchUsers(query) {
    const q = text(query, 64);
    if (q.length < 2) return [];
    const result = await pool.query(`SELECT p.steam_id, p.username, p.avatar, p.is_admin, p.banned_at,
        COALESCE(m.can_moderate, false) AS can_moderate, COALESCE(m.can_ban, false) AS can_ban
      FROM players p LEFT JOIN chat_moderators m ON m.steam_id = p.steam_id
      WHERE p.deleted_at IS NULL AND (p.steam_id = $1 OR p.username ILIKE $2)
      ORDER BY (p.steam_id = $1) DESC, (lower(p.username) = lower($1)) DESC, p.username LIMIT 20`, [q, likePattern(q)]);
    return result.rows;
  }

  async function user(targetId, adult) {
    if (!playerId(targetId)) throw fail(400, 'Invalid user.');
    const found = await pool.query(`SELECT p.steam_id, p.username, p.avatar, p.is_admin, p.banned_at, p.ban_reason, p.created_at,
        COALESCE(m.can_moderate, false) AS can_moderate, COALESCE(m.can_ban, false) AS can_ban
      FROM players p LEFT JOIN chat_moderators m ON m.steam_id = p.steam_id
      WHERE p.steam_id = $1 AND p.deleted_at IS NULL`, [targetId]);
    if (!found.rows[0]) throw fail(404, 'Player not found.');
    const [stats, restricted, reports] = await Promise.all([
      pool.query(`SELECT
          count(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS messages_24h,
          count(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days')::int AS messages_7d,
          count(*) FILTER (WHERE moderation_status = 'hidden')::int AS hidden_total
        FROM chat_messages WHERE steam_id = $1 AND recipient_steam_id IS NULL AND deleted_at IS NULL
          AND ($2::boolean OR channel <> 'nsfw')`, [targetId, adult]),
      pool.query(`SELECT channel, reason, expires_at, false AS global FROM chat_room_bans
          WHERE account_id = $1 AND (expires_at IS NULL OR expires_at > NOW()) AND ($2::boolean OR channel <> 'nsfw')
        UNION ALL SELECT '*', COALESCE(reason, ''), expires_at, true FROM chat_bans
          WHERE steam_id = $1 AND (expires_at IS NULL OR expires_at > NOW())`, [targetId, adult]),
      pool.query(`SELECT id, category, details, status, channel, created_at FROM chat_user_reports
        WHERE target_id = $1 AND ($2::boolean OR channel <> 'nsfw') ORDER BY id DESC LIMIT 20`, [targetId, adult])
    ]);
    return { user: found.rows[0], stats: stats.rows[0], restrictions: restricted.rows, reports: reports.rows };
  }

  async function audit(query) {
    const target = playerId(query.target);
    const result = await pool.query(`SELECT a.id, a.action, a.channel, a.reason, a.message_id, a.created_at,
        a.actor_account_id, ap.username AS actor_name, a.target_account_id, tp.username AS target_name
      FROM chat_moderation_audit a
      LEFT JOIN players ap ON ap.steam_id = a.actor_account_id
      LEFT JOIN players tp ON tp.steam_id = a.target_account_id
      WHERE ($1::text IS NULL OR a.target_account_id = $1::text) AND ($2::bigint IS NULL OR a.id < $2::bigint)
      ORDER BY a.id DESC LIMIT 50`, [target, cursor(query.before)]);
    return { entries: result.rows, nextCursor: result.rows.length === 50 ? String(result.rows.at(-1).id) : null };
  }

  async function terms() {
    return (await pool.query('SELECT term, category, enabled, created_at FROM chat_blocked_terms ORDER BY created_at DESC, term LIMIT 500')).rows;
  }

  async function saveTerm(input) {
    const term = text(input.term, 80).toLowerCase();
    const category = TERM_CATEGORIES.has(input.category) ? input.category : 'abuse';
    if (term.length < 2) throw fail(400, 'Blocked terms need at least 2 characters.');
    const enabled = input.enabled !== false;
    await pool.query(`INSERT INTO chat_blocked_terms (term, category, enabled) VALUES ($1, $2, $3)
      ON CONFLICT (term) DO UPDATE SET category = EXCLUDED.category, enabled = EXCLUDED.enabled`, [term, category, enabled]);
    return terms();
  }

  async function deleteTerm(term) {
    await pool.query('DELETE FROM chat_blocked_terms WHERE term = $1', [text(term, 80).toLowerCase()]);
    return terms();
  }

  return { staff, overview, messages, restoreMessage, purgeUser, restrictions, searchUsers, user, audit, terms, saveTerm, deleteTerm };
}

function registerChatAdminRoutes(app, { pool, requireUser, moderation, rateLimit, adultAccess, hidden, staticDir, isValidPlayerId, product = null }) {
  const excludedChannels = product?.excludedChannels || [];
  const admin = createChatAdmin(pool, moderation, { isValidPlayerId, excludedChannels });
  const handle = work => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const role = await admin.staff(req.steamId);
      res.json(await work(req, role));
    } catch (error) {
      res.status(error.statusCode || 503).json({ error: error.statusCode ? error.message : 'Chat moderation is temporarily unavailable.' });
    }
  };
  const write = work => handle(async (req, role) => {
    if (!rateLimit(`chat:moderation:${req.steamId}`, 60000, 30)) throw fail(429, 'Moderation is cooling down.');
    return work(req, role);
  });
  const requireAdmin = role => { if (!role.admin) throw fail(403, 'Administrator permission required.'); };
  const reasonOf = req => text(req.body?.reason, 160) || 'chat moderation';

  app.get('/api/admin/chat/me', requireUser, handle(async (req, role) => ({
    steamId: req.steamId, role, adult: await adultAccess(req),
    product: { name: product?.name || 'Omerta', place: product?.place === true }
  })));
  app.get('/api/admin/chat/overview', requireUser, handle(async req => admin.overview(await adultAccess(req))));
  app.get('/api/admin/chat/messages', requireUser, handle(async req => admin.messages(req.query, await adultAccess(req))));
  app.post('/api/admin/chat/messages/:id/hide', requireUser, write(async req => {
    const removed = await moderation.hideMessage(req.steamId, Number(req.params.id), reasonOf(req), await adultAccess(req));
    hidden([removed]);
    return { hidden: [removed.id] };
  }));
  app.post('/api/admin/chat/messages/:id/restore', requireUser, write(async req =>
    ({ restored: await admin.restoreMessage(req.steamId, Number(req.params.id), await adultAccess(req)) })));
  app.post('/api/admin/chat/users/:id/purge', requireUser, write(async req => {
    if (!isValidPlayerId(String(req.params.id))) throw fail(400, 'Invalid user.');
    const removed = await admin.purgeUser(req.steamId, String(req.params.id), Number(req.body?.hours || 24), reasonOf(req), await adultAccess(req));
    hidden(removed);
    return { hidden: removed.map(row => row.id) };
  }));
  app.get('/api/admin/chat/users', requireUser, handle(async req => ({ users: await admin.searchUsers(req.query.q) })));
  app.get('/api/admin/chat/users/:id', requireUser, handle(async req => admin.user(req.params.id, await adultAccess(req))));
  app.get('/api/admin/chat/restrictions', requireUser, handle(async req => ({ restrictions: await admin.restrictions(await adultAccess(req)) })));
  app.post('/api/admin/chat/restrictions', requireUser, write(async req => {
    const steamId = String(req.body?.steamId || '').trim();
    const global = req.body?.global === true;
    const channel = global ? 'general' : String(req.body?.channel || 'general');
    if (!CHANNEL.test(channel) || excludedChannels.includes(channel)) throw fail(400, 'Choose a chat channel.');
    if (channel === 'nsfw' && !(await adultAccess(req))) throw fail(403, 'Fresh 18+ access is required.');
    const minutes = req.body?.permanent === true ? null : Number(req.body?.minutes);
    await moderation.restrict(req.steamId, steamId, channel, minutes, reasonOf(req), global);
    return { restricted: true };
  }));
  app.post('/api/admin/chat/restrictions/remove', requireUser, write(async req => {
    const global = req.body?.global === true;
    const channel = global ? 'general' : String(req.body?.channel || '');
    if (!CHANNEL.test(channel) || excludedChannels.includes(channel)) throw fail(400, 'Choose a chat channel.');
    if (channel === 'nsfw' && !(await adultAccess(req))) throw fail(403, 'Fresh 18+ access is required.');
    await moderation.unrestrict(req.steamId, String(req.body?.steamId || ''), channel, global);
    return { removed: true };
  }));
  app.get('/api/admin/chat/audit', requireUser, handle(async req => admin.audit(req.query)));
  app.get('/api/admin/chat/terms', requireUser, handle(async (req, role) => { requireAdmin(role); return { terms: await admin.terms() }; }));
  app.post('/api/admin/chat/terms', requireUser, write(async (req, role) => { requireAdmin(role); return { terms: await admin.saveTerm(req.body || {}) }; }));
  app.post('/api/admin/chat/terms/delete', requireUser, write(async (req, role) => { requireAdmin(role); return { terms: await admin.deleteTerm(req.body?.term) }; }));

  // The page itself is public static markup; every byte of data behind it is staff-gated above.
  const page = file => (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const location = require('node:path').join(staticDir, file);
    const rendered = product?.render?.(file, () => require('node:fs').readFileSync(location, 'utf8'));
    if (rendered == null) return res.sendFile(location);
    res.type(require('node:path').extname(file)).send(rendered);
  };
  app.get(['/admin/chat', '/admin/chat/'], page('index.html'));
  app.get('/admin/chat/app.js', page('app.js'));
  app.get('/admin/chat/style.css', page('style.css'));
}

module.exports = { createChatAdmin, registerChatAdminRoutes };
