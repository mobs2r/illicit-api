'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createOmertaCommands, NEUTRAL, PRIVATE_ACK, FEEDBACK_PUBLIC, CARD_FAIL } = require('./omerta-commands');
const { publicMainSession } = require('./extension');

const steamId = '76561198000000001';
const cardUrl = `https://illicit.up.railway.app/api/chasterstrike/cards/${'ab'.repeat(32)}.png`;

function harness(options = {}) {
  const sends = [];
  const answers = [];
  const inbound = new Set();
  const feedback = [];
  const calls = { inbox: 0, slug: 0, query: 0 };
  const state = { row: null };
  const pool = { query: async (sql, args) => {
    calls.query += 1;
    if (options.failPool) throw new Error('pool');
    if (sql.includes('FROM chasterstrike_omerta_bot')) return { rows: state.row ? [state.row] : [] };
    if (sql.startsWith('INSERT INTO chasterstrike_omerta_bot')) {
      state.row = { account_id: args[0], username: args[1], commands: args[2], health: args[3], last_tick_at: new Date(), last_event_id: args[4] };
      return { rows: [] };
    }
    if (sql.includes('FROM players')) return { rows: options.player === undefined ? [{ banned_at: null, deleted_at: null }] : options.player };
    if (sql.includes('FROM auth_identities')) return { rows: options.steam || [] };
    if (sql.includes('FROM chasterstrike_omerta_feedback WHERE')) return { rows: [options.feedbackCounts || { day: 0, recent: 0, burst: 0 }] };
    if (sql.startsWith('INSERT INTO chasterstrike_omerta_feedback')) { feedback.push(args); return { rows: [] }; }
    if (sql.startsWith('INSERT INTO chasterstrike_omerta_inbound')) {
      if (inbound.has(args[0])) return { rows: [] };
      inbound.add(args[0]);
      return { rows: [{ event_id: args[0] }] };
    }
    if (sql.startsWith('UPDATE chasterstrike_omerta_inbound')) return { rows: [] };
    throw new Error('Unexpected SQL ' + sql);
  } };
  const bot = options.bot === undefined ? { id: 'bot-1', accountId: 'chatbot:chasterstrike', slug: 'chasterstrike', displayName: 'Chaster-Strike', enabled: true } : options.bot;
  const bots = {
    bySlug: async () => { calls.slug += 1; if (options.failBots) throw new Error('bots'); return bot; },
    inbox: async () => { calls.inbox += 1; return options.events || []; },
    prompted: async () => options.prompted !== false,
    send: async payload => { sends.push(payload); if (options.failDm && payload.channel === 'dm') throw Object.assign(new Error('blocked'), { statusCode: 403 }); }
  };
  const service = createOmertaCommands({
    pool, bots,
    commands: {
      answer: async (...args) => { answers.push(args); if (options.answer) return options.answer(...args); return 'Steam: connected.'; },
      resolverReady: () => true
    },
    adult: async () => options.adult !== false,
    enabled: () => options.enabled !== false,
    product: () => options.product || 'omerta',
    now: () => options.now || Date.now(),
    ensureSchema: async () => {},
    feedbackAccountId: options.feedbackAccountId,
    abuseOverrides: options.abuseOverrides
  });
  return { service, sends, answers, feedback, state, calls, bots };
}
const event = (id, body, extra = {}) => ({ id, messageId: id, kind: 'dm', actorAccountId: steamId, channel: 'dm', body, createdAt: Date.now(), ...extra });

test('a verified adult DM uses the shared answer and stays in the DM', async () => {
  const f = harness();
  await f.service.handle(f.bots.bySlug && { id: 'bot-1', accountId: 'chatbot:chasterstrike', slug: 'chasterstrike', displayName: 'Chaster-Strike', enabled: true }, event(11, '@chasterstrike !status'));
  assert.deepEqual(f.answers, [['status', steamId, true]]);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].channel, 'dm');
  assert.match(f.sends[0].body, /Steam: connected/);
});

