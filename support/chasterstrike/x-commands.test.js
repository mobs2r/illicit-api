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
  const sends = [], answers = [], writes = [], calls = [];
  const inbound = new Set();
  const cursors = {};
  const clock = { now: options.now || Date.now() };
  const pool = { query: async (sql, args) => {
    writes.push([sql, args]);
    if (sql.startsWith('SELECT since_id')) return { rows: cursors[args[0]] ? [cursors[args[0]]] : [] };
    if (sql.startsWith('INSERT INTO chasterstrike_x_cursors')) {
      cursors[args[0]] = { since_id: args[1], since_honored: args[2] };
      return { rows: [] };
    }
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
    readInbox: async (kind, sinceId, pageToken, maxResults) => {
      reads += 1;
      const call = { kind, sinceId, pageToken, maxResults };
      calls.push(call);
      if (options.readError) throw options.readError;
      if (options.inbox) return options.inbox(kind, sinceId, pageToken, maxResults);
      const data = (options.events || {})[kind] || [];
      const meta = options.omitNewest ? {} : { newest_id: data[0]?.id };
      return { botId: '987', data, meta };
    },
    sendText: async (...args) => {
      sends.push(args);
      if (options.shouldFail?.(...args)) throw options.failDm;
      if (options.failDm && !options.shouldFail && args[0] === 'dm') throw options.failDm;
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
    ensureSchema: async () => {}, enabled: () => options.enabled !== false, feedbackUserId: options.feedbackUserId, now: () => clock.now,
    pollSeconds: options.pollSeconds, idleSeconds: options.idleSeconds,
    inboxEnabled: () => options.inboxEnabled !== false
  });
  return { service, sends, answers, writes, cursors, calls, clock, reads: () => reads };
}
const fresh = (id, text, user = '42', at = Date.now()) => ({ id, text, sender_id: user, author_id: user, created_at: new Date(at).toISOString() });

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
  assert.doesNotMatch(LINK, /omerta\.chat/);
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
  assert.equal(second.reads(), 2);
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
  const start = Date.now();
  const names = ['!ping', '!status', '!help', '!links', '!queue', '!rank', '!stats'];
  const events = { dm: names.map((text, index) => fresh(String(1000 + index), text, '42', start - 24000 + index * 4000)) };
  events.dm.push(fresh('1100', '!ping', '987', start));
  events.dm.push(fresh('1101', '!links', '42', start - 600000));
  const f = harness({ now: start, events });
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
  await bot.readInbox('mention', '123', undefined, 1);
  await bot.readInbox('dm', '9', undefined, 10);
  await bot.sendText('reply', '42', 'Pong', '555');
  assert.match(calls[0][0], /\/2\/users\/987\/mentions\?/);
  assert.match(calls[0][0], /since_id=123/);
  assert.match(calls[0][0], /max_results=5/);
  assert.match(calls[1][0], /\/2\/dm_events\?/);
  assert.match(calls[1][0], /event_types=MessageCreate/);
  assert.match(calls[1][0], /max_results=1/);
  assert.doesNotMatch(calls[1][0], /since_id=/);
  assert.match(calls[2][0], /max_results=5/);
  assert.match(calls[3][0], /max_results=10/);
  assert.match(calls[3][0], /since_id=9/);
  const reply = JSON.parse(calls[4][1].body);
  assert.equal(reply.reply.in_reply_to_tweet_id, '555');
  assert.equal(reply.text, 'Pong');
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE|secret-refresh/);
  await assert.rejects(bot.sendText('reply', '42', 'x'.repeat(281), '555'), error => error.reason === 'invalid_request' && calls.length === 5);
  await assert.rejects(bot.readInbox('mention', 'not-an-id'));
});

test('a rejected DM since_id keeps its HTTP status', async () => {
  const fetchImpl = async () => ({ ok: false, status: 400, body: { cancel() {} } });
  const pool = { query: async sql => ({ rows: sql.startsWith('SELECT') ? [{ grant_cipher: JSON.stringify({ accessToken: 'secret-token', refreshToken: 'secret-refresh', botId: '987', expiresAt: Date.now() + 999999, scopes: 'users.read tweet.read tweet.write dm.read dm.write media.write offline.access' }) }] : [] }) };
  const bot = createXClient({ pool, encrypt: value => value, decrypt: value => value, clientId: 'client', clientSecret: 'PRIVATE', callbackUrl: 'https://omerta.chat/auth/x/callback', fetchImpl });
  await assert.rejects(bot.readInbox('dm', '123', undefined, 1), error => error.status === 400 && error.reason === 'provider_error' && !/secret/.test(String(error)));
});

