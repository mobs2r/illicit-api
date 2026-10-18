'use strict';
const { parseBotCommand } = require('../../services/cs2-demo-resolver/command-parse');
const { createCommandGuard } = require('../../services/cs2-demo-resolver/command-guard');
const { snowflake } = require('./discord-client');

const OPEN = new Set(['help', 'links', 'ping']);
const UNLINKED = '76561198000000000';
const STEAM_ID = /^7656119\d{10}$/;
const LINK = 'Link Discord in Chaster-Strike to the Steam account used for your lock, then try again. Open the extension from your lock and choose Link Discord.';
const STEAM_LINK = 'Connect Steam in Chaster-Strike on the same account, then try again.';
const ADULT = 'Verify you are 18+ before Chaster-Strike can answer here. Lock details stay hidden until that record exists.';
const NSFW = 'Chaster-Strike only answers in age-restricted channels. Direct message the bot for commands.';
const PRIVATE_ACK = 'Sent in a DM so the details stay private.';
const DM_BLOCKED = 'I can only answer that in a DM. Open a private message with the bot, or allow direct messages from server members.';
const GENERIC = 'Your command could not be verified right now. Please retry shortly or open the extension.';
const CARD_FAIL = 'The playercard could not upload. Please try the command again shortly.';
const CARD_CAPTION = 'Chaster-Strike playercard';
const FEEDBACK_PUBLIC = 'Send !feedback or /feedback in a DM so it stays private.';
const FEEDBACK_USAGE = 'Use !feedback <message> (1–800 characters). Sent to the devs with your linked Steam profile.';
const FEEDBACK_WAIT = 'Please wait before sending more feedback (5 minutes between messages; 5 per day).';
const FEEDBACK_BUSY = 'Feedback is busy. Please try again later.';
const FEEDBACK_OK = 'Feedback sent to the devs. Thank you!';
const SLOW = 'Please wait before sending another command.';
const PAUSED = 'Commands are paused. Try again shortly.';
const UNKNOWN_SLASH = 'That command is not available. Use /help in an age-restricted channel or a DM.';
const ALREADY = 'Already received.';
const TOGGLES = ['cards', 'private', 'performance', 'kick', 'coop', 'bombs', 'hostages', 'flashes', 'freeze', 'topfrag', 'bottomfrag', 'negativekd', 'streak', 'humiliation', 'teamkills', 'review', 'leaderboard'];
const ON_OFF = { name: 'value', description: 'On or off', type: 3, required: true, choices: [{ name: 'on', value: 'on' }, { name: 'off', value: 'off' }] };

const SLASH_COMMANDS = [
  { name: 'status', description: 'Connections and processing' },
  { name: 'last', description: 'Latest playercard', options: [{ name: 'pet', description: 'Chaster username', type: 3, required: false, max_length: 80 }] },
  { name: 'match', description: 'A recent playercard. 1 is the newest', options: [{ name: 'number', description: 'From 1 to 5', type: 4, required: true, min_value: 1, max_value: 5 }] },
  { name: 'matches', description: 'Five recent matches' },
  { name: 'rank', description: 'Recorded ranks' },
  { name: 'stats', description: 'Recent stats' },
  { name: 'result', description: 'Result and confirmed time change' },
  { name: 'queue', description: 'Processing and retries' },
  { name: 'modes', description: 'Enabled match modes' },
  { name: 'rules', description: 'Current lock rules' },
  { name: 'links', description: 'Chaster and the bots' },
  { name: 'tf2', description: 'Last TF2 match or recent totals', options: [{ name: 'view', description: 'Last match or recent totals', type: 3, required: false, choices: [{ name: 'last', value: 'last' }, { name: 'stats', value: 'stats' }] }] },
  { name: 'ping', description: 'Connection check' },
  { name: 'help', description: 'Command list' },
  { name: 'feedback', description: 'Send a private note to the devs', options: [{ name: 'message', description: '1 to 800 characters', type: 3, required: true, max_length: 800 }] },
  { name: 'mode', description: 'Turn a match mode on or off', options: [{ name: 'name', description: 'Mode', type: 3, required: true, choices: ['premier', 'competitive', 'wingman'].map(name => ({ name, value: name })) }, ON_OFF] },
  { name: 'task', description: 'Set the daily task', options: [{ name: 'kind', description: 'Task', type: 3, required: true, choices: ['off', 'win', 'positive_kd', 'top_frag'].map(name => ({ name, value: name })) }, { name: 'target', description: 'Target from 1 to 10', type: 4, required: false, min_value: 1, max_value: 10 }] },
  { name: 'settings', description: 'Preferences and lock controls', options: [{ type: 1, name: 'show', description: 'Show your preferences' }, ...TOGGLES.map(name => ({ type: 1, name, description: `Turn ${name} on or off`, options: [ON_OFF] }))] }
].map(command => ({ ...command, dm_permission: true }));

