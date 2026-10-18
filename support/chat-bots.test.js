'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createChatBots, hashToken } = require('./chat-bots');

function memory() {
  const state = { players: new Map(), bots: [], tokens: [], prompts: [], events: [], sends: [], messages: [] };
  let snapshot = null;
  const save = () => ({
    players: [...state.players],
    bots: state.bots.map(row => ({ ...row })),
    tokens: state.tokens.map(row => ({ ...row })),
    prompts: state.prompts.map(row => [...row]),
    events: state.events.map(row => ({ ...row })),
    sends: [...state.sends],
    messages: state.messages.map(row => ({ ...row }))
  });
  const restore = saved => {
    state.players = new Map(saved.players);
    state.bots = saved.bots;
    state.tokens = saved.tokens;
    state.prompts = saved.prompts;
    state.events = saved.events;
    state.sends = saved.sends;
    state.messages = saved.messages;
  };
  async function query(sql, args = []) {
    const text = sql.replace(/\s+/g, ' ').trim();
    if (text.startsWith('INSERT INTO chat_bot_audit')) {
      state.audits = state.audits || [];
      state.audits.push({ botId: args[0], actorId: args[1], action: args[2], detail: JSON.parse(args[3] || '{}') });
      return { rows: [] };
    }
    if (text.includes('to_regprocedure')) return { rows: [{ proc: state.auditProc || null }] };
    if (text.includes('core.product_accounts')) return { rows: state.illicitId ? [{ illicit_id: state.illicitId }] : [] };
    if (text.includes('core.audit(')) {
      state.coreAudits = state.coreAudits || [];
      state.coreAudits.push(args);
      return { rows: [{ ok: true }] };
    }
    if (text === 'BEGIN') { snapshot = save(); return { rows: [] }; }
    if (text === 'COMMIT') { snapshot = null; return { rows: [] }; }
    if (text === 'ROLLBACK') { if (snapshot) restore(snapshot); snapshot = null; return { rows: [] }; }
    if (text.startsWith('INSERT INTO players')) {
      if (state.players.has(args[0])) { const error = new Error('duplicate'); error.code = '23505'; throw error; }
      state.players.set(args[0], { steam_id: args[0], username: args[1], is_bot: true, is_admin: false });
      return { rows: [] };
    }
    if (text.startsWith('INSERT INTO chat_bots')) {
      if (state.bots.some(row => row.slug === args[1])) { const error = new Error('duplicate'); error.code = '23505'; throw error; }
      const row = { id: crypto.randomUUID(), account_id: args[0], slug: args[1], display_name: args[2], owner_account_id: args[3], enabled: true, created_at: new Date().toISOString() };
      state.bots.push(row);
      return { rows: [row] };
    }
    if (text.startsWith('INSERT INTO chat_bot_tokens')) {
      state.tokens.push({ id: crypto.randomUUID(), bot_id: args[0], token_hash: args[1], token_prefix: args[2], scopes: ['inbox', 'send'], created_by: args[3], revoked_at: null, created_at: new Date().toISOString() });
      return { rows: [] };
    }
    if (text.includes('FROM chat_bots b')) {
      return { rows: state.bots.map(row => ({ ...row, token_prefix: state.tokens.find(token => token.bot_id === row.id && !token.revoked_at)?.token_prefix || null })) };
    }
    if (text.includes('FROM chat_bots WHERE id = $1') && text.includes('display_name')) {
      return { rows: state.bots.filter(row => row.id === args[0]).map(row => ({ ...row })) };
    }
    if (text.startsWith('UPDATE chat_bot_tokens SET revoked_at')) {
      state.tokens.forEach(token => { if (token.bot_id === args[0] && !token.revoked_at) token.revoked_at = new Date().toISOString(); });
      return { rows: [] };
    }
    if (text.startsWith('UPDATE chat_bot_webhooks')) {
      state.webhookPauses = (state.webhookPauses || 0) + 1;
      return { rows: [] };
    }
    if (text.includes('pg_notify')) {
      state.notices = state.notices || [];
      state.notices.push(args[0]);
      return { rows: [] };
    }
    if (text.startsWith('UPDATE chat_bots SET enabled')) {
      const row = state.bots.find(bot => bot.id === args[0]);
      if (!row) return { rows: [] };
      if (text.includes('admin_disabled_at = NULL')) {
        row.enabled = true;
        row.admin_disabled_at = null;
        row.admin_disabled_by = null;
        row.admin_disabled_reason = null;
      } else if (text.includes('admin_disabled_at = NOW()')) {
        row.enabled = false;
        row.admin_disabled_at = new Date().toISOString();
        row.admin_disabled_by = args[1];
        row.admin_disabled_reason = args[2];
      } else {
        row.enabled = args[1] === true;
      }
      return { rows: [{ ...row }] };
    }
    if (text.includes('owner_account_id') && text.includes('WHERE slug')) {
      return { rows: state.bots.filter(row => row.slug === args[0]) };
    }
    if (text.includes('AS token_id')) {
      const token = state.tokens.find(row => row.token_hash === args[0] && !row.revoked_at);
      if (!token) return { rows: [] };
      const bot = state.bots.find(row => row.id === token.bot_id);
      return { rows: [{ token_id: token.id, scopes: token.scopes, ...bot }] };
    }
    if (text.startsWith('UPDATE chat_bot_tokens SET last_used_at')) return { rows: [] };
    if (text.startsWith('SELECT 1 FROM chat_bot_prompts')) {
      return { rows: state.prompts.some(row => row[0] === args[0] && row[1] === args[1]) ? [{ ok: 1 }] : [] };
    }
    if (text.includes('FROM chat_bots WHERE enabled = true')) {
      return { rows: state.bots.filter(row => row.enabled && !row.admin_disabled_at) };
    }
    if (text.startsWith('INSERT INTO chat_bot_prompts')) {
      if (!state.prompts.some(row => row[0] === args[0] && row[1] === args[1])) state.prompts.push([args[0], args[1]]);
      return { rows: [] };
    }
    if (text.startsWith('INSERT INTO chat_bot_events')) {
      if (!state.events.some(row => row.bot_id === args[0] && row.message_id === args[2] && row.kind === args[1])) {
        state.events.push({ id: state.events.length + 1, bot_id: args[0], kind: args[1], message_id: args[2], actor_account_id: args[3], channel: args[4], body: args[5], created_at: new Date().toISOString() });
      }
      return { rows: [] };
    }
    if (text.includes('INSERT INTO chat_bot_counters')) {
      if (!state.counters) state.counters = new Map();
      const key = args.slice(0, 4).join('|');
      const max = Number(args[4]);
      const current = state.counters.get(key) || 0;
      if (current >= max) return { rows: [] };
      state.counters.set(key, current + 1);
      return { rows: [{ hits: current + 1 }] };
    }
    if (text.includes('FROM chat_bot_sends')) return { rows: [{ minute: state.sends.length, day: state.sends.length }] };
    if (text.includes('FROM chat_messages')) return { rows: state.messages.filter(row => row.id === args[0]) };
    if (text.startsWith('INSERT INTO chat_bot_sends')) { state.sends.push(args[0]); return { rows: [] }; }
    if (text.includes('FROM chat_bot_events')) {
      return { rows: state.events.filter(row => row.bot_id === args[0] && row.id > args[1]).sort((a, b) => a.id - b.id).slice(0, 20) };
    }
    throw new Error('Unexpected SQL ' + text);
  }
  return { state, pool: { query, connect: async () => ({ query, release() {} }) } };
}