test('DM cursors advance from event ids when newest_id is absent and are not reread', async () => {
  const f = harness({ omitNewest: true, events: { dm: [fresh('1501', '!ping'), fresh('1502', 'hello')] } });
  await f.service.tick();
  assert.equal(f.cursors.dm.since_id, '1502');
  assert.equal(f.cursors.dm.since_honored, true);
  assert.equal(f.answers.length, 1);
  assert.equal(f.calls[0].maxResults, 10);
  assert.equal(f.calls[0].sinceId, undefined);
  f.clock.now += 60000;
  await f.service.tick();
  assert.equal(f.answers.length, 1);
  assert.equal(f.calls.filter(call => call.kind === 'dm').at(-1).sinceId, '1502');
  assert.equal(f.reads(), 4);
});

test('already seen rows are not answered, and a since_id that still returns them shrinks the next page', async () => {
  const start = Date.now();
  const f = harness({
    now: start,
    events: {
      dm: [fresh('1800', '!ping', '42', start - 140000), fresh('1900', '!ping', '42', start - 130000)],
      mention: [fresh('2800', '@ChasterStrike !ping', '42', start - 10000), fresh('2900', '@ChasterStrike !ping', '42', start)]
    }
  });
  f.cursors.dm = { since_id: '1800', since_honored: true };
  f.cursors.mention = { since_id: '2800', since_honored: true };
  await f.service.tick();
  assert.equal(f.answers.length, 2);
  assert.equal(f.cursors.dm.since_id, '1900');
  assert.equal(f.cursors.dm.since_honored, false);
  assert.equal(f.cursors.mention.since_honored, false);
  assert.equal(f.calls[0].maxResults, 10);
  assert.equal(f.calls.every(call => !call.pageToken), true);
  f.clock.now += 60000;
  await f.service.tick();
  const last = kind => f.calls.filter(call => call.kind === kind).at(-1);
  assert.equal(last('dm').maxResults, 1);
  assert.equal(last('dm').sinceId, '1900');
  assert.equal(last('mention').maxResults, 5);
  assert.equal(last('mention').sinceId, '2900');
  assert.equal(f.answers.length, 2);
});

test('a quiet inbox waits two minutes and then stretches toward five', async () => {
  const f = harness({ events: {} });
  await f.service.tick();
  assert.equal(f.reads(), 2);
  f.clock.now += 60000;
  await f.service.tick();
  assert.equal(f.reads(), 2);
  f.clock.now += 60000;
  await f.service.tick();
  assert.equal(f.reads(), 4);
  f.clock.now += 240000;
  await f.service.tick();
  assert.equal(f.reads(), 6);
  f.clock.now += 299000;
  await f.service.tick();
  assert.equal(f.reads(), 6);
  f.clock.now += 1000;
  await f.service.tick();
  assert.equal(f.reads(), 8);
});

test('the first page does not walk older history, and a full newer page reads one more page only', async () => {
  const cold = [];
  const first = harness({
    inbox(kind, sinceId, pageToken) {
      cold.push(pageToken);
      if (pageToken) return { botId: '987', data: [fresh('9999', '!ping SECRET')], meta: {} };
      const data = Array.from({ length: 10 }, (_, index) => fresh(String(4000 + index), 'hello'));
      return { botId: '987', data, meta: { result_count: 10, next_token: 'older' } };
    }
  });
  await first.service.tick();
  assert.equal(cold.includes('older'), false);
  assert.equal(first.answers.length, 0);
  const seen = [];
  const start = Date.now();
  const burst = harness({
    now: start,
    inbox(kind, sinceId, pageToken) {
      seen.push({ kind, sinceId, pageToken });
      if (kind !== 'dm') return { botId: '987', data: [], meta: {} };
      if (!pageToken) {
        const data = Array.from({ length: 10 }, (_, index) => fresh(String(3000 + index), index === 0 ? '!ping' : 'hello', '42', start + (index === 0 ? -4000 : 0)));
        return { botId: '987', data, meta: { result_count: 10, next_token: 'page-2' } };
      }
      return { botId: '987', data: [fresh('3010', '!status', '42', start)], meta: { result_count: 1, next_token: 'page-3' } };
    }
  });
  burst.cursors.dm = { since_id: '2990', since_honored: true };
  await burst.service.tick();
  assert.equal(seen.some(call => call.pageToken === 'page-2'), true);
  assert.equal(seen.some(call => call.pageToken === 'page-3'), false);
  assert.deepEqual(burst.answers.map(row => row[0]).sort(), ['ping', 'status']);
  assert.equal(burst.cursors.dm.since_id, '3010');
});

test('a DM since_id rejection retries once without it and stays on one event', async () => {
  const f = harness({
    inbox(kind, sinceId) {
      if (kind === 'dm' && sinceId) throw Object.assign(new Error('Xwitter connection unavailable.'), { reason: 'provider_error', status: 400 });
      if (kind === 'dm') return { botId: '987', data: [fresh('2100', '!ping')], meta: {} };
      return { botId: '987', data: [], meta: {} };
    }
  });
  f.cursors.dm = { since_id: '2000', since_honored: true };
  await f.service.tick();
  assert.equal(f.answers.length, 1);
  const dm = f.calls.filter(call => call.kind === 'dm');
  assert.equal(dm.length, 2);
  assert.equal(dm[0].sinceId, '2000');
  assert.equal(dm[1].sinceId, undefined);
  assert.equal(dm[1].maxResults, 1);
  f.clock.now += 60000;
  await f.service.tick();
  const later = f.calls.filter(call => call.kind === 'dm').at(-1);
  assert.equal(later.sinceId, undefined);
  assert.equal(later.maxResults, 1);
  assert.equal(f.answers.length, 1);
});