function optionValue(options, key) {
  return (Array.isArray(options) ? options : []).find(option => option?.name === key)?.value;
}
function slashToText(data) {
  const name = String(data?.name || '').toLowerCase();
  const options = Array.isArray(data?.options) ? data.options : [];
  const sub = options.find(option => option?.type === 1);
  const chosen = sub ? (Array.isArray(sub.options) ? sub.options : []) : options;
  if (name === 'settings') {
    if (!sub || sub.name === 'show') return '!settings';
    const flag = optionValue(chosen, 'value');
    return TOGGLES.includes(sub.name) && (flag === 'on' || flag === 'off') ? `!${sub.name} ${flag}` : null;
  }
  if (name === 'mode') {
    const mode = optionValue(chosen, 'name');
    const flag = optionValue(chosen, 'value');
    return ['premier', 'competitive', 'wingman'].includes(mode) && (flag === 'on' || flag === 'off') ? `!mode ${mode} ${flag}` : null;
  }
  if (name === 'task') {
    const kind = optionValue(chosen, 'kind');
    if (!['off', 'win', 'positive_kd', 'top_frag'].includes(kind)) return null;
    const target = optionValue(chosen, 'target');
    if (target === undefined || target === null || kind === 'off') return `!task ${kind}`;
    const count = Number(target);
    return Number.isInteger(count) && count >= 1 && count <= 10 ? `!task ${kind}:${count}` : null;
  }
  if (name === 'last') {
    const pet = optionValue(chosen, 'pet');
    if (pet === undefined || pet === null || pet === '') return '!last';
    return /^[a-z0-9_.-]{1,80}$/i.test(String(pet)) ? `!last ${String(pet).toLowerCase()}` : null;
  }
  if (name === 'match') {
    const count = Number(optionValue(chosen, 'number'));
    return Number.isInteger(count) && count >= 1 && count <= 5 ? `!match ${count}` : null;
  }
  if (name === 'tf2') {
    const view = optionValue(chosen, 'view');
    if (view === 'last' || view === 'stats') return `!tf2 ${view}`;
    if (view === undefined || view === null || view === '') return '!tf2';
    return null;
  }
  if (name === 'feedback') {
    const message = optionValue(chosen, 'message');
    return `!feedback ${message === undefined || message === null ? '' : String(message)}`;
  }
  return ['status', 'matches', 'rank', 'stats', 'result', 'queue', 'links', 'ping', 'help', 'modes', 'rules'].includes(name) ? `!${name}` : null;
}
function commandText(text, botId) {
  const mention = snowflake(botId) ? new RegExp(`<@!?${botId}>`, 'g') : /$^/;
  return String(text || '').replace(mention, ' ').replace(/<a?:[a-zA-Z0-9_]{2,32}:[0-9]{17,20}>/g, ' ').trim();
}
function cleanFeedback(value) {
  return String(value || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
}
function parts(text) {
  const clean = String(text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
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

function createDiscordCommands(deps) {
  const { pool, client } = deps;
  const now = () => deps.now?.() || Date.now();
  const guard = createCommandGuard({ now, log: deps.abuseLog, limits: deps.abuseLimits, overrides: deps.abuseOverrides });
  let listening = false;
  let registered = false;
  let registering = false;

  async function identity(discordUserId) {
    const native = (await pool.query(`SELECT l.steam_id FROM chasterstrike_discord_links l
      LEFT JOIN players p ON p.steam_id=l.steam_id
      WHERE l.discord_user_id=$1 AND (p.steam_id IS NULL OR (p.deleted_at IS NULL AND p.banned_at IS NULL))
      LIMIT 2`, [discordUserId])).rows;
    if (native.length > 1) return { status: 'unlinked' };
    if (native.length === 1 && STEAM_ID.test(String(native[0].steam_id || ''))) return { status: 'ok', steamId: String(native[0].steam_id) };
    const rows = (await pool.query(`SELECT i.account_id FROM auth_identities i
      JOIN players p ON p.steam_id=i.account_id
      WHERE i.provider='discord' AND i.provider_user_id=$1 AND p.deleted_at IS NULL AND p.banned_at IS NULL
      LIMIT 2`, [discordUserId])).rows;
    if (rows.length !== 1) return { status: 'unlinked' };
    const account = String(rows[0].account_id || '');
    let adult = false;
    try { adult = await deps.adult?.(account) === true; } catch { adult = false; }
    if (!adult) return { status: 'minor' };
    if (STEAM_ID.test(account)) return { status: 'ok', steamId: account };
    const linked = (await pool.query(`SELECT provider_user_id FROM auth_identities
      WHERE account_id=$1 AND provider='steam' AND provider_user_id ~ '^7656119[0-9]{10}$'
      ORDER BY last_login_at DESC NULLS LAST LIMIT 1`, [account])).rows[0];
    return linked?.provider_user_id ? { status: 'ok', steamId: linked.provider_user_id } : { status: 'nosteam' };
  }
  async function cardImage(imageUrl) {
    const token = String(imageUrl || '').match(/\/cards\/([a-f0-9]{64})\.png$/)?.[1];
    if (!token) return null;
    const data = await deps.cards.dataFor(token);
    if (!data) return null;
    const image = await deps.render(data);
    return Buffer.isBuffer(image) && image.length >= 8 && image.length <= 4000000 && image.subarray(0, 4).toString('hex') === '89504e47' ? image : null;
  }
  async function acceptFeedback(event, raw) {
    const text = cleanFeedback(raw);
    if (!text || text.length > 800) return FEEDBACK_USAGE;
    const counts = (await pool.query(`SELECT
      (SELECT COUNT(*)::int FROM chasterstrike_discord_feedback WHERE discord_user_id=$1 AND created_at>NOW()-INTERVAL '1 day') AS day,
      (SELECT COUNT(*)::int FROM chasterstrike_discord_feedback WHERE discord_user_id=$1 AND created_at>NOW()-INTERVAL '5 minutes') AS recent,
      (SELECT COUNT(*)::int FROM chasterstrike_discord_feedback WHERE created_at>NOW()-INTERVAL '10 minutes') AS burst`, [event.userId])).rows[0] || {};
    if (Number(counts.burst) >= 25) return FEEDBACK_BUSY;
    if (Number(counts.recent) > 0 || Number(counts.day) >= 5) return FEEDBACK_WAIT;
    const who = await identity(event.userId);
    const steamId = who.status === 'ok' ? who.steamId : null;
    await pool.query('INSERT INTO chasterstrike_discord_feedback(discord_user_id,steam_id,message) VALUES($1,$2,$3)', [event.userId, steamId, text]);
    const operator = snowflake(String(deps.feedbackUserId || '').trim());
    if (operator && operator !== event.userId) {
      const steam = steamId ? `https://steamcommunity.com/profiles/${steamId}` : 'Steam not linked';
      await client.sendDirect(operator, { text: `Feedback from Discord user ${event.userId}\n${steam}\n\n${text}`.slice(0, 2000) }).catch(() => {});
    }
    return FEEDBACK_OK;
  }
  async function say(event, text, { ephemeral = false, reply = true } = {}) {
    const chunks = parts(text);
    if (!chunks.length) return;
    if (event.source === 'interaction') {
      if (event.deferred) {
        await client.editInteraction(event.token, { text: chunks[0] });
        for (const extra of chunks.slice(1)) await client.followupInteraction(event.token, { text: extra });
      } else await client.replyInteraction(event.id, event.token, { text: chunks[0] }, ephemeral);
      return;
    }
    let reference = reply ? event.id : '';
    for (const chunk of chunks) {
      await client.sendChannel(event.channelId, { text: chunk }, reference);
      reference = '';
    }
  }
  async function deliver(event, body) {
    const direct = event.kind === 'dm' || !body.private;
    if (event.kind === 'dm' && event.source === 'interaction') {
      if (body.image) await client.editInteraction(event.token, { text: body.caption || CARD_CAPTION, image: body.image });
      else await say(event, body.text);
      return;
    }
    if (direct && event.source !== 'interaction') {
      if (body.image) { await client.sendDirect(event.userId, { text: body.caption || CARD_CAPTION, image: body.image }); return; }
      await say(event, body.text);
      return;
    }
    if (direct && event.source === 'interaction') {
      if (body.image) await client.editInteraction(event.token, { text: body.caption || CARD_CAPTION, image: body.image });
      else await say(event, body.text);
      return;
    }
    let delivered = false;
    try {
      if (body.image) await client.sendDirect(event.userId, { text: body.caption || CARD_CAPTION, image: body.image });
      else for (const chunk of parts(body.text)) await client.sendDirect(event.userId, { text: chunk });
      delivered = true;
      await say(event, PRIVATE_ACK, { ephemeral: true });
    } catch (error) {
      if (delivered) return;
      if (error?.reason === 'permission_denied') { await say(event, DM_BLOCKED, { ephemeral: true }); return; }
      throw error;
    }
  }
  async function handle(event) {
    if (deps.enabled?.() !== true) return;
    const at = now();
    if (!snowflake(event?.userId) || !snowflake(event?.id) || !snowflake(event?.channelId)) return;
    if (!Number.isFinite(event.at) || at - event.at > 300000 || event.at > at + 30000) {
      if (event.source === 'interaction') await say(event, PAUSED, { ephemeral: true }).catch(() => {});
      return;
    }
    const text = event.source === 'interaction' ? slashToText(event.command) : commandText(event.text, client.snapshot?.().botUserId);
    const parsed = text ? parseBotCommand(text) : null;
    if (!parsed) {
      if (event.source !== 'interaction') return;
      const decision = guard.consider(event.userId, 'unknown', event.at);
      const notice = decision.reason === 'breaker' ? PAUSED : decision.reason === 'muted' ? SLOW : UNKNOWN_SLASH;
      await say(event, notice, { ephemeral: true }).catch(() => {});
      return;
    }
    const commandKey = parsed.kind === 'unknown' ? 'unknown' : parsed.kind === 'feedback' ? `feedback:${cleanFeedback(parsed.text).toLowerCase().slice(0, 80)}` : parsed.command;
    const decision = guard.consider(event.userId, commandKey, event.at);
    if (!decision.allow) {
      if (event.source === 'interaction') await say(event, decision.reason === 'breaker' ? PAUSED : SLOW, { ephemeral: true }).catch(() => {});
      return;
    }
    let access;
    try { access = await client.channelAccess(event.channelId); }
    catch {
      if (event.source === 'interaction') await say(event, GENERIC, { ephemeral: true }).catch(() => {});
      return;
    }
    event.kind = access?.kind === 'dm' ? 'dm' : access?.kind === 'guild' ? 'guild' : '';
    const command = parsed.kind === 'feedback' ? 'feedback' : parsed.kind === 'unknown' ? 'unknown' : parsed.command;
    const channelName = event.source === 'interaction' ? 'slash' : (event.kind || 'guild');
    const claim = () => pool.query(`INSERT INTO chasterstrike_discord_inbound(event_id,channel,discord_user_id,command)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING event_id`, [event.id, channelName, event.userId, command.slice(0, 120)]);
    if (!event.kind || (event.kind === 'guild' && access.nsfw !== true)) {
      const refused = (await claim()).rows;
      if (!refused.length) {
        if (event.source === 'interaction') await say(event, ALREADY, { ephemeral: true }).catch(() => {});
        return;
      }
      if (event.kind === 'guild' || event.source === 'interaction') await say(event, NSFW, { ephemeral: true }).catch(() => {});
      await pool.query("UPDATE chasterstrike_discord_inbound SET status='sent' WHERE event_id=$1", [event.id]).catch(() => {});
      return;
    }
    const claimed = (await claim()).rows;
    if (!claimed.length) {
      if (event.source === 'interaction') await say(event, ALREADY, { ephemeral: true }).catch(() => {});
      return;
    }
    const open = parsed.kind === 'command' && OPEN.has(parsed.command);
    if (event.source === 'interaction') {
      await client.deferInteraction(event.id, event.token, event.kind !== 'dm' && !open);
      event.deferred = true;
    }
    try {
      let body;
      if (parsed.kind === 'feedback') body = { text: event.kind === 'guild' ? FEEDBACK_PUBLIC : await acceptFeedback(event, parsed.text), private: false };
      else {
        const who = open ? { status: 'open' } : await identity(event.userId);
        if (!open && who.status === 'minor') body = { text: ADULT, private: true };
        else if (!open && who.status === 'nosteam') body = { text: STEAM_LINK, private: true };
        else if (!open && who.status !== 'ok') body = { text: LINK, private: true };
        else {
          let answer = GENERIC;
          try { answer = await deps.commands.answer(parsed.command, who.steamId || UNLINKED, deps.commands.resolverReady?.() === true); }
          catch { answer = GENERIC; }
          if (answer && typeof answer === 'object' && typeof answer.imageUrl === 'string') {
            const image = await cardImage(answer.imageUrl).catch(() => null);
            body = image ? { image, caption: CARD_CAPTION, private: true } : { text: CARD_FAIL, private: true };
          } else body = { text: typeof answer === 'string' && answer.trim() ? answer : GENERIC, private: !open };
        }
      }
      if (!body) return;
      if (body.text && /https:\/\/illicit\.up\.railway\.app\/api\/chasterstrike\/cards\//.test(body.text)) body = { text: CARD_FAIL, private: true };
      await deliver(event, body);
      await pool.query("UPDATE chasterstrike_discord_inbound SET status='sent' WHERE event_id=$1", [event.id]);
    } catch (error) {
      await pool.query("UPDATE chasterstrike_discord_inbound SET status='rejected' WHERE event_id=$1", [event.id]).catch(() => {});
      if (event.source === 'interaction' && event.deferred) await say(event, GENERIC, { ephemeral: true }).catch(() => {});
      throw error;
    }
  }
  async function tick() {
    if (deps.enabled?.() !== true) {
      registered = false;
      if (client.running?.()) await client.stop();
      return;
    }
    await deps.ensureSchema?.();
    guard.prune(now());
    if (!listening) {
      listening = true;
      client.onEvent?.(event => { handle(event).catch(error => console.warn(`Discord command deferred (${error?.reason || 'unavailable'}).`)); });
    }
    if (!client.running?.()) client.start?.();
    if (!registered && !registering && client.configured?.() === true) {
      registering = true;
      try { await client.registerCommands(SLASH_COMMANDS); registered = true; }
      catch (error) { console.warn(`Discord command registration deferred (${error?.reason || 'unavailable'}).`); }
      finally { registering = false; }
    }
  }
  async function presence() {
    const enabled = deps.enabled?.() === true;
    const configured = client.configured?.() === true;
    const row = (await pool.query(`SELECT application_id,username,connected,last_heartbeat_at,last_ready_at
      FROM chasterstrike_discord_bot WHERE bot='ChasterStrike'`)).rows[0] || null;
    const alive = freshStamp(row?.last_heartbeat_at, now()) || freshStamp(row?.last_ready_at, now());
    const connected = enabled && row?.connected === true && alive;
    const known = configured || snowflake(row?.application_id);
    const health = !known ? 'unavailable' : !enabled ? 'paused' : connected ? 'ready' : 'offline';
    return {
      configured: Boolean(known), connected, commands: enabled ? 'enabled' : 'paused', health,
      username: row?.username || '', applicationId: snowflake(row?.application_id) || client.snapshot?.().applicationId || ''
    };
  }
  return { tick, handle, presence, slashToText, parts };
}

module.exports = {
  createDiscordCommands, SLASH_COMMANDS, slashToText, commandText, parts,
  LINK, STEAM_LINK, ADULT, NSFW, PRIVATE_ACK, DM_BLOCKED, FEEDBACK_PUBLIC, FEEDBACK_OK
};
