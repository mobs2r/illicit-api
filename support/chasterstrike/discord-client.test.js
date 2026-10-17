'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDiscordClient, saveDiscordState, inviteUrl, INTENTS, PERMISSIONS } = require('./discord-client');

const APP = '100000000000000123';
const TOKEN = `bot-token-${'a'.repeat(40)}`;
const USER = '100000000000000042';
const CHANNEL = '100000000000000007';

function json(body, status = 200) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) };
}
class Socket {
  static last = null;
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.listeners = {}; Socket.last = this; }
  on(event, fn) { this.listeners[event] = fn; }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.listeners.close?.(); }
  open() { this.readyState = 1; this.listeners.open?.(); }
  frame(payload) { this.listeners.message?.(JSON.stringify(payload)); }
}
function client(extra = {}) {
  const saved = [];
  const fetches = [];
  const timers = [];
  Socket.last = null;
  const bot = createDiscordClient({
    token: TOKEN, applicationId: APP, WebSocket: Socket,
    fetch: async (url, init) => { fetches.push({ url, init, body: init?.body }); return extra.fetch ? extra.fetch(url, init) : json({ url: 'wss://gateway.discord.gg' }); },
    saveState: state => saved.push(JSON.parse(JSON.stringify(state))),
    schedule: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    every: (fn, ms) => { timers.push({ fn, ms, every: true }); return timers.length; },
    clear() {},
    ...extra.options
  });
  return { bot, saved, fetches, timers };
}

test('intents request message content without members or presence, and the invite matches the permission bits', () => {
  assert.equal(INTENTS, 37376);
  assert.equal(INTENTS & (1 << 15), 1 << 15);
  assert.equal(INTENTS & ((1 << 1) | (1 << 8) | (1 << 0)), 0);
  assert.equal(PERMISSIONS, 117760);
  assert.equal(inviteUrl(APP), `https://discord.com/oauth2/authorize?client_id=${APP}&permissions=117760&scope=bot%20applications.commands`);
  assert.equal(inviteUrl('not-an-id'), '');
});

test('stored bot state and the status snapshot never include the bot token', async () => {
  const queries = [];
  await saveDiscordState({ query: async (sql, args) => { queries.push([sql, args]); return { rows: [] }; } }, {
    applicationId: APP, botUserId: USER, username: 'ChasterStrike', connected: true, lastHeartbeatAt: 10, lastReadyAt: 10, token: TOKEN
  });
  assert.match(queries[0][0], /INSERT INTO chasterstrike_discord_bot/);
  assert.equal(JSON.stringify(queries).includes(TOKEN), false);
  assert.equal(queries[0][1][4], INTENTS);
  await saveDiscordState({ query: async () => { throw new Error('should not write'); } }, { applicationId: 'evil', token: TOKEN });
});

test('the gateway only connects to Discord and identify keeps the token off the status snapshot', async () => {
  const { bot, saved, fetches } = client();
  const events = [];
  bot.onEvent(event => events.push(event));
  bot.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(Socket.last.url, 'wss://gateway.discord.gg/?v=10&encoding=json');
  assert.match(fetches[0].init.headers.Authorization, new RegExp(`^Bot ${TOKEN}$`));
  Socket.last.open();
  Socket.last.frame({ op: 10, d: { heartbeat_interval: 45000 } });
  const identify = Socket.last.sent.find(frame => frame.op === 2);
  assert.equal(identify.d.token, TOKEN);
  assert.equal(identify.d.intents, INTENTS);
  Socket.last.frame({ op: 0, t: 'READY', d: { session_id: 'session', resume_gateway_url: 'wss://gateway-us-east1-b.discord.gg', user: { id: USER, username: 'ChasterStrike', bot: true }, application: { id: APP } } });
  assert.equal(JSON.stringify(saved).includes(TOKEN), false);
  assert.equal(JSON.stringify(bot.snapshot()).includes(TOKEN), false);
  assert.equal(JSON.stringify(saved).includes('session'), false);
  assert.equal(bot.snapshot().connected, true);
  assert.equal(bot.snapshot().botUserId, USER);
  Socket.last.frame({ op: 0, t: 'MESSAGE_CREATE', d: { id: '100000000000000101', channel_id: CHANNEL, author: { id: '100000000000000055', bot: true }, content: '!ping', timestamp: new Date().toISOString() } });
  Socket.last.frame({ op: 0, t: 'MESSAGE_CREATE', d: { id: '100000000000000102', channel_id: CHANNEL, guild_id: '100000000000000200', author: { id: '100000000000000056' }, content: '!status', timestamp: new Date().toISOString() } });
  assert.equal(events.length, 1);
  assert.equal(events[0].text, '!status');
  assert.equal(events[0].guildId, '100000000000000200');
});

test('a non-Discord gateway URL never opens a socket', async () => {
  const { bot } = client({ fetch: async () => json({ url: 'wss://evil.example/gateway' }) });
  bot.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(Socket.last, null);
  assert.equal(bot.snapshot().connected, false);
});

test('channel age-restriction follows the channel or its parent, and unexpected paths are not requested', async () => {
  const channels = {
    [`/channels/${CHANNEL}`]: { id: CHANNEL, type: 0, nsfw: false },
    '/channels/100000000000000008': { id: '100000000000000008', type: 11, parent_id: '100000000000000009' },
    '/channels/100000000000000009': { id: '100000000000000009', type: 15, nsfw: true },
    '/channels/100000000000000010': { id: '100000000000000010', type: 1 },
    '/channels/100000000000000011': { id: '100000000000000011', type: 3 }
  };
  const { bot, fetches } = client({ fetch: async url => json(channels[url.slice(url.indexOf('/channels'))] || null) });
  assert.deepEqual(await bot.channelAccess(CHANNEL), { kind: 'guild', nsfw: false });
  assert.deepEqual(await bot.channelAccess('100000000000000008'), { kind: 'guild', nsfw: true });
  assert.deepEqual(await bot.channelAccess('100000000000000010'), { kind: 'dm', nsfw: false });
  assert.deepEqual(await bot.channelAccess('100000000000000011'), { kind: 'group', nsfw: false });
  assert.deepEqual(await bot.channelAccess('nope'), { kind: 'unknown', nsfw: false });
  assert.equal(fetches.every(call => call.url.startsWith('https://discord.com/api/v10/channels/')), true);
});

test('a missed heartbeat closes the socket, and the wrong application does not stay connected', async () => {
  const { bot, timers } = client();
  bot.start();
  await new Promise(resolve => setImmediate(resolve));
  Socket.last.open();
  Socket.last.frame({ op: 10, d: { heartbeat_interval: 41250 } });
  assert.equal(timers.length, 1);
  timers[0].fn();
  assert.equal(Socket.last.sent.some(frame => frame.op === 1), true);
  const beat = timers.find(timer => timer.every);
  beat.fn();
  assert.equal(Socket.last.readyState, 3);
  const next = client();
  next.bot.start();
  await new Promise(resolve => setImmediate(resolve));
  Socket.last.open();
  Socket.last.frame({ op: 10, d: { heartbeat_interval: 41250 } });
  Socket.last.frame({ op: 0, t: 'READY', d: { session_id: 'secret-session', user: { id: USER, username: 'ChasterStrike' }, application: { id: '100000000000000999' } } });
  assert.equal(next.bot.snapshot().connected, false);
  assert.equal(next.bot.running(), false);
});