test('a failed reply does not advance past later events that were not handled', async () => {
  const state = { fail: true };
  const start = Date.now();
  const f = harness({
    now: start,
    events: { dm: [fresh('1601', '!ping', '42', start - 8000), fresh('1602', '!status', '42', start - 4000), fresh('1603', '!queue', '42', start)] },
    answer: command => command === 'status' ? 'STATUSONLY' : command === 'queue' ? 'queued' : 'pong',
    failDm: Object.assign(new Error('Xwitter connection unavailable.'), { reason: 'provider_error', retryable: true }),
    shouldFail: (...args) => state.fail && args[2] === 'STATUSONLY'
  });
  await f.service.tick();
  assert.deepEqual(f.answers.map(row => row[0]), ['ping', 'status']);
  assert.equal(f.sends.some(row => row[2] === 'queued'), false);
  assert.equal(f.cursors.dm.since_id, '1601');
  state.fail = false;
  f.clock.now += 60000;
  await f.service.tick();
  assert.deepEqual(f.answers.map(row => row[0]), ['ping', 'status', 'queue']);
  assert.equal(f.calls.filter(call => call.kind === 'dm').at(-1).sinceId, '1601');
  assert.equal(f.cursors.dm.since_id, '1603');
});

test('inbox polling and DM replies stay off unless the server flag is on', async () => {
  const f = harness({ inboxEnabled: false, events: { dm: [fresh('1701', '!ping')], mention: [fresh('1702', '!ping')] } });
  await f.service.tick();
  assert.equal(f.reads(), 0);
  assert.equal(f.sends.length, 0);
  assert.equal(f.answers.length, 0);
});

test('a public link reply names the places without a URL', async () => {
  const f = harness({ events: { mention: [fresh('1703', '@ChasterStrike !links')] } });
  await f.service.tick();
  const replies = f.sends.filter(row => row[0] === 'reply').map(row => row[2]).join('\n');
  assert.match(replies, /@ChasterStrike/);
  assert.doesNotMatch(replies, /https?:\/\/|www\.|omerta/i);
  assert.equal(f.sends.some(row => row[0] === 'dm'), false);
});

test('unknown, duplicate, and burst commands get no reply', async () => {
  const start = Date.now();
  const muted = harness({
    now: start,
    events: { dm: ['!nope', '!what', '!nope', '!ping'].map((text, index) => fresh(String(5000 + index), text, '42', start)) }
  });
  await muted.service.tick();
  assert.equal(muted.answers.length, 0);
  assert.equal(muted.sends.length, 0);
  const duplicate = harness({
    now: start,
    events: { dm: [fresh('5100', '!ping', '42', start - 5000), fresh('5101', '!ping', '42', start)] }
  });
  await duplicate.service.tick();
  assert.deepEqual(duplicate.answers.map(row => row[0]), ['ping']);
  assert.equal(duplicate.sends.length, 1);
  const cooled = harness({
    now: start,
    events: { dm: [fresh('5200', '!ping', '42', start - 1000), fresh('5201', '!status', '42', start)] }
  });
  await cooled.service.tick();
  assert.deepEqual(cooled.answers.map(row => row[0]), ['ping']);
  assert.equal(cooled.sends.length, 1);
});

test('a command flood opens the breaker and the next poll does not read', async () => {
  const start = Date.now();
  const events = { dm: Array.from({ length: 60 }, (_, index) => fresh(String(6000 + index), '!nope', '77', start)) };
  const f = harness({ now: start, events });
  await f.service.tick();
  assert.equal(f.sends.length, 0);
  assert.equal(f.answers.length, 0);
  assert.equal(f.reads(), 2);
  f.clock.now += 1000;
  await f.service.tick();
  assert.equal(f.reads(), 2);
  f.clock.now += 10 * 60 * 1000;
  await f.service.tick();
  assert.equal(f.reads(), 4);
  assert.equal(f.answers.length, 0);
});

test('mention since_id is still sent when that read fails', async () => {
  const f = harness({
    inbox(kind, sinceId) {
      if (kind === 'mention') throw Object.assign(new Error('Xwitter connection unavailable.'), { reason: 'provider_error', status: 400 });
      return { botId: '987', data: [], meta: {} };
    }
  });
  f.cursors.mention = { since_id: '50', since_honored: true };
  await f.service.tick();
  f.clock.now += 60000;
  await f.service.tick();
  const mentions = f.calls.filter(call => call.kind === 'mention');
  assert.equal(mentions.length, 2);
  assert.ok(mentions.every(call => call.sinceId === '50'));
});
