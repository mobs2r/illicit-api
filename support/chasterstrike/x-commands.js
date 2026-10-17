'use strict';
const { id } = require('./x-client');
const { parseBotCommand } = require('../../services/cs2-demo-resolver/command-parse');

const OPEN = new Set(['help', 'links', 'ping']);
const UNLINKED = '76561198000000000';
const LINK = 'Link X in Omerta to the Steam account used by Chaster-Strike, then try again. https://omerta.chat/?settings=connections&provider=x';
const PRIVATE_ACK = 'Sent in a DM so the details stay private.';
const DM_BLOCKED = 'I can only answer that in a DM. Follow @ChasterStrike and allow messages, or send the command privately.';
const GENERIC = 'Your command could not be verified right now. Please retry shortly or open the extension.';
const CARD_FAIL = 'The playercard could not upload. Please try the command again shortly.';
const CARD_CAPTION = 'Chaster-Strike playercard';
const FEEDBACK_PUBLIC = 'Send !feedback as a direct message so it stays private.';
const FEEDBACK_USAGE = 'Use !feedback <message> (1–800 characters). Sent to the devs with your linked Steam profile.';
const FEEDBACK_WAIT = 'Please wait before sending more feedback (5 minutes between messages; 5 per day).';
const FEEDBACK_BUSY = 'Feedback is busy. Please try again later.';
const FEEDBACK_OK = 'Feedback sent to the devs. Thank you!';
const STEAM_ID = /^7656119\d{10}$/;