test('under-18 and unverified people get a neutral reply with no Chaster content', async () => {
  for (const adult of [false]) {
    const dm = harness({ adult });
    const bot = { id: 'bot-1', accountId: 'chatbot:chasterstrike', slug: 'chasterstrike', displayName: 'Chaster-Strike', enabled: true };
    await dm.service.handle(bot, event(21, '!last'));
    assert.equal(dm.answers.length, 0);
    assert.equal(dm.sends[0].body, NEUTRAL);
    assert.doesNotMatch(dm.sends[0].body, /chaster|lock|playercard|rank|keyholder/i);
    const mention = harness({ adult });
    await mention.service.handle(bot, event(22, '@ChasterStrike !status', { kind: 'mention', channel: 'general' }));
    assert.equal(mention.answers.length, 0);
    assert.equal(mention.sends.length, 1);
    assert.equal(mention.sends[0].channel, 'general');
    assert.equal(mention.sends[0].body, NEUTRAL);
    assert.equal(mention.feedback.length, 0);
  }
});

test('channel mentions keep match details in a DM', async () => {
  const bot = { id: 'bot-1', accountId: 'chatbot:chasterstrike', slug: 'chasterstrike', displayName: 'Chaster-Strike', enabled: true };
  const f = harness({ answer: () => 'Time: 3 days on the lock' });
  await f.service.handle(bot, event(31, '@chasterstrike !status', { kind: 'mention', channel: 'general' }));
  assert.equal(f.sends[0].channel, 'dm');
  assert.match(f.sends[0].body, /Time: 3 days/);
  assert.equal(f.sends[1].channel, 'general');
  assert.equal(f.sends[1].body, PRIVATE_ACK);
  assert.doesNotMatch(f.sends[1].body, /Time|lock|days/);
  const ping = harness({ answer: () => 'Pong! Resolver: ready.' });
  await ping.service.handle(bot, event(32, '!ping', { kind: 'mention', channel: 'trade' }));
  assert.equal(ping.sends.length, 1);
  assert.equal(ping.sends[0].channel, 'trade');
  assert.match(ping.sends[0].body, /Pong/);
});

test('playercard URLs and other links never enter Omerta chat', async () => {
  const bot = { id: 'bot-1', accountId: 'chatbot:chasterstrike', slug: 'chasterstrike', displayName: 'Chaster-Strike', enabled: true };
  const card = harness({ answer: () => ({ imageUrl: cardUrl }) });
  await card.service.handle(bot, event(41, '!last'));
  assert.equal(card.sends[0].body, CARD_FAIL);
  assert.doesNotMatch(JSON.stringify(card.sends), /imageUrl|illicit\.up\.railway\.app|https?:/);
  const links = harness({ answer: () => 'Open https://chaster.app/locks and https://x.com/ChasterStrike' });
  await links.service.handle(bot, event(42, '!links'));
  assert.doesNotMatch(links.sends[0].body, /https?:|chaster\.app|x\.com/);
  assert.match(links.sends[0].body, /Open/);
});

test('public feedback is refused without storing the message', async () => {
  const bot = { id: 'bot-1', accountId: 'chatbot:chasterstrike', slug: 'chasterstrike', displayName: 'Chaster-Strike', enabled: true };
  const f = harness();
  await f.service.handle(bot, event(51, '@chasterstrike !feedback SECRETTOKEN', { kind: 'mention', channel: 'general' }));
  assert.equal(f.sends[0].body, FEEDBACK_PUBLIC);
  assert.equal(f.sends[0].channel, 'general');
  assert.equal(f.feedback.length, 0);
  assert.doesNotMatch(JSON.stringify(f.sends) + JSON.stringify(f.feedback), /SECRETTOKEN/);
});

test('the same message and a muted repeat are not answered twice', async () => {
  const bot = { id: 'bot-1', accountId: 'chatbot:chasterstrike', slug: 'chasterstrike', displayName: 'Chaster-Strike', enabled: true };
  const f = harness({ abuseOverrides: { cooldownMs: 0, duplicateWindowMs: 0, perMinute: 1 } });
  await f.service.handle(bot, event(61, '!ping'));
  await f.service.handle(bot, event(61, '!ping'));
  await f.service.handle(bot, event(62, '!ping'));
  assert.equal(f.sends.length, 1);
});

test('the flag defaults to off and the status card reads stored state', async () => {
  const idle = harness({ enabled: false, events: [event(71, '!ping')] });
  await idle.service.tick();
  assert.equal(idle.calls.inbox, 0);
  assert.equal(idle.sends.length, 0);
  assert.equal(idle.state.row.commands, 'paused');
  assert.equal(idle.calls.slug, 1);
  const slugBefore = idle.calls.slug;
  const presence = await idle.service.presence();
  assert.equal(presence.commands, 'paused');
  assert.equal(presence.connected, false);
  assert.equal(idle.calls.slug, slugBefore);
  const live = harness({ events: [event(72, '!ping')] });
  await live.service.tick();
  assert.equal(live.calls.inbox, 1);
  assert.equal(live.sends.length, 1);
  const card = await live.service.presence();
  assert.equal(card.configured, true);
  assert.equal(card.connected, true);
  assert.equal(card.commands, 'enabled');
  assert.equal(card.health, 'ready');
  assert.equal(card.username, 'Chaster-Strike');
});

