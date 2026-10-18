'use strict';

const crypto = require('node:crypto');
const { COUNTER_SQL } = require('./bot-limits');

// Omerta Chat bot accounts. Administrators create them. A bot may answer a DM
// or a mention, and may DM someone only after that person has messaged it.
// Atlantis never gets this surface: product "atlantis" refuses every call.
const SLUG = /^[a-z0-9][a-z0-9-]{1,30}$/;
const TOKEN = /^omb_[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = (status, message) => Object.assign(new Error(message), { statusCode: status });

function limit(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}
function mentions(body, slug) {
  const name = String(slug || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!name) return false;
  return new RegExp(`(?:^|\\s)@${name}(?=$|\\s|[.,!?:])`, 'i').test(String(body || ''));
}
function cleanName(value) {
  const name = String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
  return name || '';
}
function bearer(req) {
  const header = String(req?.headers?.authorization || req?.headers?.Authorization || '');
  const match = /^(?:Bearer|Bot)\s+(omb_[A-Za-z0-9_-]{43})$/i.exec(header.trim());
  return match && TOKEN.test(match[1]) ? match[1] : '';
}
function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}
function cleanReason(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
}
function newToken() {
  const token = `omb_${crypto.randomBytes(32).toString('base64url')}`;
  return { token, tokenHash: hashToken(token), tokenPrefix: token.slice(0, 12) };
}