function posts(text, limit) {
  const clean = String(text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (!clean) return [];
  const parts = [];
  let rest = clean;
  while (rest && parts.length < 6) {
    if (rest.length <= limit) { parts.push(rest); break; }
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < Math.floor(limit / 2)) cut = rest.lastIndexOf(' ', limit);
    if (cut < Math.floor(limit / 2)) cut = limit;
    const part = rest.slice(0, cut).trim();
    if (part) parts.push(part);
    rest = rest.slice(cut).trim();
  }
  if (rest && parts.length === 6) parts[5] = `${parts[5].slice(0, Math.max(0, limit - 24))}\nDM !help for the rest.`.trim().slice(0, limit);
  return parts;
}
function commandText(text) {
  return String(text || '').replace(/@chasterstrike\b/gi, ' ').trim();
}
function cleanFeedback(value) {
  return String(value || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
}
function normalize(kind, row) {
  const user = kind === 'dm' ? row?.sender_id : row?.author_id;
  const at = Date.parse(row?.created_at || '');
  if (!id(row?.id) || !id(user) || typeof row?.text !== 'string' || !Number.isFinite(at)) return null;
  if (kind === 'dm' && row.event_type && row.event_type !== 'MessageCreate') return null;
  return { id: row.id, user, text: row.text, at, kind };
}

function createXCommands(deps) {
  const { pool, bot } = deps;
  const now = () => deps.now?.() || Date.now();
  const limits = new Map();
  let running = false, nextAt = 0;

  function backoff(error) {
    const reason = error?.reason;
    const wait = reason === 'rate_limited' ? 15 * 60 * 1000
      : ['api_access_required', 'permission_denied', 'authorization_required', 'not_connected', 'not_configured', 'wrong_bot_account'].includes(reason) ? 30 * 60 * 1000
      : 60 * 1000;
    nextAt = now() + wait;
    console.warn(`X command poll deferred (${reason || 'unavailable'}).`);
  }
  function allowed(user, at) {
    const recent = (limits.get(user) || []).filter(time => at - time < 60000);
    if (recent.length >= 6) { limits.set(user, recent); return false; }
    limits.set(user, [...recent, at]);
    if (limits.size > 10000) limits.clear();
    return true;
  }
  async function steamFor(xUserId) {
    const rows = (await pool.query(`SELECT i.account_id FROM auth_identities i
      JOIN players p ON p.steam_id=i.account_id
      WHERE i.provider='x' AND i.provider_user_id=$1 AND p.deleted_at IS NULL AND p.banned_at IS NULL
      LIMIT 2`, [xUserId])).rows;
    if (rows.length !== 1) return null;
    const account = String(rows[0].account_id || '');
    if (STEAM_ID.test(account)) return account;
    const linked = (await pool.query(`SELECT provider_user_id FROM auth_identities
      WHERE account_id=$1 AND provider='steam' AND provider_user_id ~ '^7656119[0-9]{10}$'
      ORDER BY last_login_at DESC NULLS LAST LIMIT 1`, [account])).rows[0];
    return linked?.provider_user_id || null;
  }
  async function cardImage(imageUrl) {
    const token = String(imageUrl || '').match(/\/cards\/([a-f0-9]{64})\.png$/)?.[1];
    if (!token) return null;
    const data = await deps.cards.dataFor(token);
    if (!data) return null;
    const image = await deps.render(data);
    return Buffer.isBuffer(image) && image.length > 0 && image.length <= 4000000 ? image : null;
  }
  async function acceptFeedback(event, raw) {
    const text = cleanFeedback(raw);
    if (!text || text.length > 800) return FEEDBACK_USAGE;
    const counts = (await pool.query(`SELECT
      (SELECT COUNT(*)::int FROM chasterstrike_x_feedback WHERE x_user_id=$1 AND created_at>NOW()-INTERVAL '1 day') AS day,
      (SELECT COUNT(*)::int FROM chasterstrike_x_feedback WHERE x_user_id=$1 AND created_at>NOW()-INTERVAL '5 minutes') AS recent,
      (SELECT COUNT(*)::int FROM chasterstrike_x_feedback WHERE created_at>NOW()-INTERVAL '10 minutes') AS burst`, [event.user])).rows[0] || {};
    if (Number(counts.burst) >= 25) return FEEDBACK_BUSY;
    if (Number(counts.recent) > 0 || Number(counts.day) >= 5) return FEEDBACK_WAIT;
    const steamId = await steamFor(event.user);
    await pool.query('INSERT INTO chasterstrike_x_feedback(x_user_id,steam_id,message) VALUES($1,$2,$3)', [event.user, steamId, text]);
    const operator = id(String(deps.feedbackUserId || '').trim()) ? String(deps.feedbackUserId).trim() : '';
    if (operator && operator !== event.user) {
      const steam = steamId ? `https://steamcommunity.com/profiles/${steamId}` : 'Steam not linked';
      await bot.sendText('dm', operator, `Feedback from X user ${event.user}\n${steam}\n\n${text}`.slice(0, 10000)).catch(() => {});
    }
    return FEEDBACK_OK;
  }
  async function reply(event, body) {
    const direct = event.kind === 'dm' || !body.private;
    if (direct && body.image) {
      const send = await bot.prepare('dm', event.user, body.image, body.caption || CARD_CAPTION);
      await send();
      return;
    }
    if (direct) {
      const limit = event.kind === 'dm' ? 10000 : 280;
      let replyTo = event.id;
      for (const part of posts(body.text, limit)) {
        if (event.kind === 'dm') await bot.sendText('dm', event.user, part);
        else replyTo = await bot.sendText('reply', event.user, part, replyTo);
      }
      return;
    }
    let delivered = false;
    try {
      if (body.image) {
        const send = await bot.prepare('dm', event.user, body.image, body.caption || CARD_CAPTION);
        await send();
      } else {
        for (const part of posts(body.text, 10000)) await bot.sendText('dm', event.user, part);
      }
      delivered = true;
      await bot.sendText('reply', event.user, PRIVATE_ACK, event.id);
    } catch (error) {
      if (delivered) return;
      if (['permission_denied', 'authorization_required'].includes(error.reason)) {
        await bot.sendText('reply', event.user, DM_BLOCKED, event.id);
        return;
      }
      throw error;
    }
  }
  async function handle(event, botId) {
    const at = now();
    if (event.user === botId || at - event.at > 300000 || event.at > at + 30000) return;
    const parsed = parseBotCommand(commandText(event.text));
    if (!parsed || !allowed(event.user, at)) return;
    const command = parsed.kind === 'feedback' ? 'feedback' : parsed.command;
    const claimed = (await pool.query(`INSERT INTO chasterstrike_x_inbound(event_id,channel,x_user_id,command)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING event_id`, [event.id, event.kind, event.user, command.slice(0, 120)])).rows;
    if (!claimed.length) return;
    try {
      let body;
      if (parsed.kind === 'feedback') body = { text: event.kind === 'mention' ? FEEDBACK_PUBLIC : await acceptFeedback(event, parsed.text) };
      else {
        const open = OPEN.has(parsed.command);
        const steamId = await steamFor(event.user);
        if (!steamId && !open) body = { text: LINK };
        else {
          let answer = GENERIC;
          try { answer = await deps.commands.answer(parsed.command, steamId || UNLINKED, deps.commands.resolverReady?.() === true); }
          catch { answer = GENERIC; }
          if (answer && typeof answer === 'object' && typeof answer.imageUrl === 'string') {
            const image = await cardImage(answer.imageUrl).catch(() => null);
            body = image ? { image, caption: CARD_CAPTION, private: true } : { text: CARD_FAIL, private: true };
          } else body = { text: typeof answer === 'string' && answer.trim() ? answer : GENERIC, private: !open };
        }
      }
      if (body.text && /https:\/\/illicit\.up\.railway\.app\/api\/chasterstrike\/cards\//.test(body.text)) body = { text: CARD_FAIL, private: true };
      await reply(event, body);
      await pool.query("UPDATE chasterstrike_x_inbound SET status='sent' WHERE event_id=$1", [event.id]);
    } catch (error) {
      await pool.query("UPDATE chasterstrike_x_inbound SET status='rejected' WHERE event_id=$1", [event.id]).catch(() => {});
      throw error;
    }
  }
  async function poll(kind) {
    const since = (await pool.query('SELECT since_id FROM chasterstrike_x_cursors WHERE channel=$1', [kind])).rows[0]?.since_id;
    const page = await bot.readInbox(kind, id(since) ? since : undefined);
    const events = (Array.isArray(page.data) ? page.data : []).map(row => normalize(kind, row)).filter(Boolean)
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    let halted = false;
    for (const event of events) {
      try { await handle(event, page.botId); }
      catch (error) { backoff(error); halted = true; break; }
    }
    const newest = page.meta?.newest_id;
    if (!halted && id(newest)) {
      await pool.query(`INSERT INTO chasterstrike_x_cursors(channel,since_id) VALUES($1,$2)
        ON CONFLICT(channel) DO UPDATE SET since_id=EXCLUDED.since_id,updated_at=NOW()`, [kind, newest]);
    }
  }
  async function tick() {
    if (running || !deps.enabled() || now() < nextAt) return;
    running = true;
    try {
      await deps.ensureSchema();
      if (!(await bot.status()).connected) return;
      for (const kind of ['dm', 'mention']) {
        try { await poll(kind); }
        catch (error) { backoff(error); return; }
        if (now() < nextAt) return;
      }
    } finally { running = false; }
  }
  return { tick, posts, commandText };
}
module.exports = { createXCommands, posts, commandText, LINK, PRIVATE_ACK, DM_BLOCKED, FEEDBACK_PUBLIC, FEEDBACK_OK };