function service(options = {}) {
  const store = memory();
  const posted = [];
  const admins = new Set(options.admins || ['admin']);
  const bots = createChatBots({
    pool: store.pool,
    product: () => options.product || 'omerta',
    isAdmin: async id => admins.has(id),
    isValidPlayerId: id => String(id || '').startsWith('chatbot:'),
    limits: options.limits,
    onDisabled: options.onDisabled,
    onEnabled: options.onEnabled,
    onTokensChanged: options.onTokensChanged,
    insertMessage: async (accountId, body, message) => {
      const row = { id: posted.length + 1, steamId: accountId, body, ...message, user: { isBot: true } };
      posted.push(row);
      return row;
    },
    broadcast(message) { posted.at(-1).broadcast = true; }
  });
  return { ...store, posted, bots };
}

const user = '76561198000000001';

test('only an administrator can create a bot, and the token is returned once as a hash', async () => {
  const { bots, state } = service();
  await assert.rejects(bots.create({ actorId: 'member', slug: 'helper', displayName: 'Helper' }), error => error.statusCode === 403);
  assert.equal(state.players.size, 0);
  const created = await bots.create({ actorId: 'admin', slug: 'Helper', displayName: 'Helper Bot' });
  assert.equal(created.bot.accountId, 'chatbot:helper');
  assert.equal(created.bot.slug, 'helper');
  assert.equal(state.players.get('chatbot:helper').is_bot, true);
  assert.equal(state.players.get('chatbot:helper').is_admin, false);
  assert.match(created.token, /^omb_[A-Za-z0-9_-]{43}$/);
  assert.equal(state.tokens[0].token_hash, hashToken(created.token));
  assert.equal(JSON.stringify(state.tokens).includes(created.token), false);
  const listed = await bots.list();
  assert.equal(JSON.stringify(listed).includes(created.token), false);
  assert.equal(listed[0].tokenPrefix, created.tokenPrefix);
  await assert.rejects(bots.create({ actorId: 'admin', slug: 'helper', displayName: 'Again' }), error => error.statusCode === 409);
  assert.equal(state.bots.length, 1);
  const authed = await bots.authenticate(created.token, 'send');
  assert.equal(authed.slug, 'helper');
  assert.equal(typeof authed.tokenId, 'string');
  assert.equal(authed.tokenId.length > 0, true);
  assert.equal(await bots.authenticate(created.token + 'nope', 'send'), null);
  const rotated = await bots.rotate({ actorId: 'admin', botId: created.bot.id, reason: 'replace the platform token' });
  assert.notEqual(rotated.token, created.token);
  assert.equal(await bots.authenticate(created.token, 'inbox'), null);
  assert.equal((await bots.authenticate(rotated.token, 'inbox')).accountId, 'chatbot:helper');
  await assert.rejects(bots.rotate({ actorId: 'member', botId: created.bot.id }), error => error.statusCode === 403);
});

