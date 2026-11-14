'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { createSecretBox, last4, redact, secretAad } = require('./bot-crypto');
const { assertPublicHttpsResolved } = require('./bot-ssrf');
const { pinnedFetch, TIMEOUT_MS, MAX_BYTES } = require('./bot-http');
const { createLimiter, COUNTER_SQL, CLAIM_SQL, MARK_SENT_SQL, REFUND_SQL, SETTLE_SQL, SWEEP_CLAIMS_SQL } = require('./bot-limits');
const { signWebhook, verifyWebhook, payloadWithinCap, EVENTS } = require('./bot-webhook');
const { PROVIDERS, platformKey, completeModel, isZeroUsageProviderError } = require('./bot-ai');
const { regionFor, deepseekAllowed, sendsToDeepseek, REGION_MESSAGE } = require('./ai-region');
const { TEMPLATES, TEMPLATE_SET, planTemplate, commandOf, welcomeText } = require('./bot-templates');
const { createBotQueue } = require('./bot-queue');
const { createBotAccess } = require('./bot-access');

const SLUG = /^[a-z0-9][a-z0-9-]{1,30}$/;
const TOKEN = /^omb_[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CHANNEL = /^(general|trade|nsfw|room_[a-f0-9]{32})$/;
const GLYPHS = new Set(['', 'skull', 'dice', 'eye', 'moon', 'key', 'card']);
const PERMISSIONS = ['read_messages', 'send_messages', 'edit_own', 'delete_own', 'add_reactions', 'manage_messages', 'mention', 'use_commands'];
const PERMISSION_SET = new Set(PERMISSIONS);
const TOKEN_SCOPES = ['inbox', 'send', 'edit_own', 'delete_own', 'manage_messages'];
const ISSUED_SCOPES = ['inbox', 'send', 'edit_own', 'delete_own'];
const ACTIONS = {
  read: 'read_messages',
  send: 'send_messages',
  edit: 'edit_own',
  delete: 'delete_own',
  react: 'add_reactions',
  manage: 'manage_messages',
  mention: 'mention',
  command: 'use_commands'
};
const REACTIONS = {
  wave: '👋',
  dice: '🎲',
  check: '✓',
  cross: '✕',
  heart: '♥',
  skull: '☠'
};
const MAX_BOTS = 5;

function fail(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}
function refuseOverrideEdit(row) {
  if (row?.adminOverride) throw fail(403, 'An override can only disable, revoke, or lower caps.');
}
function refuseWhileAdminDisabled(row) {
  if (row?.admin_disabled_at && !row.adminOverride) throw fail(403, 'An administrator disabled this bot.');
}
function limitNumber(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}
function clean(value, max) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}
function cleanBody(value, max) {
  return String(value || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}
function tokenFromHeader(header) {
  const match = /^(?:Bearer|Bot)\s+(omb_[A-Za-z0-9_-]{43})$/i.exec(String(header || '').trim());
  return match && TOKEN.test(match[1]) ? match[1] : '';
}
function permissionsOf(value, fallback = ['read_messages', 'send_messages']) {
  const list = Array.isArray(value) ? value : fallback;
  const picked = [];
  for (const item of list) {
    const name = String(item || '');
    if (PERMISSION_SET.has(name) && !picked.includes(name)) picked.push(name);
  }
  if (!picked.length) throw fail(400, 'Choose at least one permission.');
  return picked;
}
function grantAllows(install, action) {
  if (!install || install.status !== 'active') return false;
  const need = ACTIONS[action];
  const permissions = Array.isArray(install.permissions) ? install.permissions : [];
  return Boolean(need) && permissions.includes(need);
}
function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}
function newToken() {
  const token = `omb_${crypto.randomBytes(32).toString('base64url')}`;
  return { token, tokenHash: hashToken(token), tokenPrefix: token.slice(0, 12) };
}
function newInviteCode() {
  return `omi_${crypto.randomBytes(18).toString('base64url')}`;
}
function estimateCents(maxTokens) {
  return Math.max(1, Math.ceil(Number(maxTokens || 300) / 100));
}
function blocksBotListen(env = process.env) {
  try {
    return new URL(String(env.DATABASE_URL || '')).port === '6543';
  } catch {
    return false;
  }
}
const memberKeys = new Map();

function memberKeyMaterial(env = process.env) {
  const direct = String(env.BOT_SECRETS_KEY || '').trim();
  if (direct) return direct;
  const packed = String(env.BOT_SECRETS_KEYS || '').trim();
  const first = packed.split(',')[0] || '';
  const split = first.indexOf(':');
  if (split <= 0) return '';
  return first.slice(split + 1).trim();
}

function memberIdFor(botId, accountId, env = process.env) {
  const material = memberKeyMaterial(env);
  const ikm = Buffer.from(material, 'base64');
  if (ikm.length < 16) return '';
  let key = memberKeys.get(material);
  if (!key) {
    key = crypto.hkdfSync('sha256', ikm, Buffer.alloc(0), 'bot-member-id', 32);
    memberKeys.set(material, key);
  }
  return crypto.createHmac('sha256', Buffer.from(key)).update(`${botId}:${accountId}`).digest('hex');
}
function maskUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    const pathName = url.pathname.replace(/\/+$/, '');
    const tail = pathName.slice(-4);
    return `${url.protocol}//${url.host}/…${tail}`;
  } catch {
    return '';
  }
}