test('Atlantis never runs the bot or receives Chaster bot code', async () => {
  const f = harness({ product: 'atlantis', enabled: true, failPool: true, failBots: true });
  await f.service.tick();
  await f.service.handle({ slug: 'chasterstrike' }, event(81, '!status'));
  assert.deepEqual(await f.service.presence(), { configured: false, connected: false, commands: 'paused', health: 'unavailable', username: '' });
  assert.equal(f.sends.length, 0);
  assert.equal(f.calls.query, 0);
  assert.equal(f.calls.slug, 0);
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const gate = server.indexOf("const omertaChatBotsActive = process.env.PRODUCT_PROFILE !== 'atlantis'");
  assert.ok(gate > 0);
  assert.ok(server.indexOf("require('./support/chat-bots')") > gate);
  assert.ok(server.indexOf("require('./support/chasterstrike/omerta-commands')") > gate);
  assert.equal(server.indexOf("require('./support/chat-bots')"), server.lastIndexOf("require('./support/chat-bots')"));
  function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const full = path.join(dir, entry.name);
      if (entry.name === 'node_modules') return [];
      return entry.isDirectory() ? walk(full) : [full];
    });
  }
  for (const file of walk(path.join(__dirname, '../atlantis'))) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /chat-bots|omerta-commands|CHASTERSTRIKE_OMERTA|chatbot:|require\(['"][^'"]*chasterstrike/, file);
  }
});

test('the extension shows stored Omerta bot state and does not add an Omerta Chat link', () => {
  const session = { session: { lock: { _id: 'lock', user: { _id: 'wearer' } }, config: {} }, role: 'wearer', userId: 'wearer' };
  const shown = publicMainSession(session, [], { notifications: { omertaBot: { configured: true, connected: true, commands: 'enabled', health: 'ready', username: 'Chaster-Strike', token: 'omb_secret' } } });
  assert.deepEqual(shown.notifications.omertaBot, { name: 'ChasterStrike', configured: true, connected: true, commands: 'enabled', health: 'ready', username: 'Chaster-Strike' });
  assert.equal(JSON.stringify(shown).includes('omb_secret'), false);
  const hidden = publicMainSession(session, [], { notifications: { omertaBot: { commands: 'nope', health: 'pwned', username: 'bad\u0000name' } } });
  assert.equal(hidden.notifications.omertaBot.commands, 'paused');
  assert.equal(hidden.notifications.omertaBot.health, 'unavailable');
  const main = fs.readFileSync(path.join(__dirname, 'extension-main.js'), 'utf8');
  const start = main.indexOf('function omertaBotMarkup(');
  const end = main.indexOf('function notificationSettings(', start);
  assert.match(main, /aria-label="Omerta bot"/);
  const view = vm.runInNewContext(`${main.slice(start, end)};omertaBotMarkup`, { esc: value => String(value), profileAvatar: () => '' });
  const html = view({ configured: true, connected: false, commands: 'paused', health: 'paused', username: 'Chaster-Strike', token: 'omb_secret' });
  assert.match(html, /Paused/);
  assert.match(html, /Coming soon/);
  assert.doesNotMatch(html, /omerta\.chat|omb_secret|https?:/);
  for (const file of ['extension-main.html', 'extension-config.html']) {
    const page = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.equal((page.match(/omerta\.chat/g) || []).length, 1, file);
  }
  const setup = fs.readFileSync(path.join(__dirname, 'x-setup.js'), 'utf8');
  assert.match(setup, /Temporary operator onboarding is closed/);
  assert.doesNotMatch(setup, /bot\.connect|authorize\?/);
  const example = fs.readFileSync(path.join(__dirname, '../../.env.example'), 'utf8');
  assert.match(example, /CHASTERSTRIKE_OMERTA=false/);
  assert.match(example, /CHAT_BOT_SENDS_PER_MINUTE=20/);
  assert.match(example, /CHAT_BOT_SENDS_PER_DAY=400/);
});
