'use strict';

// Gateway intents: guild messages, direct messages, and privileged message content.
// Members and presence stay off. Guilds stays off so identify does not download
// every server's full membership payload; channel age-restriction is read per command.
const INTENTS = (1 << 9) | (1 << 12) | (1 << 15);
// View Channels, Send Messages, Embed Links, Attach Files, Read Message History.
const PERMISSIONS = 1024 + 2048 + 16384 + 32768 + 65536;
const API = 'https://discord.com/api/v10';
const SNOW = /^[0-9]{17,20}$/;

function snowflake(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) value = String(value);
  return typeof value === 'string' && SNOW.test(value) ? value : '';
}
function problem(reason, status) {
  return Object.assign(new Error('Discord connection unavailable.'), { reason, status });
}
function gatewayOrigin(value) {
  let parsed;
  try { parsed = new URL(String(value || '')); } catch { return ''; }
  const host = parsed.hostname;
  const discord = host === 'gateway.discord.gg' || host.endsWith('.discord.gg');
  if (parsed.protocol !== 'wss:' || !discord) return '';
  return parsed.origin;
}
function interactionToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._=-]{10,512}$/.test(value);
}
function allowed(method, path) {
  if (method === 'GET' && path === '/gateway/bot') return true;
  if (method === 'GET' && /^\/channels\/[0-9]{17,20}$/.test(path)) return true;
  if (method === 'POST' && /^\/channels\/[0-9]{17,20}\/messages$/.test(path)) return true;
  if (method === 'POST' && path === '/users/@me/channels') return true;
  if (method === 'PUT' && /^\/applications\/[0-9]{17,20}\/commands$/.test(path)) return true;
  if (method === 'POST' && /^\/interactions\/[0-9]{17,20}\/[A-Za-z0-9._=-]{10,512}\/callback$/.test(path)) return true;
  if (method === 'PATCH' && /^\/webhooks\/[0-9]{17,20}\/[A-Za-z0-9._=-]{10,512}\/messages\/@original$/.test(path)) return true;
  if (method === 'POST' && /^\/webhooks\/[0-9]{17,20}\/[A-Za-z0-9._=-]{10,512}$/.test(path)) return true;
  return false;
}
function png(image) {
  return Buffer.isBuffer(image) && image.length >= 8 && image.length <= 4000000
    && image[0] === 0x89 && image[1] === 0x50 && image[2] === 0x4e && image[3] === 0x47;
}
function clip(text) {
  return String(text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, 2000);
}
function inviteUrl(applicationId) {
  const id = snowflake(applicationId);
  return id ? `https://discord.com/oauth2/authorize?client_id=${id}&permissions=${PERMISSIONS}&scope=bot%20applications.commands` : '';
}

async function saveDiscordState(pool, state) {
  const applicationId = snowflake(state?.applicationId);
  if (!applicationId || !pool?.query) return;
  const username = String(state.username || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32) || null;
  const heartbeat = Number.isFinite(state.lastHeartbeatAt) ? new Date(state.lastHeartbeatAt) : null;
  const ready = Number.isFinite(state.lastReadyAt) ? new Date(state.lastReadyAt) : null;
  await pool.query(`INSERT INTO chasterstrike_discord_bot(bot,application_id,bot_user_id,username,connected,intents,last_heartbeat_at,last_ready_at)
    VALUES('ChasterStrike',$1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT(bot) DO UPDATE SET application_id=EXCLUDED.application_id,bot_user_id=EXCLUDED.bot_user_id,username=EXCLUDED.username,
      connected=EXCLUDED.connected,intents=EXCLUDED.intents,last_heartbeat_at=EXCLUDED.last_heartbeat_at,last_ready_at=EXCLUDED.last_ready_at,updated_at=NOW()`,
  [applicationId, snowflake(state.botUserId) || null, username, state.connected === true, INTENTS, heartbeat, ready]);
}