test('a bot receives DMs and mentions, and cannot DM someone who never messaged it', async () => {
  const { bots, state, posted } = service();
  const created = await bots.create({ actorId: 'admin', slug: 'helper', displayName: 'Helper' });
  const bot = await bots.bySlug('helper');
  await bots.observe({ id: 10, steamId: user, recipientSteamId: 'chatbot:someone-else', channel: 'dm', body: '@helper !ping', user: { isBot: false } });
  assert.equal(state.events.length, 0);
  await bots.observe({ id: 11, steamId: user, recipientSteamId: bot.accountId, channel: 'dm', body: '!status', user: {} });
  await bots.observe({ id: 12, steamId: 'chatbot:helper', recipientSteamId: user, channel: 'dm', body: '!status', user: { isBot: true } });
  await bots.observe({ id: 13, steamId: user, channel: 'general', body: 'hello @helper there', user: {} });
  await bots.observe({ id: 13, steamId: user, channel: 'general', body: 'hello @helper there', user: {} });
  assert.deepEqual(state.events.map(row => row.kind), ['dm', 'mention']);
  assert.equal(await bots.prompted(bot.accountId, user), true);
  await assert.rejects(bots.send({ bot, recipientAccountId: '76561198000000002', body: 'hello' }), error => error.statusCode === 403);
  assert.equal(posted.length, 0);
  const dm = await bots.send({ bot, recipientAccountId: user, body: 'pong' });
  assert.equal(dm.body, 'pong');
  assert.equal(dm.broadcast, true);
  state.messages.push({ id: 13, channel: 'general', body: 'hello @helper there', steam_id: user, recipient_steam_id: null });
  const mention = await bots.send({ bot, recipientAccountId: user, body: 'ack', channel: 'general', mentionMessageId: 13 });
  assert.equal(mention.channel, 'general');
  const redirected = await bots.send({ bot, recipientAccountId: user, body: 'spam', channel: 'trade', mentionMessageId: 13 });
  assert.equal(redirected.channel, 'general');
  state.messages.push({ id: 14, channel: 'general', body: 'hello there', steam_id: user, recipient_steam_id: null });
  await assert.rejects(bots.send({ bot, recipientAccountId: user, body: 'nope', channel: 'general', mentionMessageId: 14 }), error => error.statusCode === 403);
  const events = await bots.inbox(bot, 0);
  assert.equal(events.length, 2);
  assert.equal(events[0].kind, 'dm');
  assert.equal((await bots.inbox(bot, events[0].id)).length, 1);
});

