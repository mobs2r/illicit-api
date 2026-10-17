'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createXClient } = require('./x-client');
const { createXCommands, LINK, PRIVATE_ACK, DM_BLOCKED, FEEDBACK_PUBLIC, FEEDBACK_OK } = require('./x-commands');
const { createCommands } = require('./commands');
const steamId = '76561198000000001';
const token = 'ab'.repeat(32);
const cardUrl = `https://illicit.up.railway.app/api/chasterstrike/cards/${token}.png`;

function harness(options = {}) {
  const sends = [], answers = [], writes = [];
  const inbound = new Set();
  const cursors = {};
  const clock = { now: options.now || Date.now() };
  const pool = { query: async (sql, args) => {
    writes.push([sql, args]);
    if (sql.startsWith('SELECT since_id')) return { rows: cursors[args[0]] ? [{ since_id: cursors[args[0]] }] : [] };
    if (sql.startsWith('INSERT INTO chasterstrike_x_cursors')) { cursors[args[0]] = args[1]; return { rows: [] }; }
    if (sql.startsWith('INSERT INTO chasterstrike_x_inbound')) {
      if (inbound.has(args[0])) return { rows: [] };
      inbound.add(args[0]);
      return { rows: [{ event_id: args[0] }] };
    }
    if (sql.startsWith('UPDATE chasterstrike_x_inbound')) return { rows: [] };
    if (sql.includes("provider='x'")) return { rows: options.accounts === undefined ? [{ account_id: steamId }] : options.accounts };
    if (sql.includes("provider='steam'")) return { rows: options.steamLinks || [] };
    if (sql.includes('FROM chasterstrike_x_feedback WHERE')) return { rows: [options.feedbackCounts || { day: 0, recent: 0, burst: 0 }] };
    if (sql.startsWith('INSERT INTO chasterstrike_x_feedback')) return { rows: [] };
    throw new Error('Unexpected SQL ' + sql);
  } };
  let reads = 0;
  const bot = {
    status: async () => ({ connected: options.connected !== false }),
    readInbox: async (kind, sinceId) => {
      reads += 1;
      if (options.readError) throw options.readError;
      const data = (options.events || {})[kind] || [];
      return { botId: '987', data, meta: { newest_id: data[0]?.id }, sinceId };
    },
    sendText: async (...args) => {
      sends.push(args);
      if (options.failDm && args[0] === 'dm') throw options.failDm;
      return String(800 + sends.length);
    },
    prepare: async (...args) => {
      sends.push(['prepare', ...args]);
      return async () => { sends.push(['card-send', args[0], args[1]]); return '777'; };
    }
  };
  const commands = {
    answer: async (...args) => { answers.push(args); if (options.answerError) throw options.answerError; return options.answer ? options.answer(...args) : 'Steam: connected.\nResolver: ready.'; },
    resolverReady: () => true
  };
  const service = createXCommands({
    pool, bot, commands, cards: { dataFor: async () => ({ mapName: 'Mirage' }) }, render: async () => Buffer.from('png'),
    ensureSchema: async () => {}, enabled: () => options.enabled !== false, feedbackUserId: options.feedbackUserId, now: () => clock.now
  });
  return { service, sends, answers, writes, cursors, clock, reads: () => reads };
}
const fresh = (id, text, user = '42') => ({ id, text, sender_id: user, author_id: user, created_at: new Date().toISOString() });

test('direct messages use the shared Steam answer and never publish it', async () => {
  const f = harness({ events: { dm: [fresh('101', '!status'), fresh('102', 'hello')] } });
  await f.service.tick();
  assert.deepEqual(f.answers, [['status', steamId, true]]);
  assert.equal(f.sends.length, 1);
  assert.deepEqual(f.sends[0].slice(0, 2), ['dm', '42']);
  assert.match(f.sends[0][2], /Resolver: ready/);
  assert.equal(f.sends.some(row => row[0] === 'reply'), false);
});

test('mentions keep match details in a DM and thread only the acknowledgement', async () => {
  const f = harness({ events: { mention: [fresh('201', '@ChasterStrike !status')] } });
  await f.service.tick();
  assert.equal(f.answers[0][0], 'status');
  const reply = f.sends.filter(row => row[0] === 'reply');
  const dm = f.sends.filter(row => row[0] === 'dm');
  assert.equal(dm.length, 1);
  assert.match(dm[0][2], /Resolver: ready/);
  assert.deepEqual(reply.map(row => row[2]), [PRIVATE_ACK]);
  assert.equal(reply[0][3], '201');
  assert.doesNotMatch(JSON.stringify(reply), /Resolver|Steam:/);
});