function createBotDeveloper(deps) {
  const pool = deps.pool;
  const secrets = deps.secrets || createSecretBox(deps.env || process.env);
  const limiter = deps.limiter || createLimiter({ limits: deps.limits });
  const perMinute = limitNumber(deps.sendLimits?.perMinute, 20, 1, 120);
  const perDay = limitNumber(deps.sendLimits?.perDay, 400, 1, 5000);
  const gateways = new Set();
  const silenced = new Set();
  const queue = deps.queue || createBotQueue({ concurrency: limitNumber(deps.deliveryConcurrency, 1, 1, 4) });
  const blocked = () => deps.product?.() === 'atlantis';
  const lookup = deps.lookup;
  const requestImpl = deps.request || deps.requestImpl;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const maxSocketsPerBot = limitNumber(deps.maxSocketsPerBot, 3, 1, 100);
  const maxSocketsPerIp = limitNumber(deps.maxSocketsPerIp, 8, 1, 100);
  const tokenCache = new Map();
  const TOKEN_TTL_MS = 8000;
  if (deps.live !== false && memberKeyMaterial(deps.env || process.env).length < 16) {
    console.warn('BOT_SECRETS_KEY and BOT_SECRETS_KEYS are both missing or too short; member_join will be skipped');
  }

  function assertLive() {
    if (blocked()) throw fail(404, 'Not found.');
  }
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
  async function audit(botId, actorId, action, channel, detail) {
    const safe = detail && typeof detail === 'object' ? { ...detail } : {};
    delete safe.apiKey;
    delete safe.token;
    delete safe.ciphertext;
    delete safe.authorization;
    await pool.query(`INSERT INTO chat_bot_audit (bot_id, actor_account_id, action, channel, detail)
      VALUES ($1, $2, $3, $4, $5::jsonb)`, [botId || null, actorId || null, action, channel || null, JSON.stringify(safe)]).catch(() => {});
  }
  const access = createBotAccess({ pool, env: deps.env || process.env });
  async function canAdminBots(accountId) {
    return access.canAdminBots(accountId);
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
  async function finishOverride(row, actorId, action) {
    if (!row?.adminOverride) return;
    await writeCoreAudit(actorId, row.id, action, row.overrideReason);
  }
  function stamp(access, detail = {}) {
    if (!access?.adminOverride) return detail;
    return { ...detail, override: true, reason: access.overrideReason };
  }
  function publicBot(row, extra = {}) {
    const bot = {
      id: row.id,
      accountId: row.account_id,
      slug: row.slug,
      displayName: row.display_name,
      description: row.description || '',
      avatarGlyph: row.avatar_glyph || '',
      avatarUrl: row.avatar_url || null,
      visibility: row.visibility === 'public' ? 'public' : 'private',
      enabled: row.enabled !== false,
      template: row.template_key || null,
      aiProvider: row.ai_provider || null,
      aiModel: row.ai_model || null,
      aiBaseUrl: row.ai_provider === 'compatible' ? row.ai_base_url || null : null,
      temperature: row.ai_temperature != null ? Number(row.ai_temperature) : 0.7,
      maxTokens: Number(row.ai_max_tokens || 300),
      dailyMessages: Number(row.ai_daily_messages ?? 100),
      dailySpendCents: Number(row.ai_daily_spend_cents ?? 100),
      allowPlatformKeys: row.allow_platform_keys === true,
      tokenPrefix: extra.tokenPrefix || null,
      keyLast4: extra.keyLast4 || null,
      systemPrompt: row.ai_system_prompt || ''
    };
    if (Object.prototype.hasOwnProperty.call(extra, 'webhookUrl')) bot.webhookUrl = extra.webhookUrl || '';
    if (Object.prototype.hasOwnProperty.call(extra, 'webhookEnabled')) bot.webhookEnabled = extra.webhookEnabled === true;
    if (extra.mine !== undefined) bot.mine = extra.mine === true;
    if (extra.ownerAccountId !== undefined) bot.ownerAccountId = extra.ownerAccountId || null;
    if (extra.adminActions) bot.adminActions = extra.adminActions;
    return bot;
  }
  async function owned(actorId, botId, options = {}) {
    assertLive();
    if (!UUID.test(String(botId || ''))) throw fail(400, 'Unknown bot.');
    const row = (await pool.query(`SELECT id, account_id, slug, display_name, description, avatar_glyph, avatar_url,
        visibility, enabled, owner_account_id, template_key, template_config, ai_provider, ai_base_url, ai_model,
        ai_system_prompt, ai_temperature, ai_max_tokens, ai_daily_messages, ai_daily_spend_cents, allow_platform_keys,
        admin_disabled_at, admin_disabled_by, admin_disabled_reason
      FROM chat_bots WHERE id = $1`, [botId])).rows[0];
    if (!row) throw fail(404, 'Unknown bot.');
    if (row.owner_account_id === actorId) return row;
    if (await canAdminBots(actorId)) {
      const reason = clean(options.reason, 200);
      if (!reason) throw fail(400, 'Say why this override is needed.');
      return Object.assign(row, { adminOverride: true, overrideReason: reason });
    }
    throw fail(404, 'Unknown bot.');
  }
  async function secretRow(botId, provider) {
    return (await pool.query(`SELECT provider, key_id, iv, tag, ciphertext, last4
      FROM chat_bot_secrets WHERE bot_id = $1 AND provider = $2`, [botId, provider])).rows[0] || null;
  }
  async function dmAllowed(botAccountId, userAccountId) {
    if (blocked()) return false;
    const row = (await pool.query('SELECT 1 FROM chat_bot_dm_allows WHERE bot_account_id = $1 AND user_account_id = $2', [botAccountId, userAccountId])).rows[0];
    return Boolean(row);
  }
  async function authenticate(req, scope) {
    assertLive();
    const token = tokenFromHeader(req?.headers?.authorization || req?.headers?.Authorization);
    if (!token) return null;
    return deps.bots.authenticate(token, scope);
  }
  async function installFor(botId, channel) {
    if (!CHANNEL.test(String(channel || ''))) return null;
    const row = (await pool.query(`SELECT id, bot_id, channel, permissions, status, nsfw_ok
      FROM chat_bot_installs WHERE bot_id = $1 AND channel = $2 AND status = 'active'`, [botId, channel])).rows[0];
    return row || null;
  }
  async function requireGrant(bot, channel, action) {
    const install = await installFor(bot.id, channel);
    if (!grantAllows(install, action)) throw fail(403, 'This room has not granted that permission.');
    if (channel === 'nsfw' && install.nsfw_ok !== true) throw fail(403, '18+ access is required for #nsfw.');
    return install;
  }
  function requireScope(bot, scope) {
    const scopes = Array.isArray(bot?.scopes) ? bot.scopes : [];
    if (!scopes.includes(scope)) throw fail(403, 'This token cannot do that.');
  }
  async function claim(botId, channel, kind, window, max) {
    const result = await pool.query(COUNTER_SQL, [botId, channel || '*', kind, window, max]);
    if (!result.rows.length) throw fail(429, 'Bot rate limit reached.');
  }
  async function gate(botId, channel, kind) {
    const key = kind === 'room_send' ? `${botId}:${channel}` : String(botId);
    if (!limiter.allow(key, kind)) throw fail(429, 'Bot rate limit reached.');
    if (kind === 'send') {
      await claim(botId, '*', 'send', 'minute', perMinute);
      await claim(botId, '*', 'send', 'day', perDay);
      return;
    }
    const max = limiter.rules?.[kind]?.max || 20;
    await claim(botId, channel || '*', kind, 'minute', max);
  }
  function cutOff(botId, { silence = true } = {}) {
    const id = String(botId || '');
    if (!id) return;
    tokenCache.clear();
    if (silence) silenced.add(id);
    else silenced.delete(id);
    queue.stop(id);
    if (!silence) queue.resume(id);
    for (const socket of [...gateways]) {
      if (String(socket.bot?.id || '') !== id) continue;
      gateways.delete(socket);
      try { socket.close(1008, 'Bot token is no longer valid.'); } catch { /* already closed */ }
    }
  }
  async function createApplication({ actorId, slug, displayName, description, avatarGlyph }) {
    assertLive();
    if (!actorId) throw fail(401, 'Sign in first.');
    const name = String(slug || '').trim().toLowerCase();
    const label = clean(displayName, 40);
    const about = clean(description, 400);
    const glyph = GLYPHS.has(avatarGlyph) ? avatarGlyph : '';
    if (!SLUG.test(name)) throw fail(400, 'Use a lowercase slug, 2 to 31 characters.');
    if (!label) throw fail(400, 'Name the bot.');
    const accountId = `chatbot:${name}`;
    if (deps.isValidPlayerId?.(accountId) === false) throw fail(400, 'That slug is not a valid account id.');
    const existing = (await pool.query('SELECT COUNT(*)::int AS n FROM chat_bots WHERE owner_account_id = $1', [actorId])).rows[0] || {};
    if (Number(existing.n) >= MAX_BOTS) throw fail(400, 'This account already has five bots.');
    try {
      return await transaction(async db => {
        await db.query(`INSERT INTO players (steam_id, username, is_bot, is_admin, hide_from_leaderboard, balance)
          VALUES ($1, $2, true, false, true, 0)`, [accountId, label]);
        const created = (await db.query(`INSERT INTO chat_bots (account_id, slug, display_name, owner_account_id, description, avatar_glyph, visibility)
          VALUES ($1, $2, $3, $4, $5, $6, 'private')
          RETURNING id, account_id, slug, display_name, description, avatar_glyph, avatar_url, visibility, enabled,
            template_key, ai_provider, ai_model, ai_temperature, ai_max_tokens, ai_daily_messages, ai_daily_spend_cents, allow_platform_keys`,
        [accountId, name, label, actorId, about, glyph])).rows[0];
        const issued = newToken();
        await db.query(`INSERT INTO chat_bot_tokens (bot_id, token_hash, token_prefix, scopes, created_by)
          VALUES ($1, $2, $3, $4::text[], $5)`, [created.id, issued.tokenHash, issued.tokenPrefix, ISSUED_SCOPES, actorId]);
        return { bot: publicBot(created, { tokenPrefix: issued.tokenPrefix }), token: issued.token, tokenPrefix: issued.tokenPrefix };
      });
    } catch (error) {
      if (error.code === '23505') throw fail(409, 'A bot with that slug already exists.');
      throw error;
    }
  }
  function adminActionsOf(value) {
    const list = Array.isArray(value) ? value : [];
    return list.slice(0, 5).map(item => ({
      action: String(item?.action || ''),
      at: item?.at || item?.created_at || null
    })).filter(item => item.action);
  }
  async function listApplications(actorId) {
    assertLive();
    const admin = await canAdminBots(actorId);
    const result = await pool.query(`SELECT b.id, b.account_id, b.slug, b.display_name, b.description, b.avatar_glyph, b.avatar_url,
        b.visibility, b.enabled, b.owner_account_id, b.template_key, b.ai_provider, b.ai_base_url, b.ai_model, b.ai_system_prompt, b.ai_temperature, b.ai_max_tokens,
        b.ai_daily_messages, b.ai_daily_spend_cents, b.allow_platform_keys,
        (SELECT t.token_prefix FROM chat_bot_tokens t WHERE t.bot_id = b.id AND t.revoked_at IS NULL ORDER BY t.created_at DESC LIMIT 1) AS token_prefix,
        (SELECT s.last4 FROM chat_bot_secrets s WHERE s.bot_id = b.id AND s.provider = b.ai_provider) AS key_last4,
        (SELECT w.url FROM chat_bot_webhooks w WHERE w.bot_id = b.id) AS webhook_url,
        (SELECT w.enabled FROM chat_bot_webhooks w WHERE w.bot_id = b.id) AS webhook_enabled,
        (SELECT COALESCE(json_agg(json_build_object('action', a.action, 'at', a.created_at) ORDER BY a.id DESC), '[]'::json)
          FROM chat_bot_audit a
          WHERE a.bot_id = b.id AND a.detail->>'override' = 'true') AS admin_actions
      FROM chat_bots b
      WHERE ($2::boolean = true OR b.owner_account_id = $1)
      ORDER BY b.created_at ASC`, [actorId, admin]);
    return {
      admin,
      bots: result.rows.map(row => publicBot(row, {
        tokenPrefix: row.token_prefix,
        keyLast4: row.key_last4,
        webhookUrl: maskUrl(row.webhook_url),
        webhookEnabled: row.webhook_enabled === true,
        mine: row.owner_account_id === actorId,
        ownerAccountId: row.owner_account_id,
        adminActions: adminActionsOf(row.admin_actions)
      }))
    };
  }
  async function updateApplication({ actorId, botId, patch, reason }) {
    const row = await owned(actorId, botId, { reason });
    refuseOverrideEdit(row);
    refuseWhileAdminDisabled(row);
    const description = patch.description === undefined ? row.description : clean(patch.description, 400);
    const glyph = patch.avatarGlyph === undefined ? row.avatar_glyph : (GLYPHS.has(patch.avatarGlyph) ? patch.avatarGlyph : '');
    const visibility = patch.visibility === undefined ? row.visibility : (patch.visibility === 'public' ? 'public' : 'private');
    let avatarUrl = row.avatar_url;
    if (patch.avatarUrl !== undefined) {
      const raw = String(patch.avatarUrl || '').trim();
      if (!raw) avatarUrl = null;
      else {
        const url = await assertPublicHttpsResolved(raw, lookup);
        avatarUrl = url.toString().slice(0, 300);
      }
    }
    const updated = (await pool.query(`UPDATE chat_bots
      SET description = $2, avatar_glyph = $3, avatar_url = $4, visibility = $5
      WHERE id = $1
      RETURNING id, account_id, slug, display_name, description, avatar_glyph, avatar_url, visibility, enabled,
        template_key, ai_provider, ai_base_url, ai_model, ai_system_prompt, ai_temperature, ai_max_tokens, ai_daily_messages, ai_daily_spend_cents, allow_platform_keys`,
    [botId, description || '', glyph || '', avatarUrl, visibility])).rows[0];
    if (row.adminOverride) await audit(botId, actorId, 'bot_update', null, stamp(row, { visibility }));
    await finishOverride(row, actorId, 'bot_update');
    return { bot: publicBot(updated) };
  }
  async function issueToken({ actorId, botId, reason }) {
    const row = await owned(actorId, botId, { reason });
    refuseOverrideEdit(row);
    if (row.admin_disabled_at) throw fail(403, 'An administrator disabled this bot.');
    const issued = await transaction(async db => {
      await db.query('UPDATE chat_bot_tokens SET revoked_at = NOW() WHERE bot_id = $1 AND revoked_at IS NULL', [botId]);
      const next = newToken();
      await db.query(`INSERT INTO chat_bot_tokens (bot_id, token_hash, token_prefix, scopes, created_by)
        VALUES ($1, $2, $3, $4::text[], $5)`, [botId, next.tokenHash, next.tokenPrefix, ISSUED_SCOPES, actorId]);
      await suspendWebhook(db, botId);
      await publishCut(db, botId, 'rotate');
      await audit(botId, actorId, 'token_rotate', null, stamp(row, { prefix: next.tokenPrefix }));
      return next;
    });
    cutOff(botId, { silence: false });
    await finishOverride(row, actorId, 'token_rotate');
    return { bot: publicBot(row, { tokenPrefix: issued.tokenPrefix }), token: issued.token, tokenPrefix: issued.tokenPrefix };
  }
  async function revokeToken({ actorId, botId, reason }) {
    const row = await owned(actorId, botId, { reason });
    if (row.adminOverride) {
      await pool.query(`UPDATE chat_bots SET enabled = false, admin_disabled_at = NOW(), admin_disabled_by = $2, admin_disabled_reason = $3 WHERE id = $1`,
        [botId, actorId, row.overrideReason]);
    }
    await pool.query('UPDATE chat_bot_tokens SET revoked_at = NOW() WHERE bot_id = $1 AND revoked_at IS NULL', [botId]);
    await suspendWebhook(pool, botId);
    await publishCut(pool, botId, 'revoke');
    cutOff(botId, { silence: true });
    await audit(botId, actorId, 'token_revoke', null, stamp(row));
    await finishOverride(row, actorId, 'token_revoke');
    return { revoked: true };
  }
  async function suspendWebhook(db, botId) {
    await db.query('UPDATE chat_bot_webhooks SET enabled = false, updated_at = NOW() WHERE bot_id = $1', [botId]);
  }
  async function publishCut(db, botId, kind) {
    await db.query(`SELECT pg_notify('omerta_bot_cut', $1)`, [`${kind}:${botId}`]);
  }
  function applyTokenNotice(payload) {
    const text = String(payload || '');
    const split = text.indexOf(':');
    if (split <= 0) return;
    const kind = text.slice(0, split);
    const botId = text.slice(split + 1);
    if (!UUID.test(botId)) return;
    if (kind === 'revoke' || kind === 'disable') cutOff(botId, { silence: true });
    else if (kind === 'rotate' || kind === 'enable') cutOff(botId, { silence: false });
  }
  async function createInvite({ actorId, botId, permissions, reason }) {
    const row = await owned(actorId, botId, { reason });
    refuseOverrideEdit(row);
    refuseWhileAdminDisabled(row);
    const grants = permissionsOf(permissions);
    const code = newInviteCode();
    await pool.query(`INSERT INTO chat_bot_invites (bot_id, code, permissions, created_by, expires_at)
      VALUES ($1, $2, $3::text[], $4, NOW() + INTERVAL '7 days')`, [botId, code, grants, actorId]);
    if (row.adminOverride) await audit(botId, actorId, 'invite', null, stamp(row, { permissions: grants }));
    await finishOverride(row, actorId, 'invite');
    return { code, url: `/developers/invite/${code}`, permissions: grants, expiresInDays: 7 };
  }
  async function readInvite(code) {
    assertLive();
    const row = (await pool.query(`SELECT i.code, i.permissions, i.expires_at, i.revoked_at, b.slug, b.display_name, b.description, b.avatar_glyph, b.visibility
      FROM chat_bot_invites i JOIN chat_bots b ON b.id = i.bot_id
      WHERE i.code = $1`, [String(code || '')])).rows[0];
    if (!row || row.revoked_at) throw fail(404, 'Invite not found.');
    if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) throw fail(410, 'Invite expired.');
    return {
      code: row.code,
      slug: row.slug,
      displayName: row.display_name,
      description: row.description || '',
      avatarGlyph: row.avatar_glyph || '',
      visibility: row.visibility,
      permissions: row.permissions
    };
  }
  async function canApprove(actorId, channel) {
    if (!CHANNEL.test(channel)) throw fail(400, 'Choose a room.');
    if (channel === 'general' || channel === 'trade' || channel === 'nsfw') {
      const role = await deps.moderation?.role?.(actorId);
      if (role?.admin !== true && role?.canModerate !== true) throw fail(403, 'A room owner has to approve this.');
      return;
    }
    const room = await deps.moderation?.room?.(channel);
    if (!room || room.owner_account_id !== actorId) throw fail(403, 'A room owner has to approve this.');
  }
  async function approveInvite({ actorId, code, channel, permissions }) {
    assertLive();
    if (!CHANNEL.test(String(channel || ''))) throw fail(400, 'Choose a room.');
    await canApprove(actorId, channel);
    if (channel === 'nsfw' && await deps.adult?.(actorId) !== true) throw fail(403, '18+ access is required for #nsfw.');
    const invite = (await pool.query(`SELECT i.id, i.bot_id, i.permissions, i.expires_at, i.revoked_at, b.account_id, b.enabled
      FROM chat_bot_invites i JOIN chat_bots b ON b.id = i.bot_id WHERE i.code = $1`, [String(code || '')])).rows[0];
    if (!invite || invite.revoked_at || invite.enabled !== true) throw fail(404, 'Invite not found.');
    if (invite.expires_at && new Date(invite.expires_at).getTime() < Date.now()) throw fail(410, 'Invite expired.');
    const requested = new Set(invite.permissions || []);
    const grants = permissionsOf(permissions, invite.permissions).filter(item => requested.has(item));
    if (!grants.length) throw fail(400, 'Choose a permission from the invite.');
    const nsfwOk = channel === 'nsfw';
    try {
      await pool.query(`INSERT INTO chat_bot_installs (bot_id, channel, permissions, approved_by, nsfw_ok, status)
        VALUES ($1, $2, $3::text[], $4, $5, 'active')`, [invite.bot_id, channel, grants, actorId, nsfwOk]);
    } catch (error) {
      if (error.code === '23505') throw fail(409, 'That bot is already in this room.');
      throw error;
    }
    await pool.query('UPDATE chat_bot_invites SET uses = uses + 1 WHERE id = $1', [invite.id]);
    await audit(invite.bot_id, actorId, 'install', channel, { permissions: grants });
    return { channel, permissions: grants, botId: invite.bot_id };
  }
  async function kick({ actorId, channel, botId, reason }) {
    assertLive();
    if (!CHANNEL.test(String(channel || '')) || !UUID.test(String(botId || ''))) throw fail(400, 'Unknown install.');
    const install = (await pool.query(`SELECT i.id, i.bot_id, b.owner_account_id
      FROM chat_bot_installs i JOIN chat_bots b ON b.id = i.bot_id
      WHERE i.bot_id = $1 AND i.channel = $2 AND i.status = 'active'`, [botId, channel])).rows[0];
    if (!install) throw fail(404, 'That bot is not in this room.');
    let allowed = install.owner_account_id === actorId;
    let overrideReason = '';
    if (!allowed) {
      try { await canApprove(actorId, channel); allowed = true; } catch { allowed = false; }
    }
    if (!allowed && await canAdminBots(actorId)) {
      overrideReason = clean(reason, 200);
      if (!overrideReason) throw fail(400, 'Say why this override is needed.');
      allowed = true;
    }
    if (!allowed) throw fail(403, 'The room owner can kick this bot.');
    await pool.query(`UPDATE chat_bot_installs SET status = 'kicked', kicked_at = NOW(), kicked_by = $2 WHERE id = $1`, [install.id, actorId]);
    await audit(botId, actorId, 'kick', channel, overrideReason ? { override: true, reason: overrideReason } : {});
    if (overrideReason) await writeCoreAudit(actorId, botId, 'kick', overrideReason);
    return { kicked: true };
  }
  async function setTemplate({ actorId, botId, template, config, reason }) {
    const row = await owned(actorId, botId, { reason });
    refuseOverrideEdit(row);
    refuseWhileAdminDisabled(row);
    const key = template ? String(template) : null;
    if (key && !TEMPLATE_SET.has(key)) throw fail(400, 'Unknown template.');
    const stored = config && typeof config === 'object' ? config : {};
    const safe = {};
    if (key === 'automod') safe.terms = String(stored.terms || '').slice(0, 400);
    if (key === 'welcome') safe.text = clean(stored.text || stored.message, 300);
    if (key === 'assistant') safe.note = clean(stored.note, 200);
    await pool.query('UPDATE chat_bots SET template_key = $2, template_config = $3::jsonb WHERE id = $1', [botId, key, JSON.stringify(safe)]);
    await audit(botId, actorId, 'template', null, stamp(row, { template: key }));
    await finishOverride(row, actorId, 'template');
    return { template: key, config: safe };
  }
  async function saveKey({ actorId, botId, provider, apiKey, baseUrl, model, systemPrompt, temperature, maxTokens, dailyMessages, dailySpendCents, reason }) {
    const row = await owned(actorId, botId, { reason });
    if (row.adminOverride) {
      if (apiKey || provider || baseUrl || model || systemPrompt !== undefined || temperature !== undefined) {
        throw fail(403, 'Stored model keys are write-only.');
      }
      const currentMessages = Number(row.ai_daily_messages ?? 100);
      const currentSpend = Number(row.ai_daily_spend_cents ?? 100);
      const currentTokens = Number(row.ai_max_tokens || 300);
      const nextMessages = limitNumber(dailyMessages, currentMessages, 0, 5000);
      const nextSpend = limitNumber(dailySpendCents, currentSpend, 0, 100000);
      const nextTokens = limitNumber(maxTokens, currentTokens, 1, 1000);
      if (nextMessages > currentMessages || nextSpend > currentSpend || nextTokens > currentTokens) {
        throw fail(403, 'Stored model keys are write-only.');
      }
      await pool.query(`UPDATE chat_bots SET ai_daily_messages = $2, ai_daily_spend_cents = $3, ai_max_tokens = $4 WHERE id = $1`,
        [botId, nextMessages, nextSpend, nextTokens]);
      await audit(botId, actorId, 'ai_save', null, stamp(row, { dailyMessages: nextMessages, dailySpendCents: nextSpend, maxTokens: nextTokens }));
      await finishOverride(row, actorId, 'ai_save');
      return {
        provider: row.ai_provider,
        last4: null,
        model: row.ai_model,
        baseUrl: row.ai_base_url || null,
        temperature: Number(row.ai_temperature ?? 0.7),
        maxTokens: nextTokens,
        dailyMessages: nextMessages,
        dailySpendCents: nextSpend
      };
    }
    refuseWhileAdminDisabled(row);
    if (!PROVIDERS[provider]) throw fail(400, 'Choose a model provider.');
    let storedBase = null;
    if (provider === 'compatible') {
      const url = await assertPublicHttpsResolved(baseUrl, lookup);
      storedBase = url.toString().slice(0, 300);
    }
    const providerChanged = provider !== row.ai_provider;
    const baseChanged = provider === 'compatible' && storedBase !== (row.ai_base_url || null);
    if ((providerChanged || baseChanged) && !apiKey) {
      await pool.query('DELETE FROM chat_bot_secrets WHERE bot_id = $1', [botId]);
      throw fail(400, 'Attach your own model key.');
    }
    const existing = await secretRow(botId, provider);
    let sealed = null;
    let tail = existing?.last4 || null;
    if (apiKey) {
      const secret = String(apiKey);
      if (secret.length < 12 || secret.length > 400) throw fail(400, 'That key does not look usable.');
      if (/[\u0000-\u001f]/.test(secret)) throw fail(400, 'That key does not look usable.');
      sealed = secrets.encrypt(secret, secretAad(botId, 'ai'));
      tail = last4(secret);
    } else if (!existing) {
      throw fail(400, 'Attach your own model key.');
    }
    const heat = Math.min(2, Math.max(0, Number.isFinite(Number(temperature)) ? Number(temperature) : 0.7));
    const tokens = limitNumber(maxTokens, 300, 1, 1000);
    const messages = limitNumber(dailyMessages, 100, 0, 5000);
    const spend = limitNumber(dailySpendCents, 100, 0, 100000);
    const prompt = cleanBody(systemPrompt === undefined ? row.ai_system_prompt : systemPrompt, 2000);
    const chosenModel = clean(model || PROVIDERS[provider].model, 80);
    if (providerChanged && apiKey) {
      await pool.query('DELETE FROM chat_bot_secrets WHERE bot_id = $1 AND provider <> $2', [botId, provider]);
    }
    if (sealed) {
      await pool.query(`INSERT INTO chat_bot_secrets (bot_id, provider, key_id, iv, tag, ciphertext, last4)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (bot_id, provider) DO UPDATE SET key_id = EXCLUDED.key_id, iv = EXCLUDED.iv, tag = EXCLUDED.tag,
          ciphertext = EXCLUDED.ciphertext, last4 = EXCLUDED.last4, updated_at = NOW()`,
      [botId, provider, sealed.keyId, sealed.iv, sealed.tag, sealed.ciphertext, tail]);
    }
    await pool.query(`UPDATE chat_bots SET ai_provider = $2, ai_base_url = $3, ai_model = $4, ai_system_prompt = $5,
      ai_temperature = $6, ai_max_tokens = $7, ai_daily_messages = $8, ai_daily_spend_cents = $9 WHERE id = $1`,
    [botId, provider, storedBase, chosenModel, prompt, heat, tokens, messages, spend]);
    await audit(botId, actorId, 'ai_save', null, stamp(row, { provider, last4: tail }));
    await finishOverride(row, actorId, 'ai_save');
    return { provider, last4: tail, model: chosenModel, baseUrl: storedBase, temperature: heat, maxTokens: tokens, dailyMessages: messages, dailySpendCents: spend };
  }
  async function deleteKey({ actorId, botId, reason }) {
    const row = await owned(actorId, botId, { reason });
    refuseWhileAdminDisabled(row);
    if (row.ai_provider) await pool.query('DELETE FROM chat_bot_secrets WHERE bot_id = $1 AND provider = $2', [botId, row.ai_provider]);
    await pool.query('UPDATE chat_bots SET ai_provider = NULL, ai_base_url = NULL WHERE id = $1', [botId]);
    await audit(botId, actorId, 'ai_delete', null, stamp(row));
    await finishOverride(row, actorId, 'ai_delete');
    return { removed: true };
  }
  async function setEnabled({ actorId, botId, enabled, reason }) {
    const row = await owned(actorId, botId, { reason });
    const next = enabled === true;
    if (row.admin_disabled_at && !row.adminOverride) {
      throw fail(403, 'An administrator disabled this bot.');
    }
    let updated;
    if (row.adminOverride && !next) {
      updated = (await pool.query(`UPDATE chat_bots
        SET enabled = false, admin_disabled_at = NOW(), admin_disabled_by = $2, admin_disabled_reason = $3
        WHERE id = $1
        RETURNING id, enabled`, [botId, actorId, row.overrideReason])).rows[0];
    } else if (row.adminOverride && next) {
      updated = (await pool.query(`UPDATE chat_bots
        SET enabled = true, admin_disabled_at = NULL, admin_disabled_by = NULL, admin_disabled_reason = NULL
        WHERE id = $1
        RETURNING id, enabled`, [botId])).rows[0];
    } else {
      updated = (await pool.query(`UPDATE chat_bots SET enabled = $2 WHERE id = $1
        RETURNING id, enabled`, [botId, next])).rows[0];
    }
    if (!updated) throw fail(404, 'Unknown bot.');
    await publishCut(pool, botId, next ? 'enable' : 'disable');
    cutOff(botId, { silence: !next });
    await audit(botId, actorId, next ? 'bot_enable' : 'bot_disable', null, stamp(row, { enabled: next }));
    await finishOverride(row, actorId, next ? 'bot_enable' : 'bot_disable');
    return { enabled: next };
  }
  async function deleteApplication({ actorId, botId, reason }) {
    const row = await owned(actorId, botId, { reason });
    if (row.adminOverride) throw fail(403, 'Disable or revoke this bot. An override cannot delete it.');
    await publishCut(pool, botId, 'disable');
    cutOff(botId, { silence: true });
    await audit(botId, actorId, 'bot_delete', null, stamp(row, { botId: row.id, slug: row.slug, accountId: row.account_id }));
    await finishOverride(row, actorId, 'bot_delete');
    await pool.query('DELETE FROM chat_bots WHERE id = $1', [botId]);
    await pool.query('DELETE FROM players WHERE steam_id = $1 AND is_bot = true', [row.account_id]).catch(error => {
      if (error.code !== '23503') throw error;
    });
    return { deleted: true, slug: row.slug };
  }
  async function resolveKey(row) {
    const provider = row.ai_provider;
    if (!provider) throw fail(400, 'Choose a model provider.');
    const stored = await secretRow(row.id, provider);
    if (stored) {
      const key = secrets.decrypt({ keyId: stored.key_id, iv: stored.iv, tag: stored.tag, ciphertext: stored.ciphertext }, secretAad(row.id, 'ai'));
      return { key, last4: stored.last4, provider };
    }
    if (row.allow_platform_keys === true) {
      const key = platformKey(provider, deps.env || process.env);
      if (key) return { key, last4: last4(key), provider, platform: true };
    }
    throw fail(400, 'Attach your own model key.');
  }
  async function claimMessages(row) {
    const messages = Number(row.ai_daily_messages);
    if (Number.isFinite(messages) && messages >= 0) {
      const claimed = await pool.query(COUNTER_SQL, [row.id, '*', 'ai_messages', 'day', messages]);
      if (!claimed.rows.length) throw fail(429, 'Daily message cap reached.');
    }
  }
  async function claimSpend(row) {
    const spend = Number(row.ai_daily_spend_cents);
    const cents = estimateCents(row.ai_max_tokens);
    if (!Number.isFinite(spend) || spend < 0) return null;
    if (cents > spend) throw fail(429, 'Daily spend cap reached.');
    const claimed = await pool.query(CLAIM_SQL, [row.id, cents, spend]);
    if (!claimed.rows.length) throw fail(429, 'Daily spend cap reached.');
    return { id: claimed.rows[0].id, windowStart: claimed.rows[0].window_start, cents, botId: row.id };
  }
  async function refundOnce(claim, zeroUsage) {
    if (!claim?.id) return false;
    const slot = await pool.query(COUNTER_SQL, [claim.botId, '*', 'ai_refund', 'day', 50]);
    if (!slot.rows.length) return false;
    await pool.query(REFUND_SQL, [claim.id, zeroUsage === true]);
    return true;
  }
  async function runModel(row, prompt, signal, region) {
    if (silenced.has(row.id) || row.admin_disabled_at) throw fail(403, 'Bot is disabled.');
    if (!deepseekAllowed(region) && sendsToDeepseek({ provider: row.ai_provider, model: row.ai_model, baseUrl: row.ai_base_url })) {
      throw Object.assign(fail(451, REGION_MESSAGE), { code: 'REGION_BLOCKED' });
    }
    await gate(row.id, '*', 'ai');
    const secret = await resolveKey(row);
    await claimMessages(row);
    const claim = await claimSpend(row);
    let sent = false;
    try {
      const result = await completeModel({
        provider: row.ai_provider,
        model: row.ai_model,
        baseUrl: row.ai_base_url,
        region,
        apiKey: secret.key,
        system: row.ai_system_prompt,
        prompt,
        temperature: row.ai_temperature,
        maxTokens: row.ai_max_tokens,
        requestImpl,
        lookup,
        signal,
        timeoutMs: TIMEOUT_MS,
        maxBytes: MAX_BYTES,
        onRequestSent: claim ? async () => {
          sent = true;
          await pool.query(MARK_SENT_SQL, [claim.id]).catch(() => {});
        } : undefined
      });
      if (claim) await pool.query(SETTLE_SQL, [claim.id]).catch(() => {});
      const reply = redact(result.reply, secret.key);
      await pool.query('INSERT INTO chat_bot_ai_usage (bot_id, cents) VALUES ($1, $2)', [row.id, estimateCents(row.ai_max_tokens)]);
      return { reply, last4: secret.last4, provider: row.ai_provider, model: result.model };
    } catch (error) {
      const zeroUsage = sent && isZeroUsageProviderError(row.ai_provider, error);
      if (claim && (!sent || zeroUsage)) await refundOnce(claim, zeroUsage).catch(() => {});
      if (error.statusCode) throw error;
      throw fail(502, 'The model refused the call.');
    }
  }
  async function testModel({ actorId, botId, prompt, reason, region }) {
    const row = await owned(actorId, botId, { reason });
    if (row.adminOverride) throw fail(403, 'Stored model keys are write-only.');
    refuseWhileAdminDisabled(row);
    const result = await runModel(row, clean(prompt, 500) || 'Say ready in one line.', undefined, region);
    await audit(botId, actorId, 'ai_test', null, { provider: result.provider, last4: result.last4 });
    return { reply: result.reply, last4: result.last4, provider: result.provider, model: result.model };
  }
  async function setPlatformKeys({ actorId, botId, enabled }) {
    assertLive();
    if (await canAdminBots(actorId) !== true) throw fail(403, 'Administrator permission required.');
    if (!UUID.test(String(botId || ''))) throw fail(400, 'Unknown bot.');
    const updated = (await pool.query('UPDATE chat_bots SET allow_platform_keys = $2 WHERE id = $1 RETURNING id', [botId, enabled === true])).rows[0];
    if (!updated) throw fail(404, 'Unknown bot.');
    await audit(botId, actorId, 'platform_keys', null, { enabled: enabled === true });
    return { allowPlatformKeys: enabled === true };
  }
  async function postChannel({ bot, channel, body }) {
    const install = await requireGrant(bot, channel, 'send');
    const text = cleanBody(body, 2000);
    if (!text) throw fail(400, 'Message is empty.');
    if (/@(everyone|here)\b/i.test(text) && !grantAllows(install, 'mention')) throw fail(403, 'This room has not granted mentions.');
    await gate(bot.id, channel, 'send');
    await gate(bot.id, channel, 'room_send');
    const posted = await deps.insertMessage(bot.accountId, text, { channel, botPost: true, messageKind: 'message', adultAccess: install.nsfw_ok === true });
    if (posted) deps.broadcast?.(posted);
    await audit(bot.id, bot.accountId, 'send', channel, { messageId: posted?.id || null });
    return posted;
  }
  async function postDirect({ bot, recipientAccountId, body }) {
    const recipient = String(recipientAccountId || '');
    if (!recipient) throw fail(400, 'Choose a recipient.');
    const allowed = await deps.bots.prompted(bot.accountId, recipient) || await dmAllowed(bot.accountId, recipient);
    if (!allowed) throw fail(403, 'This person has not allowed a DM from the bot.');
    const posted = await deps.bots.send({ bot, recipientAccountId: recipient, body, channel: 'dm' });
    await audit(bot.id, bot.accountId, 'send', 'dm', { messageId: posted?.id || null });
    return posted;
  }
  async function messageRow(messageId) {
    const id = Number(messageId);
    if (!Number.isInteger(id) || id <= 0) throw fail(400, 'Unknown message.');
    const found = (await pool.query(`SELECT id, steam_id, channel, recipient_steam_id FROM chat_messages
      WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0];
    return { id, found };
  }
  async function editMessage({ bot, channel, messageId, body, internal = false }) {
    if (!internal) requireScope(bot, 'edit_own');
    const { id, found } = await messageRow(messageId);
    if (!found || found.recipient_steam_id || found.steam_id !== bot.accountId) throw fail(404, 'Message not found.');
    const room = String(found.channel || '');
    const install = await requireGrant(bot, room, 'edit');
    if (channel && channel !== room) throw fail(404, 'Message not found.');
    await gate(bot.id, room, 'edit');
    const updated = await deps.updateMessage(bot.accountId, id, body, { botPost: true, adultAccess: install.nsfw_ok === true });
    if (updated) deps.broadcast?.(updated);
    await audit(bot.id, bot.accountId, 'edit', room, { messageId: id });
    return updated;
  }
  async function removeMessage({ bot, channel, messageId, internal = false }) {
    const { id, found } = await messageRow(messageId);
    if (!found || found.recipient_steam_id) throw fail(404, 'Message not found.');
    const room = String(found.channel || '');
    const own = found.steam_id === bot.accountId;
    if (!internal) requireScope(bot, own ? 'delete_own' : 'manage_messages');
    const install = await requireGrant(bot, room, own ? 'delete' : 'manage');
    if (channel && channel !== room) throw fail(404, 'Message not found.');
    await gate(bot.id, room, 'delete');
    if (own) {
      const removed = await deps.deleteMessage(bot.accountId, id, { adultAccess: install.nsfw_ok === true });
      deps.broadcastDelete?.(removed);
      await audit(bot.id, bot.accountId, 'delete', room, { messageId: id });
      return removed;
    }
    if (!grantAllows(install, 'manage')) throw fail(403, 'This room has not granted manage messages.');
    const role = await deps.moderation?.role?.(found.steam_id);
    if (role?.staff === true || role?.admin === true) throw fail(403, 'Official staff cannot be moderated by a bot.');
    const removed = (await pool.query(`UPDATE chat_messages SET deleted_at = NOW()
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING id, steam_id, channel`, [id])).rows[0];
    if (!removed) throw fail(404, 'Message not found.');
    const payload = { id: Number(removed.id), steamId: removed.steam_id, channel: removed.channel, recipientSteamId: '' };
    deps.broadcastDelete?.(payload);
    await audit(bot.id, bot.accountId, 'delete', room, { messageId: id, managed: true });
    return payload;
  }
  async function react({ bot, channel, messageId, name }) {
    await requireGrant(bot, channel, 'react');
    const emoji = REACTIONS[String(name || '').toLowerCase()];
    if (!emoji) throw fail(400, 'Use wave, dice, check, cross, heart, or skull.');
    const id = Number(messageId);
    if (!Number.isInteger(id) || id <= 0) throw fail(400, 'Unknown message.');
    const message = (await pool.query(`SELECT id, channel, recipient_steam_id FROM chat_messages
      WHERE id = $1 AND deleted_at IS NULL AND moderation_status = 'visible'`, [id])).rows[0];
    if (!message || message.recipient_steam_id || message.channel !== channel) throw fail(404, 'Message not found.');
    await gate(bot.id, channel, 'react');
    await pool.query(`INSERT INTO chat_reactions (message_id, steam_id, emote_name, emote_code, icon_url)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (message_id, steam_id, emote_name) DO NOTHING`,
    [id, bot.accountId, String(name).toLowerCase(), emoji, '/developers/mark.svg']);
    await audit(bot.id, bot.accountId, 'react', channel, { messageId: id, name });
    const event = { t: 'reaction_add', d: { channel, messageId: id, emoji: String(name).toLowerCase(), actorId: bot.accountId } };
    await fanout(channel, event, 'reaction_add');
    return { messageId: id, emoji: String(name).toLowerCase() };
  }
  async function history({ bot, channel, before, limit }) {
    await requireGrant(bot, channel, 'read');
    await gate(bot.id, channel, 'read');
    const size = limitNumber(limit, 25, 1, 50);
    const cursor = Number.isInteger(Number(before)) && Number(before) > 0 ? Number(before) : null;
    const result = await pool.query(`SELECT id, steam_id, body, created_at FROM chat_messages
      WHERE channel = $1 AND recipient_steam_id IS NULL AND deleted_at IS NULL AND moderation_status = 'visible'
        AND ($2::bigint IS NULL OR id < $2::bigint)
      ORDER BY id DESC LIMIT $3`, [channel, cursor, size]);
    return result.rows.map(row => ({
      id: Number(row.id),
      authorId: row.steam_id,
      body: String(row.body || '').slice(0, 2000),
      createdAt: row.created_at
    }));
  }
  function cleanCommands(list) {
    if (!Array.isArray(list)) throw fail(400, 'Send a command list.');
    const commands = [];
    for (const item of list.slice(0, 25)) {
      const name = String(item?.name || '').trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) throw fail(400, 'Command names are short and lowercase.');
      const options = [];
      for (const option of (Array.isArray(item.options) ? item.options : []).slice(0, 5)) {
        const optionName = String(option?.name || '').trim().toLowerCase();
        const type = ['string', 'integer', 'boolean'].includes(option?.type) ? option.type : 'string';
        if (!/^[a-z0-9_-]{1,32}$/.test(optionName)) throw fail(400, 'Option names are short and lowercase.');
        options.push({ name: optionName, type, required: option?.required === true, description: clean(option.description, 80) });
      }
      commands.push({ name, description: clean(item.description, 120), options });
    }
    return commands;
  }
  async function registerCommands({ bot, commands }) {
    const cleanList = cleanCommands(commands);
    await gate(bot.id, '*', 'command');
    await transaction(async db => {
      await db.query('DELETE FROM chat_bot_commands WHERE bot_id = $1', [bot.id]);
      for (const command of cleanList) {
        await db.query(`INSERT INTO chat_bot_commands (bot_id, name, description, options) VALUES ($1, $2, $3, $4::jsonb)`,
          [bot.id, command.name, command.description, JSON.stringify(command.options)]);
      }
    });
    await audit(bot.id, bot.accountId, 'command_register', null, { count: cleanList.length });
    return cleanList;
  }
  async function setWebhook({ actorId, botId, url, events, reason }) {
    const row = await owned(actorId, botId, { reason });
    refuseOverrideEdit(row);
    refuseWhileAdminDisabled(row);
    const target = await assertPublicHttpsResolved(url, lookup);
    const picked = (Array.isArray(events) && events.length ? events : ['message_create']).map(String).filter(event => EVENTS.has(event));
    if (!picked.length) throw fail(400, 'Choose an event.');
    const secret = crypto.randomBytes(24).toString('base64url');
    const sealed = secrets.encrypt(secret, secretAad(row.id, 'webhook'));
    const stored = target.toString().slice(0, 500);
    await pool.query(`INSERT INTO chat_bot_webhooks (bot_id, url, key_id, iv, tag, ciphertext, events, enabled)
      VALUES ($1, $2, $3, $4, $5, $6, $7::text[], true)
      ON CONFLICT (bot_id) DO UPDATE SET url = EXCLUDED.url, key_id = EXCLUDED.key_id, iv = EXCLUDED.iv,
        tag = EXCLUDED.tag, ciphertext = EXCLUDED.ciphertext, events = EXCLUDED.events, enabled = true, updated_at = NOW()`,
    [row.id, stored, sealed.keyId, sealed.iv, sealed.tag, sealed.ciphertext, picked]);
    await audit(row.id, actorId, 'webhook_set', null, stamp(row, { events: picked }));
    await finishOverride(row, actorId, 'webhook_set');
    return { url: maskUrl(stored), events: picked, secret, enabled: true };
  }
  async function readWebhook({ actorId, botId, reason }) {
    const row = await owned(actorId, botId, { reason });
    const hook = (await pool.query(`SELECT url, events, enabled FROM chat_bot_webhooks WHERE bot_id = $1`, [botId])).rows[0];
    if (row.adminOverride) {
      await audit(botId, actorId, 'webhook_read', null, stamp(row));
      await finishOverride(row, actorId, 'webhook_read');
    }
    if (!hook) return { url: '', events: [], enabled: false };
    return { url: maskUrl(hook.url), events: hook.events || [], enabled: hook.enabled === true };
  }
  async function clearWebhook({ actorId, botId, reason }) {
    const row = await owned(actorId, botId, { reason });
    refuseOverrideEdit(row);
    refuseWhileAdminDisabled(row);
    await pool.query('DELETE FROM chat_bot_webhooks WHERE bot_id = $1', [botId]);
    await audit(row.id, actorId, 'webhook_clear', null, stamp(row));
    await finishOverride(row, actorId, 'webhook_clear');
    return { cleared: true, url: '', enabled: false };
  }
  async function confirmWebhook({ actorId, botId, reason }) {
    const row = await owned(actorId, botId, { reason });
    refuseOverrideEdit(row);
    refuseWhileAdminDisabled(row);
    const hook = (await pool.query(`UPDATE chat_bot_webhooks SET enabled = true, updated_at = NOW()
      WHERE bot_id = $1 RETURNING url, events, enabled`, [botId])).rows[0];
    if (!hook) throw fail(404, 'No webhook to confirm.');
    await audit(row.id, actorId, 'webhook_confirm', null, stamp(row));
    await finishOverride(row, actorId, 'webhook_confirm');
    return { url: maskUrl(hook.url), events: hook.events || [], enabled: true };
  }
  async function hooksFor(channel, eventName) {
    const result = await pool.query(`SELECT w.bot_id, w.url, w.key_id, w.iv, w.tag, w.ciphertext, w.events,
        (SELECT t.id FROM chat_bot_tokens t
          WHERE t.bot_id = w.bot_id AND t.revoked_at IS NULL
          ORDER BY t.created_at DESC LIMIT 1) AS token_id
      FROM chat_bot_webhooks w
      JOIN chat_bot_installs i ON i.bot_id = w.bot_id AND i.status = 'active'
      JOIN chat_bots b ON b.id = w.bot_id AND b.enabled = true AND b.admin_disabled_at IS NULL
      WHERE w.enabled = true AND i.channel = $1 AND $2 = ANY(w.events)
        AND EXISTS (
          SELECT 1 FROM chat_bot_tokens t
          WHERE t.bot_id = w.bot_id AND t.revoked_at IS NULL
        )`, [channel, eventName]);
    return result.rows;
  }
  async function dispatchWebhook(row, event, signal) {
    if (silenced.has(row.bot_id)) return;
    const raw = payloadWithinCap(event);
    if (!raw) return;
    if (signal?.aborted) return;
    try {
      await gate(row.bot_id, '*', 'webhook');
    } catch {
      return;
    }
    let secret = '';
    try {
      if (silenced.has(row.bot_id) || signal?.aborted) return;
      const live = (await pool.query(`SELECT w.url, w.key_id, w.iv, w.tag, w.ciphertext
        FROM chat_bot_webhooks w
        JOIN chat_bots b ON b.id = w.bot_id AND b.enabled = true AND b.admin_disabled_at IS NULL
        JOIN chat_bot_tokens t ON t.bot_id = w.bot_id AND t.id = $2 AND t.revoked_at IS NULL
        WHERE w.bot_id = $1 AND w.enabled = true`, [row.bot_id, row.token_id])).rows[0];
      if (!live) return;
      secret = secrets.decrypt({ keyId: live.key_id, iv: live.iv, tag: live.tag, ciphertext: live.ciphertext }, secretAad(row.bot_id, 'webhook'));
      const delivery = crypto.randomUUID();
      const timestamp = Math.floor(Date.now() / 1000);
      await pinnedFetch({
        url: live.url,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-omerta-signature': signWebhook(secret, raw, timestamp, delivery),
          'x-omerta-event': event.t,
          'x-omerta-delivery': delivery
        },
        body: raw,
        lookup,
        requestImpl,
        signal,
        timeoutMs: TIMEOUT_MS,
        maxBytes: MAX_BYTES
      });
    } catch {
      // Delivery failures stay off the chat path and never include the secret.
    }
  }
  async function liveTokenSet(ids) {
    const unique = [...new Set(ids.filter(Boolean).map(String))];
    const fresh = new Set();
    const t = now();
    const missing = [];
    for (const id of unique) {
      const hit = tokenCache.get(id);
      if (hit && t - hit.at < TOKEN_TTL_MS) {
        if (hit.live) fresh.add(id);
      } else missing.push(id);
    }
    if (!missing.length) return fresh;
    const result = await pool.query(`SELECT t.id FROM chat_bot_tokens t
      JOIN chat_bots b ON b.id = t.bot_id AND b.enabled = true AND b.admin_disabled_at IS NULL
      WHERE t.id = ANY($1::uuid[]) AND t.revoked_at IS NULL`, [missing]);
    const found = new Set((result.rows || []).map(row => String(row.id)));
    for (const id of missing) {
      const live = found.has(id);
      tokenCache.set(id, { live, at: t });
      if (live) fresh.add(id);
    }
    return fresh;
  }
  function dropSocket(socket) {
    gateways.delete(socket);
    try { socket.close(1008, 'Bot token is no longer valid.'); } catch { /* already closed */ }
  }
  async function resyncSockets() {
    const sockets = [...gateways];
    let live = new Set();
    try { live = await liveTokenSet(sockets.map(socket => socket.tokenId)); } catch { live = new Set(); }
    for (const socket of sockets) {
      if (!gateways.has(socket)) continue;
      if (!socket.bot?.id || silenced.has(socket.bot.id) || !live.has(String(socket.tokenId || ''))) dropSocket(socket);
    }
  }
  async function pushGateway(botId, event) {
    if (silenced.has(botId)) return;
    const raw = payloadWithinCap(event);
    if (!raw) return;
    const sockets = [...gateways].filter(socket => socket.bot?.id === botId);
    if (!sockets.length) return;
    let live = new Set();
    try { live = await liveTokenSet(sockets.map(socket => socket.tokenId)); } catch { live = new Set(); }
    for (const socket of sockets) {
      if (!gateways.has(socket)) continue;
      if (silenced.has(botId) || !live.has(String(socket.tokenId || ''))) {
        dropSocket(socket);
        continue;
      }
      try { socket.send(raw); } catch { /* closed */ }
    }
  }
  async function fanout(channel, event, eventName) {
    const installs = (await pool.query(`SELECT i.bot_id, i.permissions FROM chat_bot_installs i
      JOIN chat_bots b ON b.id = i.bot_id AND b.enabled = true AND b.admin_disabled_at IS NULL
      WHERE i.channel = $1 AND i.status = 'active'
        AND EXISTS (
          SELECT 1 FROM chat_bot_tokens t
          WHERE t.bot_id = i.bot_id AND t.revoked_at IS NULL
        )`, [channel])).rows;
    const need = eventName === 'command' ? 'use_commands' : 'read_messages';
    for (const install of installs) {
      if (silenced.has(install.bot_id)) continue;
      if (!(install.permissions || []).includes(need)) continue;
      await pushGateway(install.bot_id, event);
    }
    const hooks = await hooksFor(channel, eventName);
    for (const hook of hooks) {
      if (silenced.has(hook.bot_id)) continue;
      queue.enqueue(hook.bot_id, signal => dispatchWebhook(hook, event, signal));
    }
  }
  async function botsIn(channel) {
    const result = await pool.query(`SELECT b.id, b.account_id, b.slug, b.display_name, b.enabled, b.template_key, b.template_config,
        b.ai_provider, b.ai_base_url, b.ai_model, b.ai_system_prompt, b.ai_temperature, b.ai_max_tokens,
        b.ai_daily_messages, b.ai_daily_spend_cents, b.allow_platform_keys, i.permissions, i.nsfw_ok, i.channel
      FROM chat_bot_installs i JOIN chat_bots b ON b.id = i.bot_id
      WHERE i.channel = $1 AND i.status = 'active' AND b.enabled = true AND b.admin_disabled_at IS NULL
        AND EXISTS (
          SELECT 1 FROM chat_bot_tokens t
          WHERE t.bot_id = b.id AND t.revoked_at IS NULL
        )`, [channel]);
    return result.rows;
  }
  async function replyAs(botRow, channel, body) {
    const bot = { id: botRow.id, accountId: botRow.account_id, slug: botRow.slug, displayName: botRow.display_name, enabled: true };
    await postChannel({ bot, channel, body });
  }
  async function onChatMessage(message, context = {}) {
    const region = context.aiRegion || null;
    if (blocked() || !message || message.moderationStatus === 'hidden') return;
    const sender = String(message.steamId || '');
    if (!sender || message.user?.isBot === true || sender.startsWith('chatbot:')) return;
    const channel = message.recipientSteamId ? 'dm' : String(message.channel || 'general');
    if (channel === 'dm') {
      const recipient = String(message.recipientSteamId || '');
      if (!recipient.startsWith('chatbot:')) return;
      const row = (await pool.query(`SELECT id, account_id, slug, display_name, enabled, template_key, template_config,
          ai_provider, ai_base_url, ai_model, ai_system_prompt, ai_temperature, ai_max_tokens,
          ai_daily_messages, ai_daily_spend_cents, allow_platform_keys
        FROM chat_bots b WHERE b.account_id = $1 AND b.enabled = true AND b.admin_disabled_at IS NULL
          AND EXISTS (
            SELECT 1 FROM chat_bot_tokens t
            WHERE t.bot_id = b.id AND t.revoked_at IS NULL
          )`, [recipient])).rows[0];
      if (!row || silenced.has(row.id)) return;
      await pushGateway(row.id, { t: 'message_create', d: { id: message.id, channel: 'dm', authorId: sender, body: String(message.body || '').slice(0, 2000) } });
      const plan = planTemplate({
        template: row.template_key,
        config: row.template_config || {},
        message: { id: message.id, body: message.body, channel: 'dm', recipientIsBot: true, isBot: false },
        slug: row.slug,
        permissions: ['send_messages']
      });
      if (plan?.type === 'ai') {
        queue.enqueue(row.id, async signal => {
          try {
            const bot = { id: row.id, accountId: row.account_id, slug: row.slug, displayName: row.display_name, enabled: true };
            let reply;
            try {
              reply = (await runModel(row, plan.prompt, signal, region)).reply;
            } catch (error) {
              if (error.code !== 'REGION_BLOCKED') throw error;
              reply = REGION_MESSAGE;
            }
            if (signal?.aborted || silenced.has(row.id) || !reply) return;
            await deps.bots.send({ bot, recipientAccountId: sender, body: reply, channel: 'dm' });
          } catch { /* quiet when the model or the consent check refuses */ }
        });
      }
      return;
    }
    const event = { t: 'message_create', d: { id: message.id, channel, authorId: sender, body: String(message.body || '').slice(0, 2000) } };
    await fanout(channel, event, 'message_create');
    const command = commandOf(message.body);
    if (command) {
      await fanout(channel, { t: 'command', d: { name: command.name, channel, actorId: sender, messageId: message.id, options: command.rest } }, 'command');
    }
    const installed = await botsIn(channel);
    for (const bot of installed) {
      if (silenced.has(bot.id)) continue;
      const plan = planTemplate({
        template: bot.template_key,
        config: bot.template_config || {},
        message: { id: message.id, body: message.body, channel, isBot: false },
        slug: bot.slug,
        permissions: bot.permissions || []
      });
      if (!plan) continue;
      queue.enqueue(bot.id, async signal => {
        if (signal?.aborted || silenced.has(bot.id)) return;
        try {
          const actor = { id: bot.id, accountId: bot.account_id, slug: bot.slug, enabled: true };
          if (plan.type === 'delete') await removeMessage({ bot: actor, channel, messageId: plan.messageId, internal: true });
          else if (plan.type === 'reply') await replyAs(bot, channel, plan.body);
          else if (plan.type === 'remind') {
            await pool.query('INSERT INTO chat_bot_reminders (bot_id, channel, body, due_at) VALUES ($1, $2, $3, NOW() + ($4::bigint * INTERVAL \'1 millisecond\'))',
              [bot.id, channel, plan.body, plan.delayMs]);
            await replyAs(bot, channel, 'Noted.');
          } else if (plan.type === 'ai') {
            let result;
            try {
              result = await runModel(bot, plan.prompt, signal, region);
            } catch (error) {
              // Tell only the sender. A room reply would show everyone where they are.
              if (error.code === 'REGION_BLOCKED') regionNotice(bot, sender, channel);
              return;
            }
            if (signal?.aborted || silenced.has(bot.id) || !result.reply) return;
            await replyAs(bot, channel, result.reply);
          }
        } catch {
          // A template miss does not break the room.
        }
      });
    }
  }
  // One notice per bot, person and room every 10 minutes. The map keeps
  // insertion order, so the oldest entries come first when it is trimmed.
  const regionNoticeAt = new Map();
  const REGION_NOTICE_MS = 600_000;
  const REGION_NOTICE_MAX = 5000;
  function trimRegionNotices(at) {
    for (const [key, seen] of regionNoticeAt) {
      if (seen > at - REGION_NOTICE_MS && regionNoticeAt.size < REGION_NOTICE_MAX) break;
      regionNoticeAt.delete(key);
    }
  }
  function regionNotice(bot, accountId, channel) {
    if (typeof deps.notify !== 'function' || !accountId) return;
    const key = `${bot.id}:${accountId}:${channel}`;
    const at = now();
    if (regionNoticeAt.get(key) > at - REGION_NOTICE_MS) return;
    regionNoticeAt.delete(key);
    trimRegionNotices(at);
    regionNoticeAt.set(key, at);
    deps.notify(accountId, { channel, bot: bot.slug, message: `${bot.display_name || bot.slug || 'This bot'}: ${REGION_MESSAGE}` });
  }
  async function onMember(accountId, channel) {
    if (blocked() || !accountId || !CHANNEL.test(String(channel || '')) || String(accountId).startsWith('chatbot:')) return;
    const room = String(channel);
    const installed = await botsIn(room);
    const hooks = await hooksFor(room, 'member_join');
    for (const bot of installed) {
      if (silenced.has(bot.id)) continue;
      const memberId = memberIdFor(bot.id, accountId, deps.env || process.env);
      if (!memberId) continue;
      const inserted = (await pool.query(`INSERT INTO chat_bot_members (bot_id, channel, account_id)
        VALUES ($1, $2, $3)
        ON CONFLICT DO NOTHING
        RETURNING bot_id`, [bot.id, room, accountId])).rows;
      if (!inserted.length) continue;
      const event = { t: 'member_join', d: { channel: room, memberId } };
      if ((bot.permissions || []).includes('read_messages')) await pushGateway(bot.id, event);
      for (const hook of hooks) {
        if (hook.bot_id !== bot.id || silenced.has(hook.bot_id)) continue;
        queue.enqueue(hook.bot_id, signal => dispatchWebhook(hook, event, signal));
      }
    }
    for (const bot of installed) {
      if (bot.template_key !== 'welcome' || !(bot.permissions || []).includes('send_messages')) continue;
      const inserted = (await pool.query(`INSERT INTO chat_bot_welcomes (bot_id, channel, account_id)
        VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING bot_id`, [bot.id, channel, accountId])).rows;
      if (!inserted.length) continue;
      try { await replyAs(bot, channel, welcomeText(bot.template_config || {})); } catch { /* room rules still apply */ }
    }
  }
  async function onReaction(reaction) {
    if (blocked() || !reaction || !CHANNEL.test(String(reaction.channel || ''))) return;
    await fanout(reaction.channel, {
      t: 'reaction_add',
      d: { channel: reaction.channel, messageId: Number(reaction.messageId), emoji: String(reaction.emoji || ''), actorId: reaction.actorId }
    }, 'reaction_add');
  }
  function socketIp(ws, req) {
    // Railway documents X-Real-IP as the client address. X-Forwarded-For is not a
    // per-client key: its rightmost hop can be a shared proxy, such as Cloudflare
    // in front of Railway. A caller on the private network (*.railway.internal)
    // can set X-Real-IP.
    const header = req?.headers?.['x-real-ip'];
    const raw = Array.isArray(header) ? header[header.length - 1] : header;
    const real = String(raw || '').trim().replace(/^::ffff:/, '');
    const fallback = req?.socket?.remoteAddress || req?.connection?.remoteAddress || ws?._socket?.remoteAddress || '';
    return String(real || fallback || 'unknown').replace(/^::ffff:/, '').slice(0, 80);
  }
  function handleGateway(ws, req) {
    if (blocked()) { ws.close(1008, 'Gateway unavailable'); return; }
    const ip = socketIp(ws, req);
    if (!limiter.allow(`gateway:${ip}`, 'handshake')) {
      ws.close(1008, 'Slow down.');
      return;
    }
    let identified = false;
    let identifying = false;
    const timer = setTimeout(() => { if (!identified) ws.close(1008, 'Identify first.'); }, 10_000);
    timer.unref?.();
    ws.on('message', async raw => {
      let data;
      try { data = JSON.parse(String(raw || '')); } catch { return; }
      if (!data || data.type !== 'identify' || identified || identifying) return;
      identifying = true;
      const token = tokenFromHeader(`Bot ${String(data.token || '')}`) || tokenFromHeader(String(data.token || ''));
      let bot = null;
      try {
        bot = token ? await deps.bots.authenticate(token, 'inbox') : null;
      } catch {
        identifying = false;
        return;
      }
      if (!bot || silenced.has(bot.id) || bot.enabled === false) { ws.close(1008, 'Bot token required.'); return; }
      let botCount = 0;
      let ipCount = 0;
      for (const socket of gateways) {
        if (socket.bot?.id === bot.id) botCount += 1;
        if (socket.ip === ip) ipCount += 1;
      }
      if (botCount >= maxSocketsPerBot || ipCount >= maxSocketsPerIp) {
        ws.close(1008, 'Too many gateway sockets.');
        return;
      }
      identified = true;
      ws.bot = bot;
      ws.tokenId = bot.tokenId || null;
      ws.ip = ip;
      gateways.add(ws);
      clearTimeout(timer);
      try { ws.send(JSON.stringify({ t: 'ready', d: { id: bot.id, slug: bot.slug } })); } catch { /* closed */ }
    });
    ws.on('close', () => gateways.delete(ws));
  }
  async function purgeStatements(db) {
    await db.query(`DELETE FROM chat_bot_counters WHERE window_start < NOW() - INTERVAL '2 days'`);
    await db.query(SWEEP_CLAIMS_SQL);
    await db.query(`DELETE FROM chat_bot_ai_claims WHERE created_at < NOW() - INTERVAL '2 days'`);
  }
  async function purgeCounters() {
    if (deps.live !== false) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, Math.floor(Math.random() * 5000));
        timer.unref?.();
      });
    }
    if (typeof pool.connect !== 'function') {
      await purgeStatements(pool);
      return;
    }
    const client = await pool.connect();
    let held = false;
    try {
      const lock = await client.query(`SELECT pg_try_advisory_lock(hashtext('omerta_bot_counter_purge')) AS ok`);
      if (lock.rows.length && lock.rows[0].ok !== true) return;
      held = Boolean(lock.rows.length && lock.rows[0].ok === true);
      await purgeStatements(client);
    } finally {
      if (held) await client.query(`SELECT pg_advisory_unlock(hashtext('omerta_bot_counter_purge'))`).catch(() => {});
      client.release?.();
    }
  }
  async function sweepReminders() {
    if (blocked()) return;
    await purgeCounters();
    const due = (await pool.query(`UPDATE chat_bot_reminders SET fired_at = NOW()
      WHERE id IN (SELECT id FROM chat_bot_reminders WHERE fired_at IS NULL AND due_at <= NOW() ORDER BY due_at LIMIT 20)
      RETURNING id, bot_id, channel, body`)).rows;
    for (const row of due) {
      const bot = (await pool.query(`SELECT id, account_id, slug, display_name, enabled FROM chat_bots WHERE id = $1 AND enabled = true AND admin_disabled_at IS NULL`, [row.bot_id])).rows[0];
      if (!bot) continue;
      try { await replyAs(bot, row.channel, row.body); } catch { /* grant may have been kicked */ }
    }
  }
  async function allowDm({ actorId, slug, allowed }) {
    assertLive();
    const bot = await deps.bots.bySlug(slug);
    if (!bot || bot.accountId === actorId) throw fail(404, 'Unknown bot.');
    if (allowed === false) {
      await pool.query('DELETE FROM chat_bot_dm_allows WHERE bot_account_id = $1 AND user_account_id = $2', [bot.accountId, actorId]);
      return { allowed: false };
    }
    await pool.query(`INSERT INTO chat_bot_dm_allows (bot_account_id, user_account_id)
      VALUES ($1, $2) ON CONFLICT DO NOTHING`, [bot.accountId, actorId]);
    return { allowed: true };
  }
  async function listenCuts() {
    if (deps.listen === false || blocked() || typeof pool.connect !== 'function') return;
    const env = deps.env || process.env;
    if (blocksBotListen(env)) {
      console.error('omerta_bot_cut: transaction pooler port 6543 cannot LISTEN; use the session pooler or a direct connection');
      return;
    }
    const floor = Math.max(1, Number(deps.listenBackoffMs) || 1000);
    let delay = floor;
    const connect = async () => {
      let client;
      let closed = false;
      let beat;
      const again = err => {
        if (closed) return;
        closed = true;
        if (beat) clearInterval(beat);
        const error = err instanceof Error ? err : new Error('bot listen closed');
        try { client?.release?.(error); } catch { /* already released */ }
        const wait = delay;
        delay = Math.min(delay * 2, 60_000);
        const timer = setTimeout(connect, wait);
        timer.unref?.();
      };
      try {
        client = await pool.connect();
        client.on('error', again);
        await client.query('LISTEN omerta_bot_cut');
        delay = floor;
        await resyncSockets();
        const keepaliveMs = Math.max(1000, Number(deps.keepaliveMs) || 30_000);
        beat = setInterval(() => {
          client.query('SELECT 1').catch(error => again(error));
        }, keepaliveMs);
        beat.unref?.();
        client.on('notification', message => {
          if (message.channel === 'omerta_bot_cut') applyTokenNotice(message.payload);
        });
      } catch (error) {
        again(error);
      }
    };
    connect();
  }
  function register(app, { requireUser, rateLimit = () => true } = {}) {
    if (blocked() || !app) return;
    const sendJson = (res, status, body) => {
      res.setHeader?.('Cache-Control', 'no-store');
      res.status(status).json(body);
    };
    const failJson = (res, error) => sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'Bot request failed.' });
    const page = file => (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      res.sendFile(path.join(deps.staticDir, file));
    };
    const managed = handler => async (req, res) => {
      if (!rateLimit(`developers-manage:${req.steamId || 'desk'}`, 60 * 1000, 30)) {
        sendJson(res, 429, { error: 'Slow down a little.' });
        return;
      }
      await handler(req, res);
    };
    app.get(['/developers', '/developers/', '/developers/invite/:code'], page('index.html'));
    app.get(['/developers/room', '/developers/room/'], page('room.html'));
    app.get('/developers/app.js', page('app.js'));
    app.get('/developers/room.js', page('room.js'));
    app.get('/developers/style.css', page('style.css'));
    app.get('/developers/mark.svg', (req, res) => {
      res.type('image/svg+xml');
      res.send('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#c9402e"/></svg>');
    });

    app.get('/api/developers/bots', requireUser, async (req, res) => {
      try { sendJson(res, 200, await listApplications(req.steamId)); }
      catch (error) { failJson(res, error); }
    });
    app.post('/api/developers/bots', requireUser, async (req, res) => {
      try {
        if (!rateLimit(`developers:${req.steamId}`, 60 * 1000, 10)) return sendJson(res, 429, { error: 'Slow down a little.' });
        sendJson(res, 201, await createApplication({
          actorId: req.steamId,
          slug: req.body?.slug,
          displayName: req.body?.displayName || req.body?.display_name,
          description: req.body?.description,
          avatarGlyph: req.body?.avatarGlyph || req.body?.avatar_glyph
        }));
      } catch (error) { failJson(res, error); }
    });
    app.patch('/api/developers/bots/:id', requireUser, managed(async (req, res) => {
      try {
        sendJson(res, 200, await updateApplication({ actorId: req.steamId, botId: req.params.id, patch: req.body || {}, reason: req.body?.reason }));
      } catch (error) { failJson(res, error); }
    }));
    app.delete('/api/developers/bots/:id', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await deleteApplication({ actorId: req.steamId, botId: req.params.id, reason: req.body?.reason })); }
      catch (error) { failJson(res, error); }
    }));
    app.post('/api/developers/bots/:id/enabled', requireUser, managed(async (req, res) => {
      try {
        sendJson(res, 200, await setEnabled({
          actorId: req.steamId,
          botId: req.params.id,
          enabled: req.body?.enabled === true,
          reason: req.body?.reason
        }));
      } catch (error) { failJson(res, error); }
    }));
    app.post('/api/developers/bots/:id/token', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await issueToken({ actorId: req.steamId, botId: req.params.id, reason: req.body?.reason })); }
      catch (error) { failJson(res, error); }
    }));
    app.post('/api/developers/bots/:id/revoke', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await revokeToken({ actorId: req.steamId, botId: req.params.id, reason: req.body?.reason })); }
      catch (error) { failJson(res, error); }
    }));
    app.post('/api/developers/bots/:id/invites', requireUser, managed(async (req, res) => {
      try { sendJson(res, 201, await createInvite({ actorId: req.steamId, botId: req.params.id, permissions: req.body?.permissions, reason: req.body?.reason })); }
      catch (error) { failJson(res, error); }
    }));
    app.get('/api/developers/invites/:code', requireUser, async (req, res) => {
      try { sendJson(res, 200, { invite: await readInvite(req.params.code) }); }
      catch (error) { failJson(res, error); }
    });
    app.post('/api/developers/invites/:code/approve', requireUser, managed(async (req, res) => {
      try {
        sendJson(res, 200, await approveInvite({
          actorId: req.steamId,
          code: req.params.code,
          channel: req.body?.channel,
          permissions: req.body?.permissions
        }));
      } catch (error) { failJson(res, error); }
    }));
    app.post('/api/developers/rooms/:channel/bots/:botId/kick', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await kick({ actorId: req.steamId, channel: req.params.channel, botId: req.params.botId, reason: req.body?.reason })); }
      catch (error) { failJson(res, error); }
    }));
    app.put('/api/developers/bots/:id/template', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await setTemplate({ actorId: req.steamId, botId: req.params.id, template: req.body?.template, config: req.body?.config, reason: req.body?.reason })); }
      catch (error) { failJson(res, error); }
    }));
    app.put('/api/developers/bots/:id/ai', requireUser, managed(async (req, res) => {
      try {
        sendJson(res, 200, await saveKey({
          actorId: req.steamId,
          botId: req.params.id,
          provider: req.body?.provider,
          apiKey: req.body?.apiKey || req.body?.api_key,
          baseUrl: req.body?.baseUrl || req.body?.base_url,
          model: req.body?.model,
          systemPrompt: req.body?.systemPrompt || req.body?.system_prompt,
          temperature: req.body?.temperature,
          maxTokens: req.body?.maxTokens || req.body?.max_tokens,
          dailyMessages: req.body?.dailyMessages ?? req.body?.daily_messages,
          dailySpendCents: req.body?.dailySpendCents ?? req.body?.daily_spend_cents,
          reason: req.body?.reason
        }));
      } catch (error) { failJson(res, error); }
    }));
    app.delete('/api/developers/bots/:id/ai', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await deleteKey({ actorId: req.steamId, botId: req.params.id, reason: req.body?.reason })); }
      catch (error) { failJson(res, error); }
    }));
    app.post('/api/developers/bots/:id/ai/test', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await testModel({ actorId: req.steamId, botId: req.params.id, prompt: req.body?.prompt, reason: req.body?.reason, region: regionFor(req, deps.env || process.env) })); }
      catch (error) { failJson(res, error); }
    }));
    app.get('/api/developers/bots/:id/webhook', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await readWebhook({ actorId: req.steamId, botId: req.params.id, reason: req.query?.reason })); }
      catch (error) { failJson(res, error); }
    }));
    app.put('/api/developers/bots/:id/webhook', requireUser, managed(async (req, res) => {
      try {
        sendJson(res, 200, await setWebhook({
          actorId: req.steamId,
          botId: req.params.id,
          url: req.body?.url,
          events: req.body?.events,
          reason: req.body?.reason
        }));
      } catch (error) { failJson(res, error); }
    }));
    app.delete('/api/developers/bots/:id/webhook', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await clearWebhook({ actorId: req.steamId, botId: req.params.id, reason: req.body?.reason })); }
      catch (error) { failJson(res, error); }
    }));
    app.post('/api/developers/bots/:id/webhook/confirm', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await confirmWebhook({ actorId: req.steamId, botId: req.params.id, reason: req.body?.reason })); }
      catch (error) { failJson(res, error); }
    }));
    app.post('/api/admin/chat/bots/:id/platform-keys', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await setPlatformKeys({ actorId: req.steamId, botId: req.params.id, enabled: req.body?.enabled === true })); }
      catch (error) { failJson(res, error); }
    }));
    app.post('/api/chat/bots/:slug/dm-allow', requireUser, managed(async (req, res) => {
      try { sendJson(res, 200, await allowDm({ actorId: req.steamId, slug: req.params.slug, allowed: req.body?.allowed !== false })); }
      catch (error) { failJson(res, error); }
    }));
    app.get('/api/developers/directory', async (req, res) => {
      try {
        assertLive();
        const result = await pool.query(`SELECT slug, display_name, description, avatar_glyph FROM chat_bots
          WHERE visibility = 'public' AND enabled = true ORDER BY display_name LIMIT 50`);
        sendJson(res, 200, { bots: result.rows.map(row => ({ slug: row.slug, displayName: row.display_name, description: row.description || '', avatarGlyph: row.avatar_glyph || '' })) });
      } catch (error) { failJson(res, error); }
    });

    async function withBot(req, res, scope, work) {
      try {
        const bot = await authenticate(req, scope);
        if (!bot) return sendJson(res, 401, { error: 'Bot token required.' });
        const declared = Number(req.headers?.['content-length'] || req.rawBody?.length || 0);
        const measured = req.body && typeof req.body === 'object' ? JSON.stringify(req.body).length : 0;
        if (declared > 8000 || measured > 8000) return sendJson(res, 413, { error: 'Payload is too large.' });
        await work(bot);
      } catch (error) { failJson(res, error); }
    }
    app.post('/api/bots/v1/channels/:channel/messages', (req, res) => withBot(req, res, 'send', async bot => {
      const posted = await postChannel({ bot, channel: req.params.channel, body: req.body?.body });
      sendJson(res, 201, { id: posted?.id || null });
    }));
    app.post('/api/bots/v1/dms', (req, res) => withBot(req, res, 'send', async bot => {
      const posted = await postDirect({ bot, recipientAccountId: req.body?.recipientAccountId || req.body?.recipient_account_id, body: req.body?.body });
      sendJson(res, 201, { id: posted?.id || null });
    }));
    app.patch('/api/bots/v1/channels/:channel/messages/:id', (req, res) => withBot(req, res, 'edit_own', async bot => {
      const updated = await editMessage({ bot, channel: req.params.channel, messageId: req.params.id, body: req.body?.body });
      sendJson(res, 200, { id: updated?.id || Number(req.params.id) });
    }));
    app.delete('/api/bots/v1/channels/:channel/messages/:id', (req, res) => withBot(req, res, null, async bot => {
      const removed = await removeMessage({ bot, channel: req.params.channel, messageId: req.params.id });
      sendJson(res, 200, { id: removed?.id || Number(req.params.id) });
    }));
    app.put('/api/bots/v1/channels/:channel/messages/:id/reactions/:name', (req, res) => withBot(req, res, 'send', async bot => {
      sendJson(res, 200, await react({ bot, channel: req.params.channel, messageId: req.params.id, name: req.params.name }));
    }));
    app.get('/api/bots/v1/channels/:channel/messages', (req, res) => withBot(req, res, 'inbox', async bot => {
      sendJson(res, 200, { messages: await history({ bot, channel: req.params.channel, before: req.query?.before, limit: req.query?.limit }) });
    }));
    app.put('/api/bots/v1/commands', (req, res) => withBot(req, res, 'send', async bot => {
      sendJson(res, 200, { commands: await registerCommands({ bot, commands: req.body?.commands }) });
    }));
    app.put('/api/bots/v1/webhook', (req, res) => {
      sendJson(res, 403, { error: 'Webhook changes belong on the desk.' });
    });
  }

  if (deps.live !== false) {
    const timer = setInterval(() => { sweepReminders().catch(() => {}); }, 15_000);
    timer.unref?.();
    const watch = setInterval(() => { resyncSockets().catch(() => {}); }, 60_000);
    watch.unref?.();
    listenCuts();
  }

  return {
    register, createApplication, listApplications, updateApplication, issueToken, revokeToken, approveInvite, kick,
    saveKey, deleteKey, deleteApplication, setEnabled, testModel, postChannel, history, setWebhook, readWebhook, clearWebhook, confirmWebhook,
    onChatMessage, onMember, onReaction, handleGateway, dmAllowed, allowDm, sweepReminders, setPlatformKeys, publicBot,
    cutOff, canAdminBots, applyTokenNotice, resyncSockets
  };
}

module.exports = {
  createBotDeveloper, tokenFromHeader, grantAllows, permissionsOf, PERMISSIONS, TOKEN_SCOPES, ISSUED_SCOPES, TEMPLATES,
  hashToken, estimateCents, memberIdFor, blocksBotListen
};