test('bot sends are rate limited', async () => {
  const { bots } = service({ limits: { perMinute: 1, perDay: 10 } });
  const created = await bots.create({ actorId: 'admin', slug: 'helper', displayName: 'Helper' });
  const bot = await bots.bySlug('helper');
  await bots.observe({ id: 1, steamId: user, recipientSteamId: created.bot.accountId, channel: 'dm', body: 'hi', user: {} });
  await bots.send({ bot, recipientAccountId: user, body: 'one' });
  await assert.rejects(bots.send({ bot, recipientAccountId: user, body: 'two' }), error => error.statusCode === 429);
});

test('public callers cannot create a bot and a bearer token can send only after a prompt', async () => {
  const { bots } = service();
  const routes = {};
  const app = {
    get(route, ...handlers) { routes[`GET ${route}`] = handlers.at(-1); },
    post(route, ...handlers) { routes[`POST ${route}`] = handlers.at(-1); }
  };
  bots.register(app, { requireUser: () => {}, rateLimit: () => true });
  async function call(method, route, { steamId = 'member', body = {}, query = {}, params = {}, authorization = '' } = {}) {
    const res = { statusCode: 200, headers: {}, setHeader(key, value) { this.headers[key] = value; }, status(code) { this.statusCode = code; return this; }, json(data) { this.body = data; return this; } };
    await routes[`${method} ${route}`]({ steamId, body, query, params, headers: { authorization } }, res);
    return res;
  }
  const denied = await call('POST', '/api/admin/chat/bots', { body: { slug: 'helper', displayName: 'Helper' } });
  assert.equal(denied.statusCode, 403);
  const created = await call('POST', '/api/admin/chat/bots', { steamId: 'admin', body: { slug: 'helper', displayName: 'Helper' } });
  assert.equal(created.statusCode, 201);
  assert.match(created.body.token, /^omb_/);
  const missing = await call('POST', '/api/chat/bots/messages', { body: { recipientAccountId: user, body: 'hi' } });
  assert.equal(missing.statusCode, 401);
  const unprompted = await call('POST', '/api/chat/bots/messages', { authorization: `Bearer ${created.body.token}`, body: { recipientAccountId: user, body: 'hi' } });
  assert.equal(unprompted.statusCode, 403);
  await bots.observe({ id: 4, steamId: user, recipientSteamId: 'chatbot:helper', channel: 'dm', body: 'hi', user: {} });
  const sent = await call('POST', '/api/chat/bots/messages', { authorization: `Bearer ${created.body.token}`, body: { recipientAccountId: user, body: 'hello' } });
  assert.equal(sent.statusCode, 201);
  const inbox = await call('GET', '/api/chat/bots/inbox', { authorization: `Bearer ${created.body.token}` });
  assert.equal(inbox.body.events.length, 1);
  const botScheme = await call('GET', '/api/chat/bots/inbox', { authorization: `Bot ${created.body.token}` });
  assert.equal(botScheme.statusCode, 200);
  assert.equal(botScheme.body.events.length, 1);
});