test('public help, ping and links can be threaded, and long replies stay within 280', async () => {
  const f = harness({
    events: { mention: [fresh('301', '@chasterstrike !help')] },
    answer: () => 'Help line\n' + 'word '.repeat(200)
  });
  await f.service.tick();
  const replies = f.sends.filter(row => row[0] === 'reply');
  assert.ok(replies.length > 1);
  assert.ok(replies.every(row => row[2].length <= 280));
  assert.equal(replies[1][3], replies[0] && '801');
  assert.equal(f.sends.some(row => row[0] === 'dm'), false);
});

test('playercards upload as a private image and the capability URL is never sent', async () => {
  for (const channel of ['dm', 'mention']) {
    const f = harness({
      events: { [channel]: [fresh('401', '!last', '42')] },
      answer: () => ({ imageUrl: cardUrl })
    });
    await f.service.tick();
    const prepared = f.sends.find(row => row[0] === 'prepare');
    assert.equal(prepared[1], 'dm');
    assert.equal(prepared[2], '42');
    assert.equal(Buffer.isBuffer(prepared[3]), true);
    assert.equal(prepared[4], 'Chaster-Strike playercard');
    assert.doesNotMatch(JSON.stringify(f.sends), new RegExp(token));
    assert.doesNotMatch(JSON.stringify(f.sends), /imageUrl|illicit\.up\.railway\.app/);
  }
});

