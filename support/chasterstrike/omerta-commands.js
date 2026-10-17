'use strict';

const { parseBotCommand } = require('../../services/cs2-demo-resolver/command-parse');
const { createCommandGuard } = require('../../services/cs2-demo-resolver/command-guard');

const OPEN = new Set(['help', 'links', 'ping']);
const UNLINKED = '76561198000000000';
const STEAM_ID = /^7656119\d{10}$/;
const STEAM_LINK = 'Connect Steam in Chaster-Strike on the same account, then try again.';
const ACCOUNT = 'This account cannot use commands.';
const NEUTRAL = 'This bot replies only to accounts with a verified 18+ record.';
const PRIVATE_ACK = 'Sent in a DM so the details stay private.';
const DM_BLOCKED = 'I can only answer that in a DM. Open a private message with the bot first.';
const GENERIC = 'Your command could not be verified right now. Please retry shortly or open the extension.';
const CARD_FAIL = 'The playercard could not be posted in chat. Open the extension to view it.';
const FEEDBACK_PUBLIC = 'Send !feedback in a DM so it stays private.';
const FEEDBACK_USAGE = 'Use !feedback <message> (1–800 characters). Sent to the devs with your linked Steam profile.';
const FEEDBACK_WAIT = 'Please wait before sending more feedback (5 minutes between messages; 5 per day).';
const FEEDBACK_BUSY = 'Feedback is busy. Please try again later.';
const FEEDBACK_OK = 'Feedback sent to the devs. Thank you!';