function createDiscordClient(options = {}) {
  const fetchImpl = options.fetch || fetch;
  const WebSocketImpl = options.WebSocket || require('ws');
  const now = () => options.now?.() || Date.now();
  const schedule = options.schedule || ((fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; });
  const clear = options.clear || (timer => clearTimeout(timer));
  const every = options.every || ((fn, ms) => { const timer = setInterval(fn, ms); timer.unref?.(); return timer; });
  const token = () => {
    const value = String(options.token ?? '').trim();
    return value && value.length <= 200 && !/\s/.test(value) ? value : '';
  };
  const applicationId = () => snowflake(options.applicationId);
  const listeners = new Set();
  const channels = new Map();
  let socket = null;
  let epoch = 0;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let seq = null;
  let sessionId = '';
  let resumeOrigin = '';
  let acked = true;
  let connected = false;
  let stopped = true;
  let connecting = false;
  let backoff = 1000;
  let botUserId = '';
  let username = '';
  let lastHeartbeatAt = 0;
  let lastReadyAt = 0;

  function configured() { return Boolean(token() && applicationId()); }
  function snapshot() {
    return {
      configured: configured(), connected, applicationId: applicationId(), botUserId, username,
      intents: INTENTS, permissions: PERMISSIONS, lastHeartbeatAt: lastHeartbeatAt || null, lastReadyAt: lastReadyAt || null
    };
  }
  async function remember() {
    try { await options.saveState?.(snapshot()); } catch { /* the next heartbeat tries again */ }
  }
  function onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  function emit(event) {
    for (const fn of listeners) {
      try {
        const result = fn(event);
        if (result && typeof result.catch === 'function') result.catch(error => options.onError?.(error));
      } catch (error) { options.onError?.(error); }
    }
  }
  function running() { return Boolean(socket && socket.readyState < 2); }
  async function api(method, path, body, form) {
    if (!configured()) throw problem('not_configured');
    if (!allowed(method, path)) throw problem('invalid_request');
    const headers = { Authorization: `Bot ${token()}`, Accept: 'application/json', 'User-Agent': 'ChasterStrike (https://omerta.chat, 1.0)' };
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    let response;
    try {
      response = await fetchImpl(API + path, { method, headers, body: payload, redirect: 'error', signal: AbortSignal.timeout(12000) });
    } catch { throw problem('unavailable'); }
    if (response.status === 204) return null;
    const text = await response.text();
    if (!response.ok) {
      const reason = response.status === 401 ? 'authorization_required' : response.status === 403 ? 'permission_denied' : response.status === 429 ? 'rate_limited' : 'unavailable';
      throw problem(reason, response.status);
    }
    if (!text) return null;
    try { return JSON.parse(text); } catch { throw problem('unavailable'); }
  }
  function send(op, data) {
    if (!socket || socket.readyState !== 1) return;
    socket.send(JSON.stringify({ op, d: data }));
  }
  function beat() {
    if (!acked) { try { socket?.close(4000); } catch { /* reconnect handles it */ } return; }
    acked = false;
    send(1, seq);
  }
  function armHeartbeat(interval) {
    clear(heartbeatTimer);
    const wait = Math.max(0, Math.min(interval, Math.floor(interval * Math.random())));
    heartbeatTimer = schedule(() => { beat(); heartbeatTimer = every(beat, interval); }, wait);
  }
  function identify() {
    send(2, { token: token(), intents: INTENTS, properties: { os: 'linux', browser: 'chasterstrike', device: 'chasterstrike' } });
  }
  function resume() {
    send(6, { token: token(), session_id: sessionId, seq });
  }
  function normalizeMessage(data) {
    const userId = snowflake(data?.author?.id);
    const id = snowflake(data?.id);
    const channelId = snowflake(data?.channel_id);
    const at = Date.parse(data?.timestamp || '');
    if (!userId || !id || !channelId || data?.author?.bot === true || userId === botUserId || typeof data?.content !== 'string' || !Number.isFinite(at)) return null;
    return { source: 'message', id, channelId, guildId: snowflake(data.guild_id), userId, text: data.content, at };
  }
  function normalizeInteraction(data) {
    if (Number(data?.type) !== 2) return null;
    const userId = snowflake(data?.member?.user?.id || data?.user?.id || data?.member?.user_id);
    const id = snowflake(data?.id);
    const channelId = snowflake(data?.channel_id);
    if (!userId || !id || !channelId || !interactionToken(data?.token) || data?.member?.user?.bot === true || data?.user?.bot === true) return null;
    return {
      source: 'interaction', id, token: data.token, channelId, guildId: snowflake(data.guild_id), userId,
      command: data.data && typeof data.data === 'object' ? data.data : {}, at: now()
    };
  }
  function ingest(raw) {
    let frame = raw;
    if (typeof raw === 'string' || Buffer.isBuffer(raw)) {
      try { frame = JSON.parse(raw.toString()); } catch { return; }
    }
    if (!frame || typeof frame !== 'object') return;
    if (Number.isInteger(frame.s)) seq = frame.s;
    const op = Number(frame.op);
    if (op === 10) { acked = true; armHeartbeat(Math.max(1000, Number(frame.d?.heartbeat_interval) || 45000)); sessionId ? resume() : identify(); return; }
    if (op === 11) { acked = true; lastHeartbeatAt = now(); remember(); return; }
    if (op === 1) { acked = true; beat(); return; }
    if (op === 7) { try { socket?.close(4000); } catch { /* scheduled reconnect resumes */ } return; }
    if (op === 9) { if (frame.d !== true) { sessionId = ''; resumeOrigin = ''; } try { socket?.close(4000); } catch { /* reconnect identifies */ } return; }
    if (op !== 0) return;
    if (frame.t === 'READY') {
      const application = snowflake(frame.d?.application?.id);
      if (application && application !== applicationId()) { sessionId = ''; try { socket?.close(4009); } catch { /* stop below */ } stopped = true; return; }
      sessionId = typeof frame.d?.session_id === 'string' ? frame.d.session_id.slice(0, 128) : '';
      resumeOrigin = gatewayOrigin(frame.d?.resume_gateway_url);
      botUserId = snowflake(frame.d?.user?.id);
      username = String(frame.d?.user?.username || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32);
      connected = true;
      backoff = 1000;
      lastReadyAt = now();
      lastHeartbeatAt = lastReadyAt;
      remember();
      return;
    }
    if (frame.t === 'RESUMED') { connected = true; lastHeartbeatAt = now(); remember(); return; }
    if (!connected) return;
    const event = frame.t === 'MESSAGE_CREATE' ? normalizeMessage(frame.d) : frame.t === 'INTERACTION_CREATE' ? normalizeInteraction(frame.d) : null;
    if (event) emit(event);
  }
  function bind(next, epochId) {
    const on = (name, fn) => { if (typeof next.on === 'function') next.on(name, fn); else next['on' + name] = fn; };
    on('open', () => { next.readyState = 1; });
    on('message', data => { try { ingest(typeof data === 'string' || Buffer.isBuffer(data) ? data : data?.data); } catch { /* ignore a malformed frame */ } });
    on('close', () => {
      if (epochId !== epoch) return;
      connected = false;
      clear(heartbeatTimer);
      remember();
      if (!stopped) scheduleReconnect(Boolean(sessionId));
    });
    on('error', () => {});
  }
  function scheduleReconnect(resumeSession) {
    clear(reconnectTimer);
    const delay = backoff;
    backoff = Math.min(60000, backoff * 2);
    reconnectTimer = schedule(() => { connect(resumeSession).catch(() => scheduleReconnect(false)); }, delay);
  }
  async function connect(resumeSession) {
    if (stopped || !configured()) return;
    const fresh = await api('GET', '/gateway/bot').catch(error => { if (!resumeSession) throw error; return null; });
    const origin = resumeSession && resumeOrigin ? resumeOrigin : gatewayOrigin(fresh?.url);
    if (!origin) throw problem('unavailable');
    epoch += 1;
    const epochId = epoch;
    const previous = socket;
    socket = null;
    if (previous && previous.readyState < 2) { try { previous.close(4000); } catch { /* replaced below */ } }
    socket = new WebSocketImpl(`${origin}/?v=10&encoding=json`, { handshakeTimeout: 10000, maxPayload: 8 * 1024 * 1024 });
    if (socket.readyState !== 1) socket.readyState = 0;
    bind(socket, epochId);
  }
  function start() {
    if (!configured() || connecting || running()) return;
    stopped = false;
    connecting = true;
    connect(Boolean(sessionId)).catch(() => { if (!stopped) scheduleReconnect(false); }).finally(() => { connecting = false; });
  }
  async function stop() {
    stopped = true;
    connected = false;
    epoch += 1;
    clear(heartbeatTimer);
    clear(reconnectTimer);
    const current = socket;
    socket = null;
    try { current?.close(1000); } catch { /* already closed */ }
    await remember();
  }
  async function getChannel(id) {
    const key = snowflake(id);
    if (!key) return null;
    const cached = channels.get(key);
    if (cached && now() - cached.at < 600000) return cached.channel;
    const payload = await api('GET', `/channels/${key}`);
    const channel = { id: key, type: Number(payload?.type), nsfw: payload?.nsfw === true, parentId: snowflake(payload?.parent_id) };
    channels.set(key, { at: now(), channel });
    if (channels.size > 500) channels.delete(channels.keys().next().value);
    return channel;
  }
  async function channelAccess(id) {
    const channel = await getChannel(id).catch(() => null);
    if (!channel) return { kind: 'unknown', nsfw: false };
    if (channel.type === 1) return { kind: 'dm', nsfw: false };
    if (channel.type === 3) return { kind: 'group', nsfw: false };
    if ([10, 11, 12].includes(channel.type)) {
      const parent = await getChannel(channel.parentId).catch(() => null);
      return { kind: 'guild', nsfw: parent?.nsfw === true };
    }
    if ([0, 5, 15, 16].includes(channel.type)) return { kind: 'guild', nsfw: channel.nsfw === true };
    return { kind: 'unknown', nsfw: false };
  }
  function payload(message, replyTo) {
    const body = { content: clip(message?.text), allowed_mentions: { parse: [] } };
    const reference = snowflake(replyTo);
    if (reference) body.message_reference = { message_id: reference };
    if (!png(message?.image)) return { json: body };
    const form = new FormData();
    form.append('payload_json', JSON.stringify(body));
    form.append('files[0]', new Blob([message.image], { type: 'image/png' }), 'playercard.png');
    return { form };
  }
  async function sendChannel(channelId, message, replyTo) {
    const id = snowflake(channelId);
    if (!id) throw problem('invalid_request');
    const built = payload(message, replyTo);
    const sent = await api('POST', `/channels/${id}/messages`, built.json, built.form);
    return snowflake(sent?.id) || 'sent';
  }
  async function sendDirect(userId, message) {
    const user = snowflake(userId);
    if (!user) throw problem('invalid_request');
    const opened = await api('POST', '/users/@me/channels', { recipient_id: user });
    const channelId = snowflake(opened?.id);
    if (!channelId) throw problem('unavailable');
    return sendChannel(channelId, message);
  }
  function callbackPath(id, interaction) {
    if (!snowflake(id) || !interactionToken(interaction)) throw problem('invalid_request');
    return `/interactions/${id}/${interaction}/callback`;
  }
  function webhookPath(interaction, original) {
    if (!interactionToken(interaction)) throw problem('invalid_request');
    return `/webhooks/${applicationId()}/${interaction}${original ? '/messages/@original' : ''}`;
  }
  async function replyInteraction(id, interaction, message, ephemeral) {
    const data = { content: clip(message?.text), allowed_mentions: { parse: [] } };
    if (ephemeral) data.flags = 64;
    await api('POST', callbackPath(id, interaction), { type: 4, data });
  }
  async function deferInteraction(id, interaction, ephemeral) {
    await api('POST', callbackPath(id, interaction), ephemeral ? { type: 5, data: { flags: 64 } } : { type: 5 });
  }
  async function editInteraction(interaction, message) {
    const built = payload(message);
    await api('PATCH', webhookPath(interaction, true), built.json, built.form);
  }
  async function followupInteraction(interaction, message) {
    const built = payload(message);
    await api('POST', webhookPath(interaction, false), built.json, built.form);
  }
  async function registerCommands(commands) {
    if (!Array.isArray(commands) || commands.length > 100) throw problem('invalid_request');
    await api('PUT', `/applications/${applicationId()}/commands`, commands);
  }
  return {
    configured, snapshot, start, stop, running, onEvent, ingest, channelAccess,
    sendDirect, sendChannel, replyInteraction, deferInteraction, editInteraction, followupInteraction, registerCommands
  };
}

module.exports = { createDiscordClient, saveDiscordState, inviteUrl, snowflake, INTENTS, PERMISSIONS, png };