test('unlinked accounts can ping without a session lookup and cannot read match data', async () => {
  const open = harness({ accounts: [], events: { dm: [fresh('501', '!ping')] } });
  await open.service.tick();
  assert.deepEqual(open.answers, [['ping', '76561198000000000', true]]);
  const closed = harness({ accounts: [], events: { dm: [fresh('502', '!status')] }, answer: () => { throw new Error('should not answer'); } });
  await closed.service.tick();
  assert.equal(closed.answers.length, 0);
  assert.match(closed.sends[0][2], new RegExp(LINK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('open commands for an unlinked id do not query match tables', async () => {
  const service = createCommands({ pool: { query: async () => { throw new Error('queried'); } }, enabled: () => true, transport: async () => ({ commands: [] }) });
  for (const command of ['help', 'ping', 'links']) assert.equal((await service.answer(command, '76561198000000000', false)).includes('queried'), false);
});

test('non-steam Omerta accounts resolve through the linked Steam identity', async () => {
  const f = harness({ accounts: [{ account_id: 'discord:123' }], steamLinks: [{ provider_user_id: steamId }], events: { dm: [fresh('601', '!queue')] } });
  await f.service.tick();
  assert.equal(f.answers[0][1], steamId);
  assert.ok(f.writes.some(([sql]) => sql.includes("provider='steam'")));
});

test('ambiguous or banned links are not guessed', async () => {
  const f = harness({ accounts: [{ account_id: steamId }, { account_id: '76561198000000002' }], events: { dm: [fresh('701', '!rank')] } });
  await f.service.tick();
  assert.equal(f.answers.length, 0);
  assert.match(f.sends[0][2], /Link X/);
});

test('command failures stay generic and a duplicate event cannot apply twice', async () => {
  const events = { dm: [fresh('801', '!cards on')] };
  const first = harness({ events, answerError: new Error('SECRET') });
  await first.service.tick();
  assert.match(first.sends[0][2], /could not be verified/);
  assert.doesNotMatch(JSON.stringify(first.sends) + JSON.stringify(first.writes), /SECRET/);
  const second = harness({ events, answer: command => command === 'cards on' ? 'Cards: on. Saved.' : 'no' });
  await second.service.tick();
  await second.service.tick();
  assert.deepEqual(second.answers.map(row => row[0]), ['cards on']);
});

test('a rate limit stops the page and backs off without retrying the claimed command', async () => {
  const limit = Object.assign(new Error('Xwitter connection unavailable.'), { reason: 'rate_limited', retryable: true });
  const f = harness({ events: { dm: [fresh('901', '!status'), fresh('902', '!queue')] }, failDm: limit });
  await f.service.tick();
  assert.equal(f.answers.length, 1);
  f.clock.now += 1000;
  await f.service.tick();
  assert.equal(f.reads(), 1);
  f.clock.now += 16 * 60 * 1000;
  await f.service.tick();
  assert.equal(f.reads(), 3);
  assert.equal(f.answers.length, 1);
});

test('six commands per minute are kept and stale, own, and disconnected events are ignored', async () => {
  const events = { dm: Array.from({ length: 7 }, (_, index) => fresh(String(1000 + index), '!ping')) };
  events.dm.push({ ...fresh('1100', '!ping', '987'), created_at: new Date().toISOString() });
  events.dm.push({ ...fresh('1101', '!ping'), created_at: new Date(Date.now() - 600000).toISOString() });
  const f = harness({ events });
  await f.service.tick();
  assert.equal(f.answers.length, 6);
  const offline = harness({ connected: false, events: { dm: [fresh('1200', '!ping')] } });
  await offline.service.tick();
  assert.equal(offline.reads(), 0);
  const paused = harness({ enabled: false, events: { dm: [fresh('1201', '!ping')] } });
  await paused.service.tick();
  assert.equal(paused.reads(), 0);
});

test('public feedback is not copied, and DM feedback is stored and forwarded without a public post', async () => {
  const mention = harness({ events: { mention: [fresh('1301', '@ChasterStrike !feedback SECRETTOKEN')] } });
  await mention.service.tick();
  assert.equal(mention.sends[0][2], FEEDBACK_PUBLIC);
  assert.doesNotMatch(JSON.stringify(mention.sends) + JSON.stringify(mention.writes), /SECRETTOKEN/);
  assert.equal(mention.writes.some(([sql]) => sql.startsWith('INSERT INTO chasterstrike_x_feedback')), false);
  const dm = harness({ feedbackUserId: '555', events: { dm: [fresh('1302', '!feedback The queue felt slow.')] } });
  await dm.service.tick();
  assert.ok(dm.writes.some(([sql, args]) => sql.startsWith('INSERT INTO chasterstrike_x_feedback') && args[2] === 'The queue felt slow.' && args[1] === steamId));
  assert.deepEqual(dm.sends[0].slice(0, 2), ['dm', '555']);
  assert.match(dm.sends[0][2], /steamcommunity\.com\/profiles\/76561198000000001/);
  assert.match(dm.sends[0][2], /The queue felt slow/);
  assert.equal(dm.sends[1][2], FEEDBACK_OK);
  assert.equal(dm.sends.some(row => row[0] === 'reply'), false);
});

test('a closed DM inbox does not fall back to a public match report', async () => {
  const denied = Object.assign(new Error('Xwitter connection unavailable.'), { reason: 'permission_denied' });
  const f = harness({ events: { mention: [fresh('1401', '!matches')] }, failDm: denied, answer: () => '1. Mirage · private score' });
  await f.service.tick();
  assert.equal(f.sends.at(-1)[2], DM_BLOCKED);
  assert.doesNotMatch(JSON.stringify(f.sends.filter(row => row[0] === 'reply')), /Mirage|private score/);
});

test('inbox reads and replies stay on fixed X endpoints and cannot post an unthreaded tweet', async () => {
  const calls = [];
  const response = data => ({ ok: true, json: async () => data, text: async () => JSON.stringify(data), body: (async function* () { yield Buffer.from(JSON.stringify(data)); })() });
  const fetchImpl = async (url, options) => { calls.push([url, options]); return response(url.includes('/mentions') ? { data: [], meta: {} } : url.includes('/dm_events') ? { data: [], meta: {} } : { data: { id: '333', dm_event_id: '444' } }); };
  const pool = { query: async sql => ({ rows: sql.startsWith('SELECT') ? [{ grant_cipher: JSON.stringify({ accessToken: 'secret-token', refreshToken: 'secret-refresh', botId: '987', expiresAt: Date.now() + 999999, scopes: 'users.read tweet.read tweet.write dm.read dm.write media.write offline.access' }) }] : [] }) };
  const bot = createXClient({ pool, encrypt: value => value, decrypt: value => value, clientId: 'client', clientSecret: 'PRIVATE', callbackUrl: 'https://omerta.chat/auth/x/callback', fetchImpl });
  await bot.readInbox('mention', '123');
  await bot.readInbox('dm');
  await bot.sendText('reply', '42', 'Pong', '555');
  assert.match(calls[0][0], /\/2\/users\/987\/mentions\?/);
  assert.match(calls[0][0], /since_id=123/);
  assert.match(calls[1][0], /\/2\/dm_events\?/);
  assert.match(calls[1][0], /event_types=MessageCreate/);
  const reply = JSON.parse(calls[2][1].body);
  assert.equal(reply.reply.in_reply_to_tweet_id, '555');
  assert.equal(reply.text, 'Pong');
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE|secret-refresh/);
  await assert.rejects(bot.sendText('reply', '42', 'x'.repeat(281), '555'), error => error.reason === 'invalid_request' && calls.length === 3);
  await assert.rejects(bot.readInbox('mention', 'not-an-id'));
});
