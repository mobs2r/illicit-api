'use strict';

const fail = (status, message) => Object.assign(new Error(message), { statusCode: status });
const MODES = ['off', 'friends', 'everyone'];
// Friends-only by default: nobody outside the owner's accepted friends can post or read.
const DEFAULT_MODE = 'friends';
const MAX_BODY = 500;
const PAGE = 30;
const CATEGORIES = new Set(['harassment', 'hate', 'spam', 'sexual', 'violence', 'other']);
const UNAVAILABLE = 'Profile comments are not switched on yet.';

function commentMode(settings) {
  const value = settings && typeof settings === 'object' ? settings.profileComments : '';
  return MODES.includes(value) ? value : DEFAULT_MODE;
}

// Discord avatar URLs carry the Discord user id, and some Steam URLs carry a SteamID64.
function commentAvatar(url) {
  const value = String(url || '');
  if (!/^https:\/\//i.test(value)) return null;
  if (/cdn\.discordapp\.com\/(avatars|users)\//i.test(value) || /7656119\d{10}/.test(value)) return null;
  return value.slice(0, 500);
}

function missingTable(error) {
  return error?.code === '42P01' || error?.code === '42703';
}

// A raw ceiling stops huge bodies before the filter runs. The real limit is
// checked on the filtered text, which is what gets stored.
const RAW_CEILING = 2000;

function createProfileComments(deps) {
  const { pool, rateLimit, safety, moderateBody, assertCanPost, isModerator } = deps;
  const guard = work => async (...args) => {
    try { return await work(...args); } catch (error) {
      if (missingTable(error)) throw fail(503, UNAVAILABLE);
      if (error?.code === '23514') throw fail(400, `Keep comments under ${MAX_BODY} characters.`);
      throw error;
    }
  };

  async function profileByUid(uid) {
    if (!/^\d{1,15}$/.test(String(uid || ''))) throw fail(400, 'Invalid UID');
    const row = (await pool.query(`SELECT p.steam_id, p.uid, p.banned_at, us.settings
      FROM players p LEFT JOIN user_settings us ON us.steam_id = p.steam_id
      WHERE p.uid = $1 AND p.deleted_at IS NULL LIMIT 1`, [uid])).rows[0];
    if (!row) throw fail(404, 'Profile not found');
    return row;
  }
  async function friends(a, b) {
    if (!a || !b) return false;
    const result = await pool.query(`SELECT 1 FROM friends WHERE status = 'accepted'
      AND ((steam_id = $1 AND friend_steam_id = $2) OR (steam_id = $2 AND friend_steam_id = $1)) LIMIT 1`, [a, b]);
    return result.rows.length > 0;
  }
  async function blockedBetween(a, b) {
    if (!a || !b) return false;
    const result = await pool.query(`SELECT 1 FROM chat_user_blocks WHERE
      (account_id = $1 AND target_id = $2) OR (account_id = $2 AND target_id = $1) LIMIT 1`, [a, b]);
    return result.rows.length > 0;
  }
  // A banned owner keeps their old comments visible to the same people but takes no new ones.
  async function access(viewerId, profile) {
    const mode = commentMode(profile.settings);
    const open = !profile.banned_at;
    const isOwner = Boolean(viewerId) && viewerId === profile.steam_id;
    if (isOwner) return { mode, isOwner, canRead: true, canPost: open && mode !== 'off' };
    const closed = { mode, isOwner, canRead: false, canPost: false };
    if (mode === 'off') return closed;
    // A block in either direction shuts the viewer out in every mode.
    if (await blockedBetween(viewerId, profile.steam_id)) return closed;
    const friend = await friends(viewerId, profile.steam_id);
    if (mode === 'friends') return { mode, isOwner, canRead: friend, canPost: open && friend };
    const canRead = friend || profile.settings?.publicProfile !== false;
    return { mode, isOwner, canRead, canPost: open && Boolean(viewerId) && canRead };
  }
  async function assertAuthorAllowed(viewerId) {
    const row = (await pool.query('SELECT banned_at, deleted_at FROM players WHERE steam_id = $1 LIMIT 1', [viewerId])).rows[0];
    if (!row || row.deleted_at) throw fail(403, 'Sign in again to comment.');
    if (row.banned_at) throw fail(403, 'Banned accounts cannot comment.');
    await assertCanPost(viewerId);
  }

  const list = guard(async ({ viewerId, uid, before }) => {
    const profile = await profileByUid(uid);
    const rights = await access(viewerId, profile);
    const base = { mode: rights.isOwner ? rights.mode : undefined, canPost: rights.canPost, canRead: rights.canRead };
    if (!rights.canRead) return { ...base, comments: [], nextCursor: null };
    const cursor = /^\d{1,15}$/.test(String(before || '')) ? String(before) : null;
    const rows = (await pool.query(`SELECT c.id, c.body, c.created_at, c.author_id, a.uid AS author_uid, a.username AS author_name, a.avatar AS author_avatar
      FROM profile_comments c JOIN players a ON a.steam_id = c.author_id
      WHERE c.profile_id = $1 AND a.deleted_at IS NULL AND a.banned_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM chat_user_blocks b WHERE b.account_id = $1 AND b.target_id = c.author_id)
        AND ($2::text IS NULL OR NOT EXISTS (SELECT 1 FROM chat_user_blocks b WHERE b.account_id = $2 AND b.target_id = c.author_id))
        AND ($3::bigint IS NULL OR c.id < $3::bigint)
      ORDER BY c.id DESC LIMIT ${PAGE}`, [profile.steam_id, viewerId || null, cursor])).rows;
    const moderator = viewerId ? await isModerator(viewerId) : false;
    const comments = rows.map(row => ({
      id: String(row.id),
      body: row.body,
      createdAt: row.created_at,
      author: { uid: Number(row.author_uid) || null, username: row.author_name || 'Player', avatar: commentAvatar(row.author_avatar) },
      canDelete: rights.isOwner || row.author_id === viewerId || moderator,
      canReport: Boolean(viewerId) && row.author_id !== viewerId
    }));
    return { ...base, comments, nextCursor: rows.length === PAGE ? String(rows.at(-1).id) : null };
  });

  const post = guard(async ({ viewerId, uid, body }) => {
    if (!rateLimit(`profile-comment:${viewerId}`, 60_000, 3)) throw fail(429, 'Slow down a little.');
    if (!rateLimit(`profile-comment-day:${viewerId}`, 86_400_000, 50)) throw fail(429, 'Daily comment limit reached.');
    const profile = await profileByUid(uid);
    if (!rateLimit(`profile-comment:${viewerId}:${profile.steam_id}`, 600_000, 3)) throw fail(429, 'Give this profile a break.');
    await assertAuthorAllowed(viewerId);
    const rights = await access(viewerId, profile);
    if (!rights.isOwner) await safety.assertContact(viewerId, profile.steam_id);
    if (!rights.canPost) {
      if (profile.banned_at) throw fail(403, 'This profile is not taking comments.');
      throw fail(403, rights.mode === 'off' ? 'Comments are off on this profile.' : 'Only friends can comment here.');
    }
    const raw = String(body || '');
    if (raw.length > RAW_CEILING) throw fail(400, `Keep comments under ${MAX_BODY} characters.`);
    const text = String((await moderateBody(viewerId, raw))?.body || '').trim();
    if (!text) throw fail(400, 'Comment is empty.');
    if ([...text].length > MAX_BODY) throw fail(400, `Keep comments under ${MAX_BODY} characters.`);
    const repeat = await pool.query(`SELECT 1 FROM profile_comments WHERE author_id = $1 AND body = $2
      AND created_at > NOW() - INTERVAL '10 minutes' LIMIT 1`, [viewerId, text]);
    if (repeat.rows.length) throw fail(429, 'You just posted that.');
    const row = (await pool.query(`INSERT INTO profile_comments (profile_id, author_id, body)
      VALUES ($1, $2, $3) RETURNING id, created_at`, [profile.steam_id, viewerId, text])).rows[0];
    return { id: String(row.id), body: text, createdAt: row.created_at };
  });

  async function commentRow(id) {
    if (!/^\d{1,15}$/.test(String(id || ''))) throw fail(400, 'Unknown comment.');
    const row = (await pool.query(`SELECT c.id, c.profile_id, c.author_id, c.body, p.uid AS profile_uid, p.banned_at, us.settings
      FROM profile_comments c JOIN players p ON p.steam_id = c.profile_id LEFT JOIN user_settings us ON us.steam_id = c.profile_id
      WHERE c.id = $1 LIMIT 1`, [id])).rows[0];
    if (!row) throw fail(404, 'Comment not found.');
    return row;
  }

  // Deleting removes the comment row at once. A report on it keeps its own copy
  // of the text as evidence in chat_user_reports, which this does not remove.
  const remove = guard(async ({ viewerId, id }) => {
    if (!rateLimit(`profile-comment-delete:${viewerId}`, 60_000, 30)) throw fail(429, 'Slow down a little.');
    const row = await commentRow(id);
    const allowed = row.profile_id === viewerId || row.author_id === viewerId || await isModerator(viewerId);
    if (!allowed) throw fail(404, 'Comment not found.');
    await pool.query('DELETE FROM profile_comments WHERE id = $1', [row.id]);
    return { deleted: true };
  });

  const report = guard(async ({ viewerId, id, category, details }) => {
    if (!rateLimit(`chat-report:${viewerId}`, 3_600_000, 10)) throw fail(429, 'Please wait before submitting more reports.');
    const row = await commentRow(id);
    if (row.author_id === viewerId) throw fail(400, 'Choose another player.');
    const rights = await access(viewerId, { steam_id: row.profile_id, settings: row.settings });
    if (!rights.canRead) throw fail(404, 'Comment not found.');
    const reason = String(category || '');
    const text = String(details || '').replace(/[\u0000-\u001f<>]/g, ' ').trim();
    if (!CATEGORIES.has(reason) || text.length < 5 || text.length > 1500) throw fail(400, 'Choose a reason and include 5–1500 characters of detail.');
    // One report per reporter and comment. Chat reports keep their own
    // (reporter, target) key, so the two never block each other.
    let result;
    try {
      result = await pool.query(`INSERT INTO chat_user_reports (reporter_id, target_id, category, details, evidence, channel, profile_comment_id)
        VALUES ($1, $2, $3, $4, $5, 'profile', $6) ON CONFLICT (reporter_id, profile_comment_id) WHERE channel = 'profile' DO NOTHING RETURNING id`,
      [viewerId, row.author_id, reason, text, String(row.body || '').slice(0, 1500), row.id]);
    } catch (error) {
      if (error?.code === '42P10') throw fail(503, UNAVAILABLE);
      if (error?.code === '23505') throw fail(409, 'You have already reported this player. Your original report is kept for review.');
      throw error;
    }
    if (!result.rows.length) throw fail(409, 'You have already reported this comment. Your original report is kept for review.');
    return { submitted: true };
  });

  // True once the held migration has run. Cached so profile pages stay cheap.
  let enabledCache = { value: false, at: 0 };
  async function enabled() {
    if (Date.now() - enabledCache.at < 60_000) return enabledCache.value;
    let value = false;
    try {
      const row = (await pool.query(`SELECT to_regclass('profile_comments') IS NOT NULL AS has_table,
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
          AND table_name = 'chat_user_reports' AND column_name = 'profile_comment_id') AS has_reports`)).rows[0];
      value = Boolean(row?.has_table && row?.has_reports);
    } catch { value = false; }
    enabledCache = { value, at: Date.now() };
    return value;
  }

  function register(app, { requireUser, viewerOf }) {
    const handle = work => async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try { res.json(await work(req)); }
      catch (error) { res.status(error.statusCode || 503).json({ error: error.statusCode ? error.message : 'Profile comments are temporarily unavailable.' }); }
    };
    app.get('/api/profile-comments-status', async (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ enabled: await enabled() });
    });
    app.get('/api/profile-comments/:uid', handle(async req => list({ viewerId: await viewerOf(req), uid: req.params.uid, before: req.query?.before })));
    app.post('/api/profile-comments/:uid', requireUser, handle(req => post({ viewerId: req.steamId, uid: req.params.uid, body: req.body?.body })));
    app.delete('/api/profile-comments/comment/:id', requireUser, handle(req => remove({ viewerId: req.steamId, id: req.params.id })));
    app.post('/api/profile-comments/comment/:id/report', requireUser, handle(req => report({ viewerId: req.steamId, id: req.params.id, category: req.body?.category, details: req.body?.details })));
  }

  return { list, post, remove, report, register, access, enabled };
}

module.exports = { createProfileComments, commentMode, commentAvatar, MODES, DEFAULT_MODE, MAX_BODY };