test('Atlantis cannot create, observe, address, or register bots', async () => {
  const { bots, state, pool } = service({ product: 'atlantis' });
  const queries = [];
  const original = pool.query;
  pool.query = async (...args) => { queries.push(args[0]); return original(...args); };
  await assert.rejects(bots.create({ actorId: 'admin', slug: 'helper', displayName: 'Helper' }), error => error.statusCode === 404);
  await bots.observe({ id: 1, steamId: user, recipientSteamId: 'chatbot:helper', channel: 'dm', body: '!ping', user: {} });
  await assert.rejects(bots.send({ bot: { id: crypto.randomUUID(), accountId: 'chatbot:helper', slug: 'helper', enabled: true }, recipientAccountId: user, body: 'hi' }), error => error.statusCode === 404);
  const routes = {};
  bots.register({ get: (route) => { routes[route] = true; }, post: (route) => { routes[route] = true; } }, { requireUser() {} });
  assert.deepEqual(routes, {});
  assert.equal(queries.length, 0);
  assert.equal(state.bots.length, 0);
});

test('the migration locks bot tables and the chat UI flags bot accounts', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261017120000_chat_bots.sql'), 'utf8');
  for (const table of ['chat_bots', 'chat_bot_tokens', 'chat_bot_prompts', 'chat_bot_events', 'chat_bot_sends', 'chasterstrike_omerta_bot', 'chasterstrike_omerta_inbound', 'chasterstrike_omerta_feedback']) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}`));
  }
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) || []).length, 8);
  assert.equal((sql.match(/REVOKE ALL/g) || []).length, 8);
  assert.match(sql, /token_hash/);
  assert.doesNotMatch(sql, /token text/);
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const bootstrap = fs.readFileSync(path.join(__dirname, 'schema-bootstrap.js'), 'utf8');
  assert.match(server, /chatbot\|/);
  assert.match(bootstrap, /is_bot boolean NOT NULL DEFAULT false/);
  const page = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.match(page, /chat-bot-badge/);
  assert.match(page, /user\.isBot === true/);
  assert.match(page, /contact\.isBot === true/);
});

test('disabling or rotating a bot tells the desk to drop live sessions', async () => {
  const silenced = [];
  const rotated = [];
  const { bots, state } = service({
    onDisabled: id => silenced.push(id),
    onEnabled: id => silenced.push(`on:${id}`),
    onTokensChanged: id => rotated.push(id)
  });
  const created = await bots.create({ actorId: 'admin', slug: 'helper', displayName: 'Helper' });
  await bots.setEnabled({ actorId: 'admin', botId: created.bot.id, enabled: false, reason: 'pause the platform bot' });
  await bots.setEnabled({ actorId: 'admin', botId: created.bot.id, enabled: true, reason: 'restore the platform bot' });
  await bots.rotate({ actorId: 'admin', botId: created.bot.id, reason: 'replace the platform token' });
  assert.deepEqual(silenced, [created.bot.id, `on:${created.bot.id}`]);
  assert.deepEqual(rotated, [created.bot.id]);
  assert.deepEqual(state.notices, [`disable:${created.bot.id}`, `enable:${created.bot.id}`, `rotate:${created.bot.id}`]);
  assert.equal(state.webhookPauses, 1);

  const held = service();
  const made = await held.bots.create({ actorId: 'admin', slug: 'held', displayName: 'Held' });
  await held.bots.setEnabled({ actorId: 'admin', botId: made.bot.id, enabled: false, reason: 'hold the platform bot' });
  const row = held.state.bots.find(bot => bot.id === made.bot.id);
  assert.ok(row.admin_disabled_at);
  row.enabled = true;
  assert.equal(await held.bots.authenticate(made.token, 'inbox'), null);
  await assert.rejects(held.bots.rotate({ actorId: 'admin', botId: made.bot.id, reason: 'try while held' }), error => error.statusCode === 403);
  await held.bots.setEnabled({ actorId: 'admin', botId: made.bot.id, enabled: true, reason: 'release the platform bot' });
  const restored = held.state.bots.find(bot => bot.id === made.bot.id);
  assert.equal(restored.admin_disabled_at, null);
  assert.equal(restored.enabled, true);
  assert.equal((await held.bots.authenticate(made.token, 'inbox')).accountId, 'chatbot:held');
});

test('an admin cannot rotate a user-owned bot, and admin cuts are audited', async () => {
  const { bots, state } = service();
  state.auditProc = 'core.audit(text,uuid,text,uuid,jsonb)';
  state.illicitId = 'b306bd00-43e4-46a2-a6b2-919b192f6145';
  const created = await bots.create({ actorId: 'admin', slug: 'helper', displayName: 'Helper' });
  await assert.rejects(bots.rotate({ actorId: 'admin', botId: created.bot.id }), error => error.statusCode === 400);
  const live = () => state.bots.find(row => row.id === created.bot.id);
  live().owner_account_id = 'member';
  await assert.rejects(
    bots.rotate({ actorId: 'admin', botId: created.bot.id, reason: 'mint a token' }),
    error => error.statusCode === 403 && /Revoke/.test(error.message)
  );
  assert.equal(state.tokens.filter(token => !token.revoked_at).length, 1);
  const revoked = await bots.revoke({ actorId: 'admin', botId: created.bot.id, reason: 'cut off the member bot' });
  assert.equal(revoked.revoked, true);
  assert.equal(state.tokens.filter(token => !token.revoked_at).length, 0);
  assert.ok(live().admin_disabled_at);
  assert.equal(state.audits.some(row => row.action === 'token_revoke' && row.detail.reason === 'cut off the member bot' && row.detail.override === true), true);
  assert.deepEqual(state.coreAudits[0], [state.illicitId, 'bot_override_token_revoke', created.bot.id, 'cut off the member bot']);

  live().owner_account_id = 'admin';
  live().admin_disabled_at = null;
  const rotated = await bots.rotate({ actorId: 'admin', botId: created.bot.id, reason: 'platform bot leaked' });
  assert.match(rotated.token, /^omb_/);
  assert.equal(state.audits.some(row => row.action === 'token_rotate' && row.detail.reason === 'platform bot leaked'), true);
  assert.equal(state.coreAudits.some(args => args[1] === 'bot_override_token_rotate' && args[3] === 'platform bot leaked'), true);
  await assert.rejects(bots.setEnabled({ actorId: 'admin', botId: created.bot.id, enabled: false }), error => error.statusCode === 400);
  await bots.setEnabled({ actorId: 'admin', botId: created.bot.id, enabled: false, reason: 'hold it' });
  await bots.setEnabled({ actorId: 'admin', botId: created.bot.id, enabled: true, reason: 'restore it' });
  assert.equal(state.audits.filter(row => row.action === 'bot_disable' && row.detail.reason === 'hold it').length, 1);
  assert.equal(state.audits.filter(row => row.action === 'bot_enable' && row.detail.reason === 'restore it').length, 1);
  assert.equal(state.coreAudits.some(args => args[1] === 'bot_override_bot_disable' && args[3] === 'hold it'), true);
  assert.equal(state.coreAudits.some(args => args[1] === 'bot_override_bot_enable' && args[3] === 'restore it'), true);
});