function withoutLinks(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\bwww\.\S+/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
function commandText(text, slug) {
  const name = String(slug || 'chasterstrike').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(text || '').replace(new RegExp(`@${name}\\b`, 'gi'), ' ').trim();
}
function cleanFeedback(value) {
  return String(value || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
}
function parts(text) {
  const clean = withoutLinks(text);
  if (!clean) return [];
  const limit = 2000;
  const out = [];
  let rest = clean;
  while (rest && out.length < 4) {
    if (rest.length <= limit) { out.push(rest); break; }
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < Math.floor(limit / 2)) cut = rest.lastIndexOf(' ', limit);
    if (cut < Math.floor(limit / 2)) cut = limit;
    const part = rest.slice(0, cut).trim();
    if (part) out.push(part);
    rest = rest.slice(Math.max(cut, 1)).trim();
  }
  if (rest && out.length === 4) out[3] = `${out[3].slice(0, limit - 28)}\nDM !help for the rest.`.trim().slice(0, limit);
  return out;
}
function freshStamp(value, now) {
  const at = value instanceof Date ? value.getTime() : Date.parse(value || '');
  if (!Number.isFinite(at)) return false;
  const age = now - at;
  return age < 90000 && age > -30000;
}

function createOmertaCommands(deps) {
  const pool = deps.pool;
  const now = () => deps.now?.() || Date.now();
  const guard = createCommandGuard({ now, log: deps.abuseLog, limits: deps.abuseLimits, overrides: deps.abuseOverrides });
  let running = false;
  const atlantis = () => deps.product?.() === 'atlantis';

  async function readState() {
    const row = (await pool.query(`SELECT account_id, username, commands, health, last_tick_at, last_event_id
      FROM chasterstrike_omerta_bot WHERE bot = 'ChasterStrike'`)).rows[0];
    return {
      accountId: row?.account_id || null,
      username: row?.username || '',
      commands: row?.commands === 'enabled' ? 'enabled' : 'paused',
      health: ['ready', 'paused', 'offline', 'unavailable'].includes(row?.health) ? row.health : 'unavailable',
      lastTickAt: row?.last_tick_at || null,
      lastEventId: Number(row?.last_event_id) || 0
    };
  }
  async function writeState(state) {
    await pool.query(`INSERT INTO chasterstrike_omerta_bot (bot, account_id, username, commands, health, last_tick_at, last_event_id)
      VALUES ('ChasterStrike', $1, $2, $3, $4, NOW(), $5)
      ON CONFLICT (bot) DO UPDATE SET account_id = EXCLUDED.account_id, username = EXCLUDED.username,
        commands = EXCLUDED.commands, health = EXCLUDED.health, last_tick_at = NOW(),
        last_event_id = EXCLUDED.last_event_id, updated_at = NOW()`, [
      state.accountId, String(state.username || '').slice(0, 40), state.commands, state.health, state.lastEventId || 0
    ]);
  }
  async function identity(accountId) {
    const player = (await pool.query('SELECT banned_at, deleted_at FROM players WHERE steam_id = $1', [accountId])).rows[0];
    if (!player || player.banned_at || player.deleted_at) return { status: 'closed' };
    let adult = false;
    try { adult = await deps.adult?.(accountId) === true; } catch { adult = false; }
    if (!adult) return { status: 'minor' };
    if (STEAM_ID.test(accountId)) return { status: 'ok', steamId: accountId };
    const linked = (await pool.query(`SELECT provider_user_id FROM auth_identities
      WHERE account_id = $1 AND provider = 'steam' AND provider_user_id ~ '^7656119[0-9]{10}$'
      ORDER BY last_login_at DESC NULLS LAST LIMIT 1`, [accountId])).rows[0];
    return linked?.provider_user_id ? { status: 'ok', steamId: linked.provider_user_id } : { status: 'nosteam' };
  }
  async function claim(event, command) {
    const id = String(event.messageId || '');
    if (!/^\d{1,20}$/.test(id)) return false;
    const rows = (await pool.query(`INSERT INTO chasterstrike_omerta_inbound (event_id, channel, account_id, command)
      VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING event_id`, [
      id, event.kind === 'dm' ? 'dm' : 'mention', event.actorAccountId, String(command || 'ignored').slice(0, 120)
    ])).rows;
    return rows.length > 0;
  }
  async function mark(event, status) {
    await pool.query('UPDATE chasterstrike_omerta_inbound SET status = $2 WHERE event_id = $1', [String(event.messageId), status]).catch(() => {});
  }
  async function acceptFeedback(event, raw) {
    const text = cleanFeedback(raw);
    if (!text || text.length > 800) return FEEDBACK_USAGE;
    const counts = (await pool.query(`SELECT
      (SELECT COUNT(*)::int FROM chasterstrike_omerta_feedback WHERE account_id = $1 AND created_at > NOW() - INTERVAL '1 day') AS day,
      (SELECT COUNT(*)::int FROM chasterstrike_omerta_feedback WHERE account_id = $1 AND created_at > NOW() - INTERVAL '5 minutes') AS recent,
      (SELECT COUNT(*)::int FROM chasterstrike_omerta_feedback WHERE created_at > NOW() - INTERVAL '10 minutes') AS burst`, [event.actorAccountId])).rows[0] || {};
    if (Number(counts.burst) >= 25) return FEEDBACK_BUSY;
    if (Number(counts.recent) > 0 || Number(counts.day) >= 5) return FEEDBACK_WAIT;
    const who = await identity(event.actorAccountId);
    const steamId = who.status === 'ok' ? who.steamId : null;
    await pool.query('INSERT INTO chasterstrike_omerta_feedback (account_id, steam_id, message) VALUES ($1, $2, $3)', [event.actorAccountId, steamId, text]);
    const operator = String(deps.feedbackAccountId || '').trim();
    if (operator && operator !== event.actorAccountId && await deps.bots.prompted(event.bot.accountId, operator)) {
      const note = withoutLinks(`Feedback from ${event.actorAccountId}\nSteam ${steamId || 'not linked'}\n\n${text}`).slice(0, 2000);
      if (note) await deps.bots.send({ bot: event.bot, recipientAccountId: operator, body: note, channel: 'dm' }).catch(() => {});
    }
    return FEEDBACK_OK;
  }
  async function deliver(event, body) {
    const text = withoutLinks(body.text) || 'That reply cannot include a link.';
    const chunks = parts(text);
    if (!chunks.length) return;
    const bot = event.bot;
    const direct = event.kind === 'dm' || !body.private;
    if (direct && event.kind !== 'mention') {
      for (const part of chunks) await deps.bots.send({ bot, recipientAccountId: event.actorAccountId, body: part, channel: 'dm' });
      return;
    }
    if (direct) {
      for (const part of chunks) await deps.bots.send({ bot, recipientAccountId: event.actorAccountId, body: part, channel: event.channel, mentionMessageId: event.messageId });
      return;
    }
    let delivered = false;
    try {
      for (const part of chunks) await deps.bots.send({ bot, recipientAccountId: event.actorAccountId, body: part, channel: 'dm' });
      delivered = true;
      await deps.bots.send({ bot, recipientAccountId: event.actorAccountId, body: PRIVATE_ACK, channel: event.channel, mentionMessageId: event.messageId });
    } catch (error) {
      if (delivered) return;
      if (error?.statusCode === 403) {
        await deps.bots.send({ bot, recipientAccountId: event.actorAccountId, body: DM_BLOCKED, channel: event.channel, mentionMessageId: event.messageId });
        return;
      }
      throw error;
    }
  }
  async function handle(bot, event) {
    if (atlantis() || deps.enabled?.() !== true) return;
    const at = now();
    event.bot = bot;
    if (!event?.actorAccountId || !Number.isInteger(Number(event.messageId))) return;
    if (!Number.isFinite(event.createdAt) || at - event.createdAt > 300000 || event.createdAt > at + 30000) {
      if (await claim(event, 'ignored')) await mark(event, 'rejected');
      return;
    }
    const text = commandText(event.body, bot.slug);
    const parsed = text ? parseBotCommand(text) : null;
    const commandKey = !parsed || parsed.kind === 'unknown' ? 'unknown' : parsed.kind === 'feedback' ? `feedback:${cleanFeedback(parsed.text).toLowerCase().slice(0, 80)}` : parsed.command;
    const stored = !parsed || parsed.kind === 'unknown' ? 'unknown' : parsed.kind === 'feedback' ? 'feedback' : parsed.command;
    if (!guard.consider(event.actorAccountId, commandKey, event.createdAt).allow) {
      if (await claim(event, stored)) await mark(event, 'sent');
      return;
    }
    if (!parsed || parsed.kind === 'unknown') {
      if (await claim(event, 'unknown')) await mark(event, 'sent');
      return;
    }
    const command = parsed.kind === 'feedback' ? 'feedback' : parsed.command;
    if (!(await claim(event, command))) return;
    try {
      const who = await identity(event.actorAccountId);
      let body;
      if (who.status === 'minor') body = { text: NEUTRAL, private: false };
      else if (parsed.kind === 'feedback') body = { text: event.kind === 'mention' ? FEEDBACK_PUBLIC : await acceptFeedback(event, parsed.text), private: false };
      else if (who.status === 'closed' && !OPEN.has(parsed.command)) body = { text: ACCOUNT, private: true };
      else if (who.status === 'nosteam' && !OPEN.has(parsed.command)) body = { text: STEAM_LINK, private: true };
      else {
        const steamId = who.status === 'ok' ? who.steamId : UNLINKED;
        let answer = GENERIC;
        try { answer = await deps.commands.answer(parsed.command, steamId, deps.commands.resolverReady?.() === true); }
        catch { answer = GENERIC; }
        if (answer && typeof answer === 'object') body = { text: CARD_FAIL, private: true };
        else {
          const reply = typeof answer === 'string' && answer.trim() ? answer : GENERIC;
          body = { text: /\/cards\/[a-f0-9]{64}\.png/.test(reply) ? CARD_FAIL : reply, private: event.kind === 'mention' && parsed.command !== 'ping' };
        }
      }
      if (body.text && /\/cards\/[a-f0-9]{64}\.png/.test(body.text)) body = { text: CARD_FAIL, private: true };
      await deliver(event, body);
      await mark(event, 'sent');
    } catch (error) {
      await mark(event, 'rejected');
      throw error;
    }
  }
  async function tick() {
    if (atlantis() || running) return;
    running = true;
    try {
      await deps.ensureSchema?.();
      guard.prune(now());
      const bot = await deps.bots.bySlug('chasterstrike');
      const state = await readState();
      if (!bot || bot.enabled !== true || deps.enabled?.() !== true) {
        await writeState({
          accountId: bot?.accountId || null,
          username: bot?.displayName || '',
          commands: 'paused',
          health: bot ? 'paused' : 'unavailable',
          lastEventId: state.lastEventId
        });
        return;
      }
      let cursor = state.lastEventId;
      const events = await deps.bots.inbox(bot, cursor);
      for (const event of events) {
        try { await handle(bot, event); }
        catch { /* handle already marks a rejected claim when it got that far */ }
        cursor = event.id;
      }
      await writeState({ accountId: bot.accountId, username: bot.displayName, commands: 'enabled', health: 'ready', lastEventId: cursor });
    } catch {
      console.warn('Omerta bot deferred.');
    } finally { running = false; }
  }
  async function presence() {
    if (atlantis()) return { configured: false, connected: false, commands: 'paused', health: 'unavailable', username: '' };
    const row = await readState();
    const configured = Boolean(row.accountId);
    const enabled = row.commands === 'enabled';
    const connected = configured && enabled && row.health === 'ready' && freshStamp(row.lastTickAt, now());
    const health = !configured ? 'unavailable' : row.health === 'paused' || !enabled ? 'paused' : connected ? 'ready' : 'offline';
    return {
      configured, connected, commands: enabled ? 'enabled' : 'paused', health,
      username: String(row.username || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40)
    };
  }
  return { tick, handle, presence, commandText, parts, withoutLinks };
}

module.exports = {
  createOmertaCommands, commandText, parts, withoutLinks,
  NEUTRAL, PRIVATE_ACK, DM_BLOCKED, STEAM_LINK, FEEDBACK_PUBLIC, FEEDBACK_OK, CARD_FAIL
};