function createChatBots(deps) {
  const pool = deps.pool;
  const sendsPerMinute = limit(deps.limits?.perMinute, 20, 1, 120);
  const sendsPerDay = limit(deps.limits?.perDay, 400, 1, 5000);
  const blocked = () => deps.product?.() === 'atlantis';

  async function transaction(work) {
    if (typeof pool.connect !== 'function') return work(pool);
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release?.();
    }
  }
  function assertLive() {
    if (blocked()) throw fail(404, 'Not found.');
  }
  async function requireAdmin(actorId) {
    assertLive();
    if (await deps.isAdmin?.(actorId) !== true) throw fail(403, 'Administrator permission required.');
  }
  async function ownerIsAdmin(accountId) {
    try { return await deps.isAdmin?.(accountId) === true; }
    catch { return false; }
  }
  async function writeLocalAudit(botId, actorId, action, reason) {
    await pool.query(`INSERT INTO chat_bot_audit (bot_id, actor_account_id, action, channel, detail)
      VALUES ($1, $2, $3, NULL, $4::jsonb)`,
    [botId, actorId, action, JSON.stringify({ override: true, reason })]).catch(() => {});
  }
  async function writeCoreAudit(actorId, botId, action, reason) {
    try {
      const proc = await pool.query(`SELECT to_regprocedure('core.audit(text,uuid,text,uuid,jsonb)') AS proc`);
      if (!proc.rows[0]?.proc) return false;
      const mapped = await pool.query(
        `SELECT illicit_id::text AS illicit_id FROM core.product_accounts
         WHERE product = 'omerta' AND product_account_id = $1
         ORDER BY linked_at
         LIMIT 1`,
        [String(actorId)]
      );
      const illicit = mapped.rows[0]?.illicit_id;
      if (!illicit) return false;
      await pool.query(
        `SELECT core.audit('omerta', $1::uuid, $2, NULL, jsonb_build_object('bot_id', $3::text, 'reason', $4::text))`,
        [illicit, `bot_override_${action}`, String(botId), String(reason || '')]
      );
      return true;
    } catch {
      return false;
    }
  }
  function publicBot(row, prefix) {
    return {
      id: row.id,
      accountId: row.account_id,
      slug: row.slug,
      displayName: row.display_name,
      enabled: row.enabled === true,
      tokenPrefix: prefix || null
    };
  }
  async function issue(db, botId, actorId) {
    const issued = newToken();
    await db.query(`INSERT INTO chat_bot_tokens (bot_id, token_hash, token_prefix, scopes, created_by)
      VALUES ($1, $2, $3, ARRAY['inbox','send']::text[], $4)`, [botId, issued.tokenHash, issued.tokenPrefix, actorId]);
    return issued;
  }
  async function create({ actorId, slug, displayName }) {
    await requireAdmin(actorId);
    const name = String(slug || '').trim().toLowerCase();
    const label = cleanName(displayName);
    if (!SLUG.test(name)) throw fail(400, 'Use a lowercase slug, 2 to 31 characters.');
    if (!label) throw fail(400, 'Name the bot.');
    const accountId = `chatbot:${name}`;
    if (deps.isValidPlayerId?.(accountId) === false) throw fail(400, 'That slug is not a valid account id.');
    try {
      return await transaction(async db => {
        await db.query(`INSERT INTO players (steam_id, username, is_bot, is_admin, hide_from_leaderboard, balance)
          VALUES ($1, $2, true, false, true, 0)`, [accountId, label]);
        const created = (await db.query(`INSERT INTO chat_bots (account_id, slug, display_name, owner_account_id)
          VALUES ($1, $2, $3, $4)
          RETURNING id, account_id, slug, display_name, enabled`, [accountId, name, label, actorId])).rows[0];
        const issued = await issue(db, created.id, actorId);
        return { bot: publicBot(created, issued.tokenPrefix), token: issued.token, tokenPrefix: issued.tokenPrefix };
      });
    } catch (error) {
      if (error.code === '23505') throw fail(409, 'A bot with that slug already exists.');
      throw error;
    }
  }
  async function list() {
    assertLive();
    const result = await pool.query(`SELECT b.id, b.account_id, b.slug, b.display_name, b.enabled,
      (SELECT t.token_prefix FROM chat_bot_tokens t WHERE t.bot_id = b.id AND t.revoked_at IS NULL ORDER BY t.created_at DESC LIMIT 1) AS token_prefix
      FROM chat_bots b ORDER BY b.created_at ASC`);
    return result.rows.map(row => publicBot(row, row.token_prefix));
  }
  async function rotate({ actorId, botId, reason }) {
    await requireAdmin(actorId);
    const why = cleanReason(reason);
    if (!why) throw fail(400, 'Say why this override is needed.');
    if (!UUID.test(String(botId || ''))) throw fail(400, 'Unknown bot.');
    const rotated = await transaction(async db => {
      const found = (await db.query('SELECT id, account_id, slug, display_name, enabled, admin_disabled_at, owner_account_id FROM chat_bots WHERE id = $1', [botId])).rows[0];
      if (!found) throw fail(404, 'Unknown bot.');
      if (found.admin_disabled_at) throw fail(403, 'An administrator disabled this bot.');
      if (await ownerIsAdmin(found.owner_account_id) !== true) throw fail(403, 'Revoke a user-owned bot. Admins cannot rotate it.');
      await db.query('UPDATE chat_bot_tokens SET revoked_at = NOW() WHERE bot_id = $1 AND revoked_at IS NULL', [botId]);
      await db.query('UPDATE chat_bot_webhooks SET enabled = false, updated_at = NOW() WHERE bot_id = $1', [botId]);
      const issued = await issue(db, botId, actorId);
      await db.query(`SELECT pg_notify('omerta_bot_cut', $1)`, [`rotate:${botId}`]);
      return { bot: publicBot(found, issued.tokenPrefix), token: issued.token, tokenPrefix: issued.tokenPrefix };
    });
    await deps.onTokensChanged?.(botId);
    await writeLocalAudit(botId, actorId, 'token_rotate', why);
    await writeCoreAudit(actorId, botId, 'token_rotate', why);
    return rotated;
  }
  async function revoke({ actorId, botId, reason }) {
    await requireAdmin(actorId);
    const why = cleanReason(reason);
    if (!why) throw fail(400, 'Say why this override is needed.');
    if (!UUID.test(String(botId || ''))) throw fail(400, 'Unknown bot.');
    const found = (await pool.query('SELECT id, account_id, slug, display_name, enabled, admin_disabled_at, owner_account_id FROM chat_bots WHERE id = $1', [botId])).rows[0];
    if (!found) throw fail(404, 'Unknown bot.');
    await pool.query(`UPDATE chat_bots SET enabled = false, admin_disabled_at = NOW(), admin_disabled_by = $2, admin_disabled_reason = $3 WHERE id = $1`,
      [botId, String(actorId), why]);
    await pool.query('UPDATE chat_bot_tokens SET revoked_at = NOW() WHERE bot_id = $1 AND revoked_at IS NULL', [botId]);
    await pool.query('UPDATE chat_bot_webhooks SET enabled = false, updated_at = NOW() WHERE bot_id = $1', [botId]);
    await pool.query(`SELECT pg_notify('omerta_bot_cut', $1)`, [`revoke:${botId}`]);
    await deps.onDisabled?.(botId);
    await writeLocalAudit(botId, actorId, 'token_revoke', why);
    await writeCoreAudit(actorId, botId, 'token_revoke', why);
    return { revoked: true };
  }
  async function setEnabled({ actorId, botId, enabled, reason }) {
    await requireAdmin(actorId);
    const why = cleanReason(reason);
    if (!why) throw fail(400, 'Say why this override is needed.');
    if (!UUID.test(String(botId || ''))) throw fail(400, 'Unknown bot.');
    const turningOn = enabled === true;
    const updated = (await pool.query(turningOn
      ? `UPDATE chat_bots SET enabled = true, admin_disabled_at = NULL, admin_disabled_by = NULL, admin_disabled_reason = NULL WHERE id = $1
        RETURNING id, account_id, slug, display_name, enabled, admin_disabled_at`
      : `UPDATE chat_bots SET enabled = false, admin_disabled_at = NOW(), admin_disabled_by = $2, admin_disabled_reason = $3 WHERE id = $1
        RETURNING id, account_id, slug, display_name, enabled, admin_disabled_at`,
    turningOn ? [botId] : [botId, String(actorId), why])).rows[0];
    if (!updated) throw fail(404, 'Unknown bot.');
    await pool.query(`SELECT pg_notify('omerta_bot_cut', $1)`, [`${enabled === true ? 'enable' : 'disable'}:${updated.id}`]);
    const action = enabled === true ? 'bot_enable' : 'bot_disable';
    await writeLocalAudit(updated.id, actorId, action, why);
    await writeCoreAudit(actorId, updated.id, action, why);
    if (enabled === true) await deps.onEnabled?.(updated.id);
    else await deps.onDisabled?.(updated.id);
    return { bot: publicBot(updated) };
  }
  async function bySlug(slug) {
    if (blocked()) return null;
    const name = String(slug || '').trim().toLowerCase();
    if (!SLUG.test(name)) return null;
    const row = (await pool.query(`SELECT id, account_id, slug, display_name, enabled, owner_account_id
      FROM chat_bots WHERE slug = $1`, [name])).rows[0];
    return row ? {
      id: row.id, accountId: row.account_id, slug: row.slug, displayName: row.display_name,
      enabled: row.enabled === true, ownerAccountId: row.owner_account_id
    } : null;
  }
  async function authenticate(token, scope) {
    if (blocked() || !TOKEN.test(String(token || ''))) return null;
    const row = (await pool.query(`SELECT t.id AS token_id, t.scopes, b.id, b.account_id, b.slug, b.display_name, b.enabled, b.admin_disabled_at
      FROM chat_bot_tokens t JOIN chat_bots b ON b.id = t.bot_id
      WHERE t.token_hash = $1 AND t.revoked_at IS NULL`, [hashToken(token)])).rows[0];
    if (!row || row.enabled !== true || row.admin_disabled_at) return null;
    const scopes = Array.isArray(row.scopes) ? row.scopes : [];
    if (scope && !scopes.includes(scope)) return null;
    await pool.query('UPDATE chat_bot_tokens SET last_used_at = NOW() WHERE id = $1', [row.token_id]).catch(() => {});
    return { id: row.id, accountId: row.account_id, slug: row.slug, displayName: row.display_name, enabled: true, scopes, tokenId: row.token_id };
  }
  async function prompted(botAccountId, userAccountId) {
    if (blocked()) return false;
    const row = (await pool.query('SELECT 1 FROM chat_bot_prompts WHERE bot_account_id = $1 AND user_account_id = $2', [botAccountId, userAccountId])).rows[0];
    return Boolean(row);
  }
  async function mayMessage(botAccountId, userAccountId) {
    if (await prompted(botAccountId, userAccountId)) return true;
    if (typeof deps.dmAllowed !== 'function') return false;
    try { return await deps.dmAllowed(botAccountId, userAccountId) === true; }
    catch { return false; }
  }
  async function enabledBots() {
    const result = await pool.query(`SELECT id, account_id, slug, display_name FROM chat_bots WHERE enabled = true AND admin_disabled_at IS NULL`);
    return result.rows;
  }
  async function observe(message) {
    if (blocked() || !message) return;
    const sender = String(message.steamId || message.user?.steamId || '');
    if (!sender || message.user?.isBot === true || sender.startsWith('chatbot:')) return;
    const recipient = String(message.recipientSteamId || '');
    const body = String(message.body || '').slice(0, 500);
    const messageId = Number(message.id);
    if (!Number.isInteger(messageId) || messageId <= 0 || !body) return;
    const bots = await enabledBots();
    for (const bot of bots) {
      const dm = Boolean(recipient) && recipient === bot.account_id;
      const mention = !recipient && mentions(body, bot.slug);
      if (!dm && !mention) continue;
      await pool.query(`INSERT INTO chat_bot_prompts (bot_account_id, user_account_id)
        VALUES ($1, $2) ON CONFLICT DO NOTHING`, [bot.account_id, sender]);
      await pool.query(`INSERT INTO chat_bot_events (bot_id, kind, message_id, actor_account_id, channel, body)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, [
        bot.id, dm ? 'dm' : 'mention', messageId, sender, dm ? 'dm' : String(message.channel || 'general').slice(0, 40), body
      ]);
    }
  }
  async function assertRate(botId) {
    for (const [window, max] of [['minute', sendsPerMinute], ['day', sendsPerDay]]) {
      const claimed = await pool.query(COUNTER_SQL, [botId, '*', 'send', window, max]);
      if (!claimed.rows.length) throw fail(429, 'Bot send rate limit reached.');
    }
  }
  async function send({ bot, recipientAccountId, body, channel = 'dm', mentionMessageId = null }) {
    assertLive();
    if (!bot?.id || bot.enabled === false) throw fail(403, 'Bot is disabled.');
    const text = String(body || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
    if (!text) throw fail(400, 'Message is empty.');
    if (text.length > 2000) throw fail(400, 'Message is too long.');
    const recipient = String(recipientAccountId || '');
    if (!recipient || recipient === bot.accountId) throw fail(400, 'Choose a recipient.');
    await assertRate(bot.id);
    let posted;
    if (!channel || channel === 'dm') {
      if (!(await mayMessage(bot.accountId, recipient))) throw fail(403, 'This person has not messaged the bot.');
      posted = await deps.insertMessage(bot.accountId, text, { recipientSteamId: recipient, botPost: true, messageKind: 'message' });
    } else {
      const anchorId = Number(mentionMessageId);
      if (!Number.isInteger(anchorId) || anchorId <= 0) throw fail(403, 'Bots can post in a channel only to answer a mention.');
      const anchor = (await pool.query(`SELECT id, channel, body, steam_id, recipient_steam_id
        FROM chat_messages WHERE id = $1 AND deleted_at IS NULL`, [anchorId])).rows[0];
      if (!anchor || anchor.recipient_steam_id || String(anchor.steam_id) !== recipient || !mentions(anchor.body, bot.slug)) {
        throw fail(403, 'Bots can post in a channel only to answer a mention.');
      }
      posted = await deps.insertMessage(bot.accountId, text, { channel: anchor.channel, botPost: true, messageKind: 'message' });
    }
    await pool.query('INSERT INTO chat_bot_sends (bot_id) VALUES ($1)', [bot.id]);
    if (posted) deps.broadcast?.(posted);
    return posted;
  }
  async function inbox(bot, afterId = 0) {
    if (blocked() || !bot?.id) return [];
    const cursor = Number.isInteger(Number(afterId)) && Number(afterId) > 0 ? Number(afterId) : 0;
    const result = await pool.query(`SELECT id, kind, message_id, actor_account_id, channel, body, created_at
      FROM chat_bot_events WHERE bot_id = $1 AND id > $2 ORDER BY id ASC LIMIT 20`, [bot.id, cursor]);
    return result.rows.map(row => ({
      id: Number(row.id),
      kind: row.kind,
      messageId: Number(row.message_id),
      actorAccountId: row.actor_account_id,
      channel: row.channel,
      body: row.body,
      createdAt: row.created_at instanceof Date ? row.created_at.getTime() : Date.parse(row.created_at || '') || Date.now()
    }));
  }
  function register(app, { requireUser, rateLimit = () => true } = {}) {
    if (blocked() || !app) return;
    const sendJson = (res, status, body) => {
      res.setHeader?.('Cache-Control', 'no-store');
      res.status(status).json(body);
    };
    const failJson = (res, error) => sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'Bot request failed.' });
    app.get('/api/admin/chat/bots', requireUser, async (req, res) => {
      try {
        await requireAdmin(req.steamId);
        sendJson(res, 200, { bots: await list() });
      } catch (error) { failJson(res, error); }
    });
    app.post('/api/admin/chat/bots', requireUser, async (req, res) => {
      try {
        if (!rateLimit(`chat:bots:${req.steamId}`, 60 * 1000, 10)) return sendJson(res, 429, { error: 'Slow down a little.' });
        const created = await create({ actorId: req.steamId, slug: req.body?.slug, displayName: req.body?.displayName || req.body?.display_name });
        sendJson(res, 201, created);
      } catch (error) { failJson(res, error); }
    });
    app.post('/api/admin/chat/bots/:id/token', requireUser, async (req, res) => {
      try {
        if (!rateLimit(`chat:bots:${req.steamId}`, 60 * 1000, 10)) return sendJson(res, 429, { error: 'Slow down a little.' });
        sendJson(res, 200, await rotate({ actorId: req.steamId, botId: req.params?.id, reason: req.body?.reason }));
      } catch (error) { failJson(res, error); }
    });
    app.post('/api/admin/chat/bots/:id/revoke', requireUser, async (req, res) => {
      try {
        if (!rateLimit(`chat:bots:${req.steamId}`, 60 * 1000, 10)) return sendJson(res, 429, { error: 'Slow down a little.' });
        sendJson(res, 200, await revoke({ actorId: req.steamId, botId: req.params?.id, reason: req.body?.reason }));
      } catch (error) { failJson(res, error); }
    });
    app.post('/api/admin/chat/bots/:id/enabled', requireUser, async (req, res) => {
      try {
        sendJson(res, 200, await setEnabled({ actorId: req.steamId, botId: req.params?.id, enabled: req.body?.enabled === true, reason: req.body?.reason }));
      } catch (error) { failJson(res, error); }
    });
    app.get('/api/chat/bots/inbox', async (req, res) => {
      try {
        const bot = await authenticate(bearer(req), 'inbox');
        if (!bot) return sendJson(res, 401, { error: 'Bot token required.' });
        const after = Number(req.query?.after);
        sendJson(res, 200, { events: await inbox(bot, after) });
      } catch (error) { failJson(res, error); }
    });
    app.post('/api/chat/bots/messages', async (req, res) => {
      try {
        const bot = await authenticate(bearer(req), 'send');
        if (!bot) return sendJson(res, 401, { error: 'Bot token required.' });
        if (!rateLimit(`chat:bot-api:${bot.id}`, 60 * 1000, 60)) return sendJson(res, 429, { error: 'Slow down a little.' });
        const message = await send({
          bot,
          recipientAccountId: req.body?.recipientAccountId || req.body?.recipient_account_id,
          body: req.body?.body,
          channel: req.body?.channel || 'dm',
          mentionMessageId: req.body?.mentionMessageId || req.body?.mention_message_id
        });
        sendJson(res, 201, { id: message?.id || null });
      } catch (error) { failJson(res, error); }
    });
  }

  return { create, list, rotate, revoke, setEnabled, bySlug, authenticate, prompted, observe, send, inbox, register, mentions, blocked };
}

module.exports = { createChatBots, mentions, hashToken };
