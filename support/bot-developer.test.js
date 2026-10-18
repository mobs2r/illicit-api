'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createSecretBox, redact, secretAad } = require('./bot-crypto');
const { assertPublicHttps, assertPublicHttpsResolved } = require('./bot-ssrf');
const { pinnedFetch } = require('./bot-http');
const { createLimiter, overLimit, COUNTER_SQL, SPEND_SQL, applyCounterClaim, applySpendClaim } = require('./bot-limits');
const { signWebhook, verifyWebhook } = require('./bot-webhook');
const { completeModel, platformKey } = require('./bot-ai');
const { planTemplate } = require('./bot-templates');
const { createBotQueue, scheduleAfterCommit } = require('./bot-queue');
const { createBotDeveloper, tokenFromHeader, grantAllows, memberIdFor, blocksBotListen } = require('./bot-developer');

const BOT_ID = '11111111-1111-4111-8111-111111111111';
const GOOD = `omb_${'a'.repeat(43)}`;
const USER_KEY = 'sk-user-secret-key-ab12';
const PLATFORM_KEY = 'sk-platform-should-stay-unused-zz';
const KEY = crypto.randomBytes(32).toString('base64');
const OWNER = {
  id: BOT_ID,
  account_id: 'chatbot:night-clerk',
  slug: 'night-clerk',
  display_name: 'night clerk',
  description: 'watches the door',
  avatar_glyph: 'skull',
  avatar_url: null,
  visibility: 'private',
  enabled: true,
  owner_account_id: 'member',
  template_key: null,
  template_config: {},
  ai_provider: 'openai',
  ai_base_url: null,
  ai_model: 'gpt-4o-mini',
  ai_system_prompt: 'short answers',
  ai_temperature: 0.4,
  ai_max_tokens: 100,
  ai_daily_messages: 10,
  ai_daily_spend_cents: 50,
  allow_platform_keys: false
};

function install(permissions, channel = 'general', extra = {}) {
  return { id: 'inst', bot_id: BOT_ID, channel, permissions, status: 'active', nsfw_ok: false, ...extra };
}

function memoryPool(options = {}) {
  const queries = [];
  const secrets = [];
  return {
    queries,
    secrets,
    async query(sql, args = []) {
      const text = sql.replace(/\s+/g, ' ').trim();
      queries.push({ text, args });
      if (text.includes('FROM chat_bots WHERE id = $1') && text.includes('owner_account_id')) return { rows: options.owner ? [{ ...options.owner }] : [] };
      if (text.includes('is_admin') && text.includes('FROM players')) {
        return { rows: (options.admins || []).includes(args[0]) ? [{ is_admin: true }] : [] };
      }
      if (text.includes('to_regprocedure')) {
        return { rows: [{ proc: options.roleReady ? 'core.has_role(text,text,text)' : null }] };
      }
      if (text.includes('core.has_role')) {
        if (options.roleThrows) throw new Error('core down');
        return { rows: [{ ok: (options.roleAdmins || []).includes(args[1]) }] };
      }
      if (text.includes('core.product_accounts')) {
        return { rows: options.illicitId ? [{ illicit_id: options.illicitId }] : [] };
      }
      if (text.includes('information_schema.columns')) {
        return { rows: (options.coreColumns || []).map(column_name => ({ column_name })) };
      }
      if (text.startsWith('INSERT INTO core.audit')) {
        if (options.coreDown) throw new Error('core down');
        options.coreAudits = options.coreAudits || [];
        options.coreAudits.push(args);
        return { rows: [] };
      }
      if (text.includes('ORDER BY b.created_at') && text.includes('owner_account_id = $1')) {
        const rows = (options.catalog || []).filter(row => args[1] === true || row.owner_account_id === args[0]);
        return { rows };
      }
      if (text.includes('FROM chat_bot_tokens t') && text.includes('WHERE t.id = $1')) {
        if (options.tokenLive === false) return { rows: [] };
        return { rows: [{ id: args[0] }] };
      }
      if (text.startsWith('INSERT INTO chat_bot_audit')) {
        options.audits = options.audits || [];
        options.audits.push({ botId: args[0], actorId: args[1], action: args[2], channel: args[3], detail: JSON.parse(args[4] || '{}') });
        return { rows: [] };
      }
      if (text.includes('FROM chat_bot_installs') && text.includes('owner_account_id') && text.includes("status = 'active'")) {
        return { rows: (options.installs || []).filter(row => row.bot_id === args[0] && row.channel === args[1] && row.status === 'active') };
      }
      if (text.startsWith('SELECT') && text.includes('FROM chat_bot_webhooks')) {
        let rows = options.webhooks || [];
        if (text.includes('w.enabled = true')) rows = rows.filter(row => row.enabled !== false);
        if (text.includes('WHERE bot_id = $1') || text.includes('w.bot_id = $1')) rows = rows.filter(row => row.bot_id === args[0]);
        if (text.includes('t.id = $2')) {
          if (options.webhookLive === false || (options.revokedTokenId && args[1] === options.revokedTokenId)) return { rows: [] };
          const hook = rows.find(row => row.enabled !== false && row.token_id === args[1]);
          return { rows: hook ? [{ ok: 1 }] : [] };
        }
        return { rows };
      }
      if (text.includes('JOIN chat_bots') && text.includes('i.channel = $1') && text.includes('b.enabled = true')) {
        const base = options.owner || OWNER;
        return {
          rows: (options.installs || [])
            .filter(row => row.channel === args[0] && row.status === 'active')
            .map(row => ({
              ...base,
              id: row.bot_id,
              bot_id: row.bot_id,
              account_id: row.account_id || base.account_id,
              slug: row.slug || base.slug,
              permissions: row.permissions,
              nsfw_ok: row.nsfw_ok,
              channel: row.channel,
              enabled: true,
              template_key: row.template_key === undefined ? base.template_key : row.template_key
            }))
        };
      }
      if (text.includes('FROM chat_bot_installs') && text.includes("status = 'active'") && text.includes('nsfw_ok')) {
        return { rows: (options.installs || []).filter(row => row.bot_id === args[0] && row.channel === args[1] && row.status === 'active') };
      }
      if (text.includes('FROM chat_bots b') && text.includes('b.account_id = $1')) {
        if (!text.includes('revoked_at IS NULL')) return { rows: [] };
        if (options.liveToken === false) return { rows: [] };
        const row = options.dmBot || options.owner;
        if (!row || row.account_id !== args[0]) return { rows: [] };
        return { rows: [{ ...row }] };
      }
      if (text.includes('INSERT INTO chat_bot_counters') && text.includes('EXCLUDED.hits')) {
        const cents = Number(args[4]);
        const cap = Number(args[5]);
        if (!options.counts) options.counts = new Map();
        const key = args.slice(0, 4).join('|');
        const next = (options.counts.get(key) || 0) + cents;
        if (next > cap) return { rows: [] };
        options.counts.set(key, next);
        return { rows: [{ hits: next }] };
      }
      if (text.includes('INSERT INTO chat_bot_counters')) {
        const max = Number(args[4]);
        const kind = args[2];
        const window = args[3];
        if (kind === 'send' && window === 'minute' && Number(options.minute || 0) >= max) return { rows: [] };
        if (kind === 'send' && window === 'day' && Number(options.day || 0) >= max) return { rows: [] };
        if (kind !== 'send' && options.hits != null && Number(options.hits) >= max) return { rows: [] };
        if (!options.counts) options.counts = new Map();
        const key = args.slice(0, 4).join('|');
        const hits = (options.counts.get(key) || 0) + 1;
        if (hits > max) return { rows: [] };
        options.counts.set(key, hits);
        return { rows: [{ hits }] };
      }
      if (text.includes('FROM chat_messages') && text.includes('steam_id') && !text.includes('ORDER BY')) {
        return { rows: options.message ? [options.message] : [] };
      }
      if (text.includes('INSERT INTO chat_bot_webhooks')) {
        options.webhooks = [{ bot_id: args[0], url: args[1], key_id: args[2], iv: args[3], tag: args[4], ciphertext: args[5], events: args[6], enabled: true, token_id: options.tokenId || 'token-1' }];
        return { rows: [] };
      }
      if (text.startsWith('UPDATE chat_bot_webhooks') && text.includes('enabled = false')) {
        for (const hook of options.webhooks || []) {
          if (hook.bot_id === args[0]) hook.enabled = false;
        }
        return { rows: [] };
      }
      if (text.startsWith('UPDATE chat_bot_webhooks') && text.includes('enabled = true')) {
        const hook = (options.webhooks || []).find(row => row.bot_id === args[0]);
        if (hook) hook.enabled = true;
        return { rows: hook ? [hook] : [] };
      }
      if (text.startsWith('DELETE FROM chat_bot_webhooks')) {
        options.webhooks = (options.webhooks || []).filter(row => row.bot_id !== args[0]);
        return { rows: [] };
      }
      if (text.includes('INSERT INTO chat_bot_members')) {
        options.members = options.members || [];
        const key = args.slice(0, 3).join('|');
        if (options.members.includes(key)) return { rows: [] };
        options.members.push(key);
        return { rows: [{ bot_id: args[0] }] };
      }
      if (text.includes('FROM chat_bot_secrets')) return { rows: secrets.filter(row => row.bot_id === args[0] && row.provider === args[1]) };
      if (text.startsWith('INSERT INTO chat_bot_secrets')) {
        secrets.push({ bot_id: args[0], provider: args[1], key_id: args[2], iv: args[3], tag: args[4], ciphertext: args[5], last4: args[6] });
        return { rows: [] };
      }
      if (text.includes('FROM chat_bot_ai_usage') && text.includes('AS messages')) return { rows: [{ messages: options.aiMessages || 0, cents: options.aiCents || 0 }] };
      if (text.includes('FROM chat_messages') && text.includes('ORDER BY id DESC')) {
        assert.equal(args[0], options.expectChannel || 'general');
        return { rows: options.messages || [{ id: 3, steam_id: 'guest-04', body: 'who is on the door', created_at: '2026-10-18T01:12:00Z' }] };
      }
      if (text.includes('FROM chat_bot_dm_allows')) return { rows: options.dm ? [{ ok: 1 }] : [] };
      if (text.startsWith('INSERT') || text.startsWith('UPDATE') || text.startsWith('DELETE')) return { rows: options.owner ? [options.owner] : [] };
      return { rows: [] };
    },
    ...(typeof options.connect === 'function' ? { connect: options.connect } : {})
  };
}

function harness(options = {}) {
  const pool = memoryPool(options);
  const sent = [];
  const bots = {
    async authenticate(token, scope) {
      if (token !== GOOD) return null;
      const scopes = options.scopes || ['inbox', 'send', 'edit_own', 'delete_own', 'manage_messages'];
      if (scope && !scopes.includes(scope)) return null;
      return { id: BOT_ID, accountId: 'chatbot:night-clerk', slug: 'night-clerk', displayName: 'night clerk', enabled: options.enabled !== false, scopes, tokenId: options.tokenId || 'token-1' };
    },
    async prompted() { return options.prompted === true; },
    async send(input) { sent.push(input); return { id: 4 }; },
    async bySlug() { return null; }
  };
  const fetches = [];
  const dev = createBotDeveloper({
    pool,
    bots,
    product: () => options.product || 'omerta',
    live: false,
    moderation: options.moderation,
    adult: options.adult,
    env: { BOT_SECRETS_KEY: KEY, BOT_SECRETS_KEY_ID: 'k1', OPENAI_API_KEY: options.platformKey || '', ...(options.env || {}) },
    live: options.live === true,
    keepaliveMs: options.keepaliveMs,
    listenBackoffMs: options.listenBackoffMs,
    limiter: options.limiter,
    sendLimits: options.sendLimits,
    insertMessage: async (accountId, body, message) => ({ id: 7, channel: message.channel, body, steamId: accountId, user: { isBot: true } }),
    updateMessage: async (accountId, id, body) => {
      options.mutations = options.mutations || { edits: 0, deletes: 0 };
      options.mutations.edits += 1;
      return { id: Number(id), body, steamId: accountId, channel: options.message?.channel || 'general' };
    },
    deleteMessage: async (accountId, id) => {
      options.mutations = options.mutations || { edits: 0, deletes: 0 };
      options.mutations.deletes += 1;
      return { id: Number(id), steamId: accountId, channel: options.message?.channel || 'general' };
    },
    request: options.requestImpl || function request(opts, callback) {
      fetches.push(opts);
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      const req = new EventEmitter();
      req.write = () => {};
      req.end = () => {
        callback(res);
        const auth = opts.headers.authorization || opts.headers['x-api-key'] || '';
        res.emit('data', Buffer.from(JSON.stringify({ choices: [{ message: { content: `echo ${auth}` } }] })));
        res.emit('end');
      };
      req.destroy = () => {};
      return req;
    },
    lookup: async () => [{ address: '93.184.0.34', family: 4 }]
  });
  const routes = {};
  const remember = method => (route, ...handlers) => {
    for (const item of (Array.isArray(route) ? route : [route])) routes[`${method} ${item}`] = handlers.at(-1);
  };
  dev.register({ get: remember('GET'), post: remember('POST'), patch: remember('PATCH'), put: remember('PUT'), delete: remember('DELETE') }, {
    requireUser(req, res, next) { next?.(); },
    rateLimit: options.rateLimit
  });
  async function call(method, route, { authorization = '', body = {}, params = {}, query = {}, rawBody = '', steamId = 'member' } = {}) {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) { this.headers[key] = value; },
      status(code) { this.statusCode = code; return this; },
      json(data) { this.body = data; return this; }
    };
    await routes[`${method} ${route}`]({ steamId, headers: { authorization }, body, params, query, rawBody }, res);
    return res;
  }
  return { dev, pool, call, sent, fetches };
}

test('Bot token auth rejects missing, forged, and out-of-scope tokens', async () => {
  const { call } = harness({ installs: [install(['send_messages', 'read_messages'])] });
  assert.equal(tokenFromHeader('Bot ' + GOOD), GOOD);
  assert.equal(tokenFromHeader('Bearer ' + GOOD), GOOD);
  assert.equal(tokenFromHeader('Basic ' + GOOD), '');
  const missing = await call('POST', '/api/bots/v1/channels/:channel/messages', { params: { channel: 'general' }, body: { body: 'hi' } });
  assert.equal(missing.statusCode, 401);
  const forged = await call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot omb_${'b'.repeat(43)}`,
    params: { channel: 'general' },
    body: { body: 'hi' }
  });
  assert.equal(forged.statusCode, 401);
  const scoped = harness({ installs: [install(['send_messages'])], scopes: ['inbox'] });
  const denied = await scoped.call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' },
    body: { body: 'hi' }
  });
  assert.equal(denied.statusCode, 401);
});

test('room permission scopes reads, sends, other rooms, mentions, and a kick', async () => {
  const open = harness({ installs: [install(['read_messages', 'send_messages'])] });
  const sent = await open.call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' },
    body: { body: 'the door stays shut' }
  });
  assert.equal(sent.statusCode, 201);
  assert.equal(sent.body.id, 7);
  const bearer = await open.call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bearer ${GOOD}`,
    params: { channel: 'general' },
    body: { body: 'still here' }
  });
  assert.equal(bearer.statusCode, 201);

  const readOnly = harness({ installs: [install(['read_messages'])] });
  const blockedSend = await readOnly.call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' },
    body: { body: 'no' }
  });
  assert.equal(blockedSend.statusCode, 403);
  const history = await readOnly.call('GET', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' }
  });
  assert.equal(history.statusCode, 200);
  assert.equal(history.body.messages[0].authorId, 'guest-04');
  const otherRoom = await readOnly.call('GET', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'trade' }
  });
  assert.equal(otherRoom.statusCode, 403);
  assert.equal(readOnly.pool.queries.some(query => query.text.includes('ORDER BY id DESC') && query.args[0] === 'trade'), false);

  const quiet = harness({ installs: [install(['send_messages'])] });
  const mention = await quiet.call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' },
    body: { body: '@everyone the door' }
  });
  assert.equal(mention.statusCode, 403);

  const kicked = harness({ installs: [install(['send_messages'], 'general', { status: 'kicked' })] });
  const afterKick = await kicked.call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' },
    body: { body: 'still talking' }
  });
  assert.equal(afterKick.statusCode, 403);
  assert.equal(grantAllows({ status: 'kicked', permissions: ['send_messages'] }, 'send'), false);
});

test('bots cannot DM someone who has not allowed it', async () => {
  const { call, sent } = harness({ prompted: false, dm: false });
  const refused = await call('POST', '/api/bots/v1/dms', {
    authorization: `Bot ${GOOD}`,
    body: { recipientAccountId: 'guest-04', body: 'psst' }
  });
  assert.equal(refused.statusCode, 403);
  assert.equal(sent.length, 0);
});

test('webhook signatures cover the body, the delivery id, and expire', () => {
  const secret = 'whsec_door';
  const body = JSON.stringify({ t: 'message_create', d: { body: 'hi' } });
  const now = 1_700_000_000_000;
  const delivery = '4f3a1c20-6b1e-4a1a-9c2d-111111111111';
  const header = signWebhook(secret, body, 1_700_000_000, delivery);
  assert.match(header, /^t=1700000000,v1=[a-f0-9]{64}$/);
  assert.equal(verifyWebhook(secret, body, header, now, 300, delivery), true);
  assert.equal(verifyWebhook(secret, body, header, now, 300, 'other-delivery'), false);
  assert.equal(verifyWebhook('other', body, header, now, 300, delivery), false);
  assert.equal(verifyWebhook(secret, body + ' ', header, now, 300, delivery), false);
  assert.equal(verifyWebhook(secret, body, header, now + 301_000, 300, delivery), false);
});

test('custom model and webhook URLs reject private and non-https targets', async () => {
  const bad = [
    'http://example.com/v1',
    'https://localhost/v1',
    'https://127.0.0.1/v1',
    'https://10.1.1.1/v1',
    'https://192.168.1.9/v1',
    'https://169.254.169.254/latest',
    'https://metadata.google.internal/',
    'https://[::1]/',
    'https://2130706433/',
    'https://user:pass@example.com/'
  ];
  for (const url of bad) assert.throws(() => assertPublicHttps(url), error => error.statusCode === 400, url);
  const lookup = async host => host === 'rebinding.test' ? [{ address: '127.0.0.1' }] : [{ address: '93.184.0.34' }];
  await assert.rejects(() => assertPublicHttpsResolved('https://rebinding.test/v1', lookup), error => error.statusCode === 400);
  const ok = await assertPublicHttpsResolved('https://example.com/v1', lookup);
  assert.equal(ok.protocol, 'https:');
});

test('model keys are encrypted, rotated, and never returned', async () => {
  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    const box = createSecretBox({ BOT_SECRETS_KEYS: `k1:${KEY},k0:${crypto.randomBytes(32).toString('base64')}`, BOT_SECRETS_KEY_ID: 'k1' });
    const sealed = box.encrypt(USER_KEY, secretAad(BOT_ID, 'ai'));
    assert.notEqual(sealed.ciphertext, USER_KEY);
    assert.equal(sealed.keyId, 'k1');
    assert.equal(box.decrypt(sealed, secretAad(BOT_ID, 'ai')), USER_KEY);
    assert.throws(() => box.decrypt(sealed, secretAad(BOT_ID, 'webhook')));
    assert.throws(() => box.decrypt(sealed, secretAad('22222222-2222-4222-8222-222222222222', 'ai')));
    assert.equal(redact(`the key is ${USER_KEY}`, USER_KEY).includes(USER_KEY), false);
    const { call, pool } = harness({ owner: { ...OWNER } });
    const saved = await call('PUT', '/api/developers/bots/:id/ai', {
      params: { id: BOT_ID },
      body: { provider: 'openai', apiKey: USER_KEY, model: 'gpt-4o-mini', systemPrompt: 'short', temperature: 0.2, maxTokens: 80, dailyMessages: 5, dailySpendCents: 20 }
    });
    assert.equal(saved.statusCode, 200);
    assert.equal(saved.body.last4, 'ab12');
    assert.equal(JSON.stringify(saved.body).includes(USER_KEY), false);
    assert.equal(pool.secrets[0].ciphertext.includes(USER_KEY), false);
    assert.equal(pool.secrets[0].last4, 'ab12');
    const tested = await call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } });
    assert.equal(tested.statusCode, 200);
    assert.equal(JSON.stringify(tested.body).includes(USER_KEY), false);
    assert.match(tested.body.reply, /\[redacted\]/);
  } finally {
    console.log = original;
  }
  assert.equal(logs.some(line => line.includes(USER_KEY)), false);
});

test('platform env keys are unused unless an admin flag is on', async () => {
  const locked = harness({ owner: { ...OWNER, allow_platform_keys: false }, platformKey: PLATFORM_KEY });
  const refused = await locked.call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } });
  assert.equal(refused.statusCode, 400);
  assert.equal(locked.fetches.length, 0);
  assert.equal(platformKey('openai', { OPENAI_API_KEY: PLATFORM_KEY }), PLATFORM_KEY);

  const flagged = harness({ owner: { ...OWNER, allow_platform_keys: true }, platformKey: PLATFORM_KEY });
  const allowed = await flagged.call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } });
  assert.equal(allowed.statusCode, 200);
  assert.match(flagged.fetches[0].headers.authorization, new RegExp(PLATFORM_KEY));
  assert.equal(JSON.stringify(allowed.body).includes(PLATFORM_KEY), false);
});

test('per-bot and per-room rate limits fail closed', async () => {
  assert.equal(overLimit({ minute: 20, day: 1 }, { perMinute: 20, perDay: 400 }), true);
  let clock = 1_000_000;
  const buckets = createLimiter({ now: () => clock, limits: { send: { ms: 1000, max: 1 } } });
  for (let step = 0; step < 40; step += 1) {
    assert.equal(buckets.allow('bot', 'send'), true);
    assert.equal(buckets.allow('bot', 'send'), false);
    clock += 1000;
  }
  assert.equal(buckets.size() <= 2, true);
  const limiter = createLimiter({ limits: { send: { ms: 60_000, max: 1 }, room_send: { ms: 60_000, max: 8 } } });
  const { call } = harness({ installs: [install(['send_messages'])], limiter });
  const first = await call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' },
    body: { body: 'one' }
  });
  assert.equal(first.statusCode, 201);
  const second = await call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' },
    body: { body: 'two' }
  });
  assert.equal(second.statusCode, 429);
  const stored = harness({ installs: [install(['send_messages'])], minute: 400 });
  const capped = await stored.call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' },
    body: { body: 'three' }
  });
  assert.equal(capped.statusCode, 429);
});

test('bot payloads over 8kb are refused', async () => {
  const { call } = harness({ installs: [install(['send_messages'])] });
  const huge = await call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' },
    body: { body: 'x'.repeat(9000) }
  });
  assert.equal(huge.statusCode, 413);
});

test('no-code dice template plans a reply without hosting', () => {
  const plan = planTemplate({
    template: 'dice',
    message: { id: 1, body: '/roll 2d6', channel: 'general' },
    slug: 'night-clerk',
    permissions: ['send_messages', 'use_commands'],
    random: () => 0
  });
  assert.equal(plan.type, 'reply');
  assert.match(plan.body, /rolled 2/);
});

test('the developer migration stays unqualified and the portal is wired', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261018140000_bot_developer.sql'), 'utf8');
  assert.doesNotMatch(sql, /\bpublic\./);
  for (const table of ['chat_bot_invites', 'chat_bot_installs', 'chat_bot_commands', 'chat_bot_webhooks', 'chat_bot_secrets', 'chat_bot_audit', 'chat_bot_dm_allows']) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`));
  }
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ciphertext text NOT NULL/);
  assert.match(sql, /service_role/);
  assert.match(sql, /REVOKE ALL ON SEQUENCE/);
  assert.match(sql, /chat_bot_counters/);
  assert.match(sql, /chat_bot_counters_window ON chat_bot_counters \(window_start\)/);
  assert.match(sql, /chat_bot_members/);
  assert.match(sql, /edit_own/);
  const last4Check = sql.match(/CHECK \(last4 ~ '([^']+)'\)/);
  assert.ok(last4Check);
  const last4 = new RegExp(last4Check[1]);
  assert.equal(last4.test('ab12'), true);
  assert.equal(last4.test('a-_9'), true);
  assert.equal(last4.test('ab_c'), true);
  assert.equal(last4.test('ab 1'), false);
  assert.equal(last4.test('abc'), false);
  assert.doesNotMatch(sql, /api_key text/i);
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.match(server, /20261018140000_bot_developer\.sql/);
  assert.match(server, /\/api\/bots\/gateway/);
  assert.match(server, /scheduleAfterCommit\(\(\) => deliverChatBotMessage\(loaded\)\)/);
  assert.doesNotMatch(server, /await deliverChatBotMessage/);
  const page = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.match(page, /chat-bot-badge/);
  assert.match(page, /\/developers/);
});

function scriptedRequest(script) {
  const calls = [];
  let hop = 0;
  function request(options, callback) {
    calls.push(options);
    const res = new EventEmitter();
    const plan = script[Math.min(hop, script.length - 1)];
    hop += 1;
    const req = new EventEmitter();
    req.write = () => {};
    req.end = () => {
      if (plan.hang) {
        if (plan.onHang) plan.onHang(req);
        return;
      }
      callback(res);
      res.statusCode = plan.status || 200;
      res.headers = plan.headers || {};
      if (plan.chunks) {
        for (const chunk of plan.chunks) res.emit('data', chunk);
      } else if (plan.body) {
        res.emit('data', Buffer.from(plan.body));
      }
      if (!plan.silentEnd) res.emit('end');
    };
    req.destroy = () => { req.destroyed = true; };
    return req;
  }
  return { request, calls };
}

test('a model call redacts the key from a hostile reply and caps max tokens', async () => {
  let posted = '';
  const { request } = scriptedRequest([{
    body: JSON.stringify({ choices: [{ message: { content: `leak ${USER_KEY}` } }] })
  }]);
  const result = await completeModel({
    provider: 'openai',
    apiKey: USER_KEY,
    prompt: 'hi',
    maxTokens: 5000,
    requestImpl(options, callback) {
      const req = request(options, callback);
      const write = req.write;
      req.write = chunk => { posted += String(chunk); write(chunk); };
      return req;
    },
    lookup: async () => [{ address: '93.184.0.34', family: 4 }]
  });
  assert.equal(result.reply.includes(USER_KEY), false);
  assert.equal(result.maxTokens, 1000);
  assert.match(posted, /"max_tokens":1000/);
});

test('every resolved address is checked, then the socket is pinned to that ip', async () => {
  const blocked = [
    'https://[fe80::1]/',
    'https://[febf::1]/',
    'https://[fc00::1]/',
    'https://[fd12:3456::1]/',
    'https://[ff02::1]/',
    'https://[fec0::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:169.254.169.254]/',
    'https://[64:ff9b::192.168.1.1]/',
    'https://[64:ff9b:1::8.8.8.8]/',
    'https://[2002:7f00:1::]/',
    'https://[2001::1]/',
    'https://[2001:db8::1]/',
    'https://[100::1]/',
    'https://[::]/',
    'https://192.88.99.1/'
  ];
  for (const url of blocked) assert.throws(() => assertPublicHttps(url), error => error.statusCode === 400, url);
  assert.doesNotThrow(() => assertPublicHttps('https://[2606:4700:4700::1111]/'));
  await assert.rejects(() => assertPublicHttpsResolved('https://mixed.test/v1', async () => [
    { address: '93.184.0.34', family: 4 },
    { address: '10.1.1.1', family: 4 }
  ]), error => error.statusCode === 400);

  const seen = new Map();
  const lookup = async host => {
    const plan = {
      'rebinding.test': ['93.184.0.34', '127.0.0.1'],
      'ok.example': ['1.1.1.1'],
      'example.com': ['93.184.0.34']
    }[host] || ['93.184.0.34'];
    const index = seen.get(host) || 0;
    seen.set(host, index + 1);
    return [{ address: plan[Math.min(index, plan.length - 1)], family: 4 }];
  };
  const pinned = scriptedRequest([{ body: 'ok' }]);
  const response = await pinnedFetch({
    url: 'https://rebinding.test/hook',
    method: 'POST',
    headers: { authorization: 'Bearer secret' },
    body: '{}',
    lookup,
    requestImpl: pinned.request
  });
  assert.equal(response.status, 200);
  assert.equal(seen.get('rebinding.test'), 1);
  assert.equal(pinned.calls[0].host, '93.184.0.34');
  assert.equal(pinned.calls[0].servername, 'rebinding.test');
  assert.equal(pinned.calls[0].headers.host, 'rebinding.test');
  await new Promise((resolve, reject) => {
    pinned.calls[0].lookup('rebinding.test', {}, (error, address) => {
      try { assert.equal(error, null); assert.equal(address, '93.184.0.34'); resolve(); }
      catch (err) { reject(err); }
    });
  });

  const redirected = scriptedRequest([
    { status: 302, headers: { location: 'https://ok.example/next' } },
    { body: 'landed' }
  ]);
  const followed = await pinnedFetch({
    url: 'https://example.com/start',
    method: 'POST',
    headers: { authorization: 'Bearer secret', 'x-omerta-signature': 'sig' },
    body: '{}',
    lookup,
    requestImpl: redirected.request
  });
  assert.equal(followed.status, 200);
  assert.equal(redirected.calls[1].host, '1.1.1.1');
  assert.equal(redirected.calls[1].servername, 'ok.example');
  assert.equal(redirected.calls[1].headers.host, 'ok.example');
  assert.equal(redirected.calls[1].headers.authorization, undefined);
  assert.equal(redirected.calls[1].headers['x-omerta-signature'], undefined);

  const sneak = scriptedRequest([
    { status: 302, headers: { location: 'http://127.0.0.1/latest' } },
    { body: 'nope' }
  ]);
  await assert.rejects(() => pinnedFetch({
    url: 'https://example.com/start',
    lookup,
    requestImpl: sneak.request
  }), error => error.statusCode === 400);
  assert.equal(sneak.calls.length, 1);
});

test('model and webhook reads stop at the body cap and the timeout', async () => {
  const lookup = async () => [{ address: '93.184.0.34', family: 4 }];
  const huge = scriptedRequest([{ chunks: [Buffer.alloc(700 * 1024), Buffer.alloc(700 * 1024)] }]);
  await assert.rejects(() => pinnedFetch({
    url: 'https://example.com/huge',
    lookup,
    requestImpl: huge.request
  }), error => error.code === 'BODY_CAP');
  const stalled = scriptedRequest([{ hang: true }]);
  await assert.rejects(() => pinnedFetch({
    url: 'https://example.com/slow',
    lookup,
    requestImpl: stalled.request,
    signal: AbortSignal.abort()
  }), error => error.code === 'TIMEOUT');
});

test('bot delivery is queued per bot and does not hold the room', async () => {
  let ran = false;
  scheduleAfterCommit(() => { ran = true; });
  assert.equal(ran, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ran, true);

  const lanes = createBotQueue({ concurrency: 1 });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let second = false;
  let other = false;
  lanes.enqueue('slow', () => gate);
  lanes.enqueue('slow', async () => { second = true; });
  lanes.enqueue('fast', async () => { other = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(other, true);
  assert.equal(second, false);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(second, true);

  let aborted = false;
  const stopped = createBotQueue({ concurrency: 1 });
  stopped.enqueue('bot', signal => new Promise(resolve => {
    signal.addEventListener('abort', () => { aborted = true; resolve(); });
  }));
  await new Promise(resolve => setImmediate(resolve));
  stopped.stop('bot');
  assert.equal(aborted, true);

  let unblock;
  const pending = new Promise(resolve => { unblock = resolve; });
  let rawBody = '';
  const { dev, fetches } = harness({
    owner: { ...OWNER },
    installs: [install(['read_messages', 'send_messages'])],
    webhooks: [],
    requestImpl(options, callback) {
      fetches.push(options);
      const req = new EventEmitter();
      req.write = chunk => { rawBody += chunk; };
      req.end = () => { pending.then(() => callback(new EventEmitter())); };
      req.destroy = () => {};
      return req;
    }
  });
  const box = createSecretBox({ BOT_SECRETS_KEY: KEY, BOT_SECRETS_KEY_ID: 'k1' });
  const sealed = box.encrypt('whsec_room', secretAad(BOT_ID, 'webhook'));
  const started = dev.onChatMessage({
    id: 9,
    steamId: 'guest-04',
    channel: 'general',
    body: 'who is on the door',
    user: { isBot: false }
  });
  // No webhook row yet: this call only proves the room path returns.
  const winner = await Promise.race([
    started.then(() => 'returned'),
    new Promise(resolve => setTimeout(resolve, 50, 'blocked'))
  ]);
  assert.equal(winner, 'returned');
  const saved = await dev.setWebhook({
    actorId: 'member',
    botId: BOT_ID,
    url: 'https://example.com/hooks/night',
    events: ['message_create']
  });
  assert.equal(typeof saved.secret, 'string');
  assert.equal(saved.url.includes('/hooks/night'), false);
  const delivered = dev.onChatMessage({
    id: 10,
    steamId: 'guest-04',
    channel: 'general',
    body: 'again',
    user: { isBot: false }
  });
  const again = await Promise.race([
    delivered.then(() => 'returned'),
    pending.then(() => 'blocked')
  ]);
  assert.equal(again, 'returned');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetches.length, 1);
  assert.match(fetches[0].headers['x-omerta-delivery'], /^[0-9a-f-]{36}$/i);
  assert.match(fetches[0].headers['x-omerta-signature'], /^t=\d+,v1=[a-f0-9]{64}$/);
  assert.equal(verifyWebhook(saved.secret, rawBody, fetches[0].headers['x-omerta-signature'], Date.now(), 300, fetches[0].headers['x-omerta-delivery']), true);
  assert.equal(verifyWebhook(saved.secret, rawBody, fetches[0].headers['x-omerta-signature'], Date.now(), 300, 'other-delivery'), false);
  assert.equal(fetches[0].host, '93.184.0.34');
  assert.equal(fetches[0].servername, 'example.com');
  unblock();
  assert.notEqual(sealed.ciphertext, 'whsec_room');
});

test('revoking, rotating, or disabling a bot closes its gateway and stops delivery', async () => {
  const { dev } = harness({ owner: { ...OWNER }, installs: [install(['read_messages'])] });
  function socket() {
    const handlers = {};
    return {
      closed: false,
      sent: [],
      on(event, fn) { handlers[event] = fn; },
      send(data) { this.sent.push(data); },
      close() { this.closed = true; handlers.close?.(); },
      identify() { return handlers.message(JSON.stringify({ type: 'identify', token: GOOD })); }
    };
  }
  const live = socket();
  dev.handleGateway(live);
  await live.identify();
  assert.equal(live.closed, false);
  assert.match(live.sent[0], /ready/);
  await dev.revokeToken({ actorId: 'member', botId: BOT_ID });
  assert.equal(live.closed, true);
  const next = socket();
  dev.handleGateway(next);
  await next.identify();
  assert.equal(next.closed, true);

  dev.cutOff(BOT_ID, { silence: false });
  const rotated = socket();
  dev.handleGateway(rotated);
  await rotated.identify();
  assert.equal(rotated.closed, false);
  await dev.issueToken({ actorId: 'member', botId: BOT_ID });
  assert.equal(rotated.closed, true);
  dev.cutOff(BOT_ID, { silence: true });
  const disabled = socket();
  dev.handleGateway(disabled);
  await disabled.identify();
  assert.equal(disabled.closed, true);
});

test('send, edit, and delete are separate scopes, and a kick removes them', async () => {
  const sendOnly = harness({
    installs: [install(['send_messages', 'edit_own', 'delete_own'])],
    scopes: ['inbox', 'send']
  });
  const posted = await sendOnly.call('POST', '/api/bots/v1/channels/:channel/messages', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general' },
    body: { body: 'hello' }
  });
  assert.equal(posted.statusCode, 201);
  const editDenied = await sendOnly.call('PATCH', '/api/bots/v1/channels/:channel/messages/:id', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general', id: '4' },
    body: { body: 'changed' }
  });
  assert.equal(editDenied.statusCode, 401);

  const editor = harness({
    installs: [install(['edit_own', 'delete_own'])],
    scopes: ['inbox', 'edit_own', 'delete_own'],
    message: { id: 4, steam_id: 'chatbot:night-clerk', channel: 'general', recipient_steam_id: null }
  });
  const edited = await editor.call('PATCH', '/api/bots/v1/channels/:channel/messages/:id', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general', id: '4' },
    body: { body: 'changed' }
  });
  assert.equal(edited.statusCode, 200);
  const removed = await editor.call('DELETE', '/api/bots/v1/channels/:channel/messages/:id', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general', id: '4' }
  });
  assert.equal(removed.statusCode, 200);
  const other = harness({
    installs: [install(['delete_own'])],
    scopes: ['delete_own'],
    message: { id: 8, steam_id: 'guest-04', channel: 'general', recipient_steam_id: null }
  });
  const managed = await other.call('DELETE', '/api/bots/v1/channels/:channel/messages/:id', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general', id: '8' }
  });
  assert.equal(managed.statusCode, 403);

  const kicked = harness({
    installs: [install(['edit_own', 'delete_own'], 'general', { status: 'kicked' })],
    scopes: ['edit_own', 'delete_own'],
    message: { id: 4, steam_id: 'chatbot:night-clerk', channel: 'general', recipient_steam_id: null }
  });
  const kickedEdit = await kicked.call('PATCH', '/api/bots/v1/channels/:channel/messages/:id', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general', id: '4' },
    body: { body: 'still mine' }
  });
  const kickedDelete = await kicked.call('DELETE', '/api/bots/v1/channels/:channel/messages/:id', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general', id: '4' }
  });
  assert.equal(kickedEdit.statusCode, 403);
  assert.equal(kickedDelete.statusCode, 403);
});

test('parallel requests cannot slip past an atomic counter', async () => {
  assert.match(COUNTER_SQL, /ON CONFLICT \(bot_id, channel, kind, window_start\)/);
  assert.match(COUNTER_SQL, /chat_bot_counters\.hits < \$5/);
  assert.match(COUNTER_SQL, /\$5::int > 0/);
  assert.doesNotMatch(COUNTER_SQL, /COUNT\(\*\)/);
  assert.equal(applyCounterClaim(new Map(), [BOT_ID, '*', 'ai_messages', 'day', 0]).rows.length, 0);
  const store = new Map();
  const raced = await Promise.all(Array.from({ length: 20 }, () => (
    Promise.resolve().then(() => applyCounterClaim(store, [BOT_ID, '*', 'edit', 'minute', 3]))
  )));
  assert.equal(raced.filter(row => row.rows.length === 1).length, 3);

  const { dev, pool } = harness({
    installs: [install(['send_messages'])],
    sendLimits: { perMinute: 3, perDay: 400 }
  });
  const bot = { id: BOT_ID, accountId: 'chatbot:night-clerk', slug: 'night-clerk', enabled: true, scopes: ['send'] };
  const results = await Promise.all(Array.from({ length: 20 }, () => (
    dev.postChannel({ bot, channel: 'general', body: 'tick' }).then(() => 201, error => error.statusCode)
  )));
  assert.equal(results.filter(code => code === 201).length, 3);
  assert.equal(results.filter(code => code === 429).length, 17);
  assert.equal(pool.queries.some(query => query.text.includes('COUNT(*)') && query.text.includes('chat_bot_sends')), false);
  assert.equal(pool.queries.some(query => query.text.includes('ON CONFLICT') && query.text.includes('chat_bot_counters')), true);

  assert.match(SPEND_SQL, /EXCLUDED\.hits <= \$6/);
  const spend = new Map();
  const spent = await Promise.all(Array.from({ length: 20 }, () => (
    Promise.resolve().then(() => applySpendClaim(spend, [BOT_ID, '*', 'ai_spend', 'day', 1, 3]))
  )));
  assert.equal(spent.filter(row => row.rows.length === 1).length, 3);
});

test('admins can override any bot, and cannot read a stored key or skip 18+', async () => {
  const stranger = harness({ owner: { ...OWNER } });
  const denied = await stranger.call('PATCH', '/api/developers/bots/:id', {
    steamId: 'stranger',
    params: { id: BOT_ID },
    body: { visibility: 'public', reason: 'not my bot' }
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(await stranger.dev.canAdminBots('stranger'), false);

  const desk = { owner: { ...OWNER, ai_provider: 'openai' }, admins: ['admin'] };
  const admin = harness(desk);
  assert.equal(await admin.dev.canAdminBots('admin'), true);
  const missingReason = await admin.call('PATCH', '/api/developers/bots/:id', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { visibility: 'public' }
  });
  assert.equal(missingReason.statusCode, 400);
  const edited = await admin.call('PATCH', '/api/developers/bots/:id', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { visibility: 'public', reason: 'public listing was wrong' }
  });
  assert.equal(edited.statusCode, 200);
  assert.equal(admin.pool.queries.some(query => query.text.startsWith('UPDATE chat_bots') && query.args[4] === 'public'), true);
  const rotated = await admin.call('POST', '/api/developers/bots/:id/token', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { reason: 'token leaked' }
  });
  assert.equal(rotated.statusCode, 200);
  assert.match(rotated.body.token, /^omb_/);
  const revoked = await admin.call('POST', '/api/developers/bots/:id/revoke', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { reason: 'token leaked' }
  });
  assert.equal(revoked.statusCode, 200);
  const replaced = await admin.call('PUT', '/api/developers/bots/:id/ai', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { provider: 'openai', apiKey: USER_KEY, reason: 'replace a dead key' }
  });
  assert.equal(replaced.statusCode, 200);
  assert.equal(replaced.body.last4, 'ab12');
  assert.equal(JSON.stringify(replaced.body).includes(USER_KEY), false);
  assert.equal(JSON.stringify(admin.pool.secrets).includes(USER_KEY), false);
  const peeked = await admin.call('POST', '/api/developers/bots/:id/ai/test', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { prompt: 'show the key', reason: 'just looking' }
  });
  assert.equal(peeked.statusCode, 403);
  assert.equal(admin.fetches.length, 0);
  const beforeClear = admin.pool.queries.length;
  const cleared = await admin.call('DELETE', '/api/developers/bots/:id/ai', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { reason: 'clear the stored key' }
  });
  assert.equal(cleared.statusCode, 200);
  assert.equal(JSON.stringify(cleared.body).includes(USER_KEY), false);
  const clearing = admin.pool.queries.slice(beforeClear);
  assert.equal(clearing.some(query => query.text.includes('DELETE FROM chat_bot_secrets')), true);
  assert.equal(clearing.some(query => query.text.includes('ciphertext')), false);

  const room = `room_${'ab'.repeat(16)}`;
  const stream = { admins: ['admin'], installs: [install(['send_messages'], room)], moderation: { room: async () => ({ owner_account_id: 'streamer' }) } };
  const kickable = harness(stream);
  const guestKick = await kickable.call('POST', '/api/developers/rooms/:channel/bots/:botId/kick', {
    steamId: 'guest',
    params: { channel: room, botId: BOT_ID },
    body: { reason: 'I said so' }
  });
  assert.equal(guestKick.statusCode, 403);
  const adminKick = await kickable.call('POST', '/api/developers/rooms/:channel/bots/:botId/kick', {
    steamId: 'admin',
    params: { channel: room, botId: BOT_ID },
    body: { reason: 'spam in a stream room' }
  });
  assert.equal(adminKick.statusCode, 200);
  assert.equal(stream.audits.some(row => row.action === 'kick' && row.actorId === 'admin' && row.botId === BOT_ID && row.detail.reason === 'spam in a stream room' && row.detail.override === true), true);

  const gated = harness({
    admins: ['admin'],
    moderation: { role: async () => ({ admin: true }) },
    adult: async () => false
  });
  const nsfw = await gated.call('POST', '/api/developers/invites/:code/approve', {
    steamId: 'admin',
    params: { code: 'omi_testcode' },
    body: { channel: 'nsfw', permissions: ['read_messages'], reason: 'staff request' }
  });
  assert.equal(nsfw.statusCode, 403);
  assert.match(nsfw.body.error, /18\+/);

  const removed = await admin.call('DELETE', '/api/developers/bots/:id', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { reason: 'retired the bot' }
  });
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.body.deleted, true);
  for (const action of ['bot_update', 'token_rotate', 'token_revoke', 'ai_save', 'ai_delete', 'bot_delete']) {
    const row = desk.audits.find(item => item.action === action);
    assert.ok(row, action);
    assert.equal(row.actorId, 'admin');
    assert.equal(row.botId, BOT_ID);
    assert.equal(row.detail.override, true);
    assert.equal(typeof row.detail.reason, 'string');
    assert.equal(row.detail.reason.length > 0, true);
    assert.equal(JSON.stringify(row.detail).includes(USER_KEY), false);
  }
});

test('edit and delete check the stored room, not the URL room', async () => {
  const options = {
    installs: [
      install(['edit_own', 'delete_own', 'manage_messages'], 'general'),
      install(['edit_own', 'delete_own', 'manage_messages'], 'trade', { status: 'kicked' })
    ],
    scopes: ['edit_own', 'delete_own', 'manage_messages'],
    message: { id: 4, steam_id: 'chatbot:night-clerk', channel: 'trade', recipient_steam_id: null }
  };
  const desk = harness(options);
  const edited = await desk.call('PATCH', '/api/bots/v1/channels/:channel/messages/:id', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general', id: '4' },
    body: { body: 'changed in the wrong room' }
  });
  const removed = await desk.call('DELETE', '/api/bots/v1/channels/:channel/messages/:id', {
    authorization: `Bot ${GOOD}`,
    params: { channel: 'general', id: '4' }
  });
  assert.equal(edited.statusCode, 403);
  assert.equal(removed.statusCode, 403);
  assert.equal(options.mutations?.edits || 0, 0);
  assert.equal(options.mutations?.deletes || 0, 0);
  assert.equal(desk.pool.queries.some(query => query.text.includes('FROM chat_bot_installs') && query.args[1] === 'trade'), true);
  assert.equal(desk.pool.queries.some(query => query.text.includes('FROM chat_bot_installs') && query.args[1] === 'general' && query.text.includes('status')), false);
});

test('webhooks are owner desk settings, masked, and paused on token rotation', async () => {
  const { call, dev, pool, fetches } = harness({
    owner: { ...OWNER },
    installs: [install(['read_messages'])]
  });
  const tokenSet = await call('PUT', '/api/bots/v1/webhook', {
    authorization: `Bot ${GOOD}`,
    body: { url: 'https://example.com/hooks/night-clerk-secret', events: ['message_create'] }
  });
  assert.equal(tokenSet.statusCode, 403);
  assert.equal(pool.queries.some(query => query.text.includes('INSERT INTO chat_bot_webhooks')), false);

  const saved = await call('PUT', '/api/developers/bots/:id/webhook', {
    params: { id: BOT_ID },
    body: { url: 'https://example.com/hooks/night-clerk-secret', events: ['message_create'] }
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(typeof saved.body.secret, 'string');
  assert.equal(JSON.stringify(saved.body).includes('night-clerk-secret'), false);
  assert.match(saved.body.url, /^https:\/\/example\.com\/…/);
  const seen = await call('GET', '/api/developers/bots/:id/webhook', { params: { id: BOT_ID } });
  assert.equal(seen.statusCode, 200);
  assert.equal(seen.body.secret, undefined);
  assert.equal(JSON.stringify(seen.body).includes('night-clerk-secret'), false);
  assert.equal(seen.body.enabled, true);

  await dev.onChatMessage({ id: 11, steamId: 'guest-04', channel: 'general', body: 'knock', user: { isBot: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetches.length, 1);

  const rotated = await call('POST', '/api/developers/bots/:id/token', { params: { id: BOT_ID }, body: {} });
  assert.equal(rotated.statusCode, 200);
  assert.equal(pool.queries.some(query => query.text.includes('UPDATE chat_bot_webhooks') && query.text.includes('enabled = false')), true);
  assert.equal(pool.queries.some(query => query.text.includes('pg_notify') && query.args[0] === `rotate:${BOT_ID}`), true);
  await dev.onChatMessage({ id: 12, steamId: 'guest-04', channel: 'general', body: 'again', user: { isBot: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetches.length, 1);

  const confirmed = await call('POST', '/api/developers/bots/:id/webhook/confirm', { params: { id: BOT_ID }, body: {} });
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.body.enabled, true);
  assert.equal(JSON.stringify(confirmed.body).includes('night-clerk-secret'), false);
  await dev.onChatMessage({ id: 13, steamId: 'guest-04', channel: 'general', body: 'back', user: { isBot: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetches.length, 2);
  const fresh = { owner: { ...OWNER }, installs: [install(['read_messages'])] };
  const second = harness(fresh);
  await second.call('PUT', '/api/developers/bots/:id/webhook', {
    params: { id: BOT_ID },
    body: { url: 'https://example.com/hooks/night-clerk-secret', events: ['message_create'] }
  });
  await second.dev.onChatMessage({ id: 21, steamId: 'guest-04', channel: 'general', body: 'once', user: { isBot: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(second.fetches.length, 1);
  fresh.webhookLive = false;
  await second.dev.onChatMessage({ id: 22, steamId: 'guest-04', channel: 'general', body: 'paused', user: { isBot: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(second.fetches.length, 1);
  fresh.webhookLive = true;
  fresh.revokedTokenId = 'token-1';
  await second.dev.onChatMessage({ id: 23, steamId: 'guest-04', channel: 'general', body: 'old token', user: { isBot: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(second.fetches.length, 1);

  const cleared = await call('DELETE', '/api/developers/bots/:id/webhook', { params: { id: BOT_ID } });
  assert.equal(cleared.statusCode, 200);
  const empty = await call('GET', '/api/developers/bots/:id/webhook', { params: { id: BOT_ID } });
  assert.equal(empty.body.url, '');
  const revoked = await call('POST', '/api/developers/bots/:id/revoke', { params: { id: BOT_ID }, body: {} });
  assert.equal(revoked.statusCode, 200);
  assert.equal(pool.queries.some(query => query.text.includes('pg_notify') && query.args[0] === `revoke:${BOT_ID}`), true);
});

test('each bot queue drops the oldest job past 100', async () => {
  const lanes = createBotQueue({ concurrency: 1, max: 100 });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  lanes.enqueue('slow', () => gate);
  for (let index = 0; index < 101; index += 1) lanes.enqueue('slow', async () => {});
  let other = false;
  lanes.enqueue('fast', async () => { other = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lanes.lanes.get('slow').queue.length, 100);
  assert.equal(lanes.lanes.get('slow').dropped, 1);
  assert.equal(other, true);
  release();
});

test('member_join sends a per-bot id on the first join only', async () => {
  const other = '22222222-2222-4222-8222-222222222222';
  const env = { BOT_SECRETS_KEY: KEY };
  const bare = crypto.createHmac('sha256', String(BOT_ID)).update('guest-04').digest('hex');
  assert.notEqual(memberIdFor(BOT_ID, 'guest-04', env), memberIdFor(other, 'guest-04', env));
  assert.equal(memberIdFor(BOT_ID, 'guest-04', env), memberIdFor(BOT_ID, 'guest-04', env));
  assert.notEqual(memberIdFor(BOT_ID, 'guest-04', env), memberIdFor(BOT_ID, 'guest-04', { BOT_SECRETS_KEY: crypto.randomBytes(32).toString('base64') }));
  assert.notEqual(memberIdFor(BOT_ID, 'guest-04', env), bare);
  assert.equal(memberIdFor(BOT_ID, 'guest-04', {}), '');
  const options = {
    installs: [
      install(['read_messages', 'send_messages'], 'general'),
      { ...install(['read_messages'], 'general'), bot_id: other }
    ]
  };
  const { dev } = harness(options);
  const handlers = {};
  const sent = [];
  const socket = {
    on(event, fn) { handlers[event] = fn; },
    send(data) { sent.push(data); },
    close() { handlers.close?.(); }
  };
  dev.handleGateway(socket);
  await handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  await dev.onMember('guest-04', 'general');
  await dev.onMember('guest-04', 'general');
  await dev.onMember('guest-05', 'general');
  const joins = sent.map(raw => JSON.parse(raw)).filter(event => event.t === 'member_join');
  assert.equal(joins.length, 2);
  assert.equal(joins[0].d.memberId, memberIdFor(BOT_ID, 'guest-04', env));
  assert.equal(joins[1].d.memberId, memberIdFor(BOT_ID, 'guest-05', env));
  assert.equal(JSON.stringify(joins).includes('guest-'), false);
  assert.equal(joins[0].d.accountId, undefined);
  assert.equal(options.members.filter(key => key.startsWith(`${BOT_ID}|`)).length, 2);
  assert.equal(options.members.filter(key => key.startsWith(`${other}|`)).length, 2);
});

test('DM delivery checks a live token and revoke notices cross replicas', async () => {
  const quiet = harness({ owner: { ...OWNER }, liveToken: false });
  const handlers = {};
  const sent = [];
  const socket = {
    on(event, fn) { handlers[event] = fn; },
    send(data) { sent.push(data); },
    close() { this.closed = true; handlers.close?.(); }
  };
  quiet.dev.handleGateway(socket);
  await handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  await quiet.dev.onChatMessage({
    id: 3,
    steamId: 'guest-04',
    recipientSteamId: 'chatbot:night-clerk',
    body: 'psst',
    user: { isBot: false }
  });
  assert.equal(quiet.pool.queries.some(query => query.text.includes('b.account_id = $1') && query.text.includes('revoked_at IS NULL')), true);
  assert.equal(sent.some(raw => raw.includes('message_create')), false);

  const live = harness({ owner: { ...OWNER } });
  const open = { closed: false, sent: [], on(event, fn) { this.handlers[event] = fn; }, handlers: {}, send(data) { this.sent.push(data); }, close() { this.closed = true; } };
  live.dev.handleGateway(open);
  await open.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  await live.dev.onChatMessage({
    id: 4,
    steamId: 'guest-04',
    recipientSteamId: 'chatbot:night-clerk',
    body: 'hello',
    user: { isBot: false }
  });
  assert.equal(open.sent.some(raw => raw.includes('message_create') && raw.includes('guest-04')), true);
  live.dev.applyTokenNotice(`revoke:${BOT_ID}`);
  assert.equal(open.closed, true);
  const again = { closed: false, sent: [], on(event, fn) { this.handlers[event] = fn; }, handlers: {}, send() {}, close() { this.closed = true; } };
  live.dev.handleGateway(again);
  await again.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  assert.equal(again.closed, true);
});

test('a spend cap of 0 blocks the model, desk routes are paced, and old counters are purged', async () => {
  const blocked = harness({
    owner: { ...OWNER, allow_platform_keys: true, ai_daily_spend_cents: 0, ai_max_tokens: 100 },
    platformKey: PLATFORM_KEY
  });
  const refused = await blocked.call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } });
  assert.equal(refused.statusCode, 429);
  assert.equal(blocked.fetches.length, 0);
  const silent = harness({
    owner: { ...OWNER, allow_platform_keys: true, ai_daily_messages: 0, ai_daily_spend_cents: 100, ai_max_tokens: 100 },
    platformKey: PLATFORM_KEY
  });
  const none = await silent.call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } });
  assert.equal(none.statusCode, 429);
  assert.equal(silent.fetches.length, 0);
  assert.match(fs.readFileSync(path.join(__dirname, 'bot-developer.js'), 'utf8'), /TODO\(Claude Jr\.\): a failed model call keeps the spend claim/);

  const capped = harness({
    owner: { ...OWNER, allow_platform_keys: true, ai_daily_spend_cents: 3, ai_daily_messages: 100, ai_max_tokens: 100 },
    platformKey: PLATFORM_KEY
  });
  const results = await Promise.all(Array.from({ length: 20 }, () => (
    capped.call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } }).then(res => res.statusCode)
  )));
  assert.equal(results.filter(code => code === 200).length, 3);
  assert.equal(capped.fetches.length, 3);

  const paced = harness({ owner: { ...OWNER }, rateLimit: () => false });
  const slow = await paced.call('PATCH', '/api/developers/bots/:id', {
    params: { id: BOT_ID },
    body: { description: 'no' }
  });
  assert.equal(slow.statusCode, 429);
  assert.equal(paced.pool.queries.some(query => query.text.startsWith('UPDATE chat_bots')), false);

  const { dev, pool } = harness({ owner: { ...OWNER } });
  await dev.sweepReminders();
  assert.equal(pool.queries.some(query => query.text.includes('DELETE FROM chat_bot_counters') && query.text.includes("INTERVAL '2 days'")), true);
  assert.equal(pool.queries.some(query => query.text.includes('pg_try_advisory_lock')), true);
});

test('a missed cut is caught on the next push and after listen reconnects', async () => {
  const options = { owner: { ...OWNER } };
  const { dev, pool } = harness(options);
  const open = {
    closed: false,
    sent: [],
    handlers: {},
    on(event, fn) { this.handlers[event] = fn; },
    send(data) { this.sent.push(data); },
    close() { this.closed = true; }
  };
  dev.handleGateway(open);
  await open.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  await dev.onChatMessage({
    id: 4,
    steamId: 'guest-04',
    recipientSteamId: 'chatbot:night-clerk',
    body: 'hello',
    user: { isBot: false }
  });
  assert.equal(open.sent.some(raw => raw.includes('message_create')), true);
  assert.equal(pool.queries.some(query => query.text.includes('WHERE t.id = $1') && query.args[0] === 'token-1'), true);
  options.tokenLive = false;
  await dev.onChatMessage({
    id: 5,
    steamId: 'guest-04',
    recipientSteamId: 'chatbot:night-clerk',
    body: 'still there',
    user: { isBot: false }
  });
  assert.equal(open.closed, true);
  assert.equal(open.sent.some(raw => raw.includes('still there')), false);
  await dev.resyncSockets();

  const released = [];
  let listens = 0;
  const client = new EventEmitter();
  client.query = async sql => {
    if (String(sql).includes('LISTEN')) listens += 1;
    if (String(sql).includes('SELECT 1')) throw new Error('listen dropped');
    return { rows: [] };
  };
  client.release = err => released.push(err);
  const quiet = {
    owner: { ...OWNER },
    tokenLive: true,
    live: true,
    keepaliveMs: 60000,
    listenBackoffMs: 15,
    connect: async () => client
  };
  const watched = harness(quiet);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(listens, 1);
  const socket = {
    closed: false,
    handlers: {},
    on(event, fn) { this.handlers[event] = fn; },
    send() {},
    close() { this.closed = true; }
  };
  watched.dev.handleGateway(socket);
  await socket.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  assert.equal(socket.closed, false);
  quiet.tokenLive = false;
  client.emit('error', new Error('connection reset'));
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(socket.closed, true);
  assert.ok(released[0] instanceof Error);
  assert.match(released[0].message, /connection reset/);
  assert.ok(listens >= 2);
});

test('listen refuses the transaction pooler port', async () => {
  assert.equal(blocksBotListen({ DATABASE_URL: 'postgres://db.example:6543/postgres' }), true);
  assert.equal(blocksBotListen({ DATABASE_URL: 'postgresql://db.example:5432/postgres' }), false);
  assert.equal(blocksBotListen({}), false);
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    let connected = false;
    harness({
      live: true,
      env: { DATABASE_URL: 'postgres://db.example:6543/postgres' },
      connect() { connected = true; throw new Error('should not connect'); }
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(connected, false);
    assert.match(errors.join('\n'), /6543/);
    assert.match(errors.join('\n'), /transaction pooler/);
  } finally {
    console.error = original;
  }
});

test('has_role grants master access and an override is audited without secrets', async () => {
  const mobs = '76561199041513241';
  const illicit = 'b306bd00-43e4-46a2-a6b2-919b192f6145';
  const other = '22222222-2222-4222-8222-222222222222';
  assert.equal(await harness({ roleReady: true, roleAdmins: [mobs] }).dev.canAdminBots(mobs), true);
  assert.equal(await harness({ env: { ILLICIT_OWNER_IDS: mobs } }).dev.canAdminBots(mobs), true);
  assert.equal(await harness({ env: { ILLICIT_OWNER_IDS: illicit }, illicitId: illicit }).dev.canAdminBots(mobs), true);
  assert.equal(await harness({ roleReady: true, env: { ILLICIT_OWNER_IDS: mobs } }).dev.canAdminBots(mobs), false);
  assert.equal(await harness({ roleReady: true, roleThrows: true }).dev.canAdminBots(mobs), false);
  assert.equal(await harness({ roleReady: true, roleThrows: true, admins: [mobs] }).dev.canAdminBots(mobs), true);
  assert.equal(await harness({ roleReady: true, roleThrows: true, env: { ILLICIT_OWNER_IDS: mobs } }).dev.canAdminBots(mobs), true);

  const catalog = [
    { ...OWNER, webhook_url: 'https://example.com/hooks/night-clerk-secret', key_last4: 'ab12', admin_actions: [{ action: 'token_revoke', at: '2026-10-18T03:00:00Z' }], ciphertext: 'sealed-bytes' },
    { ...OWNER, id: other, slug: 'other-bot', display_name: 'other', owner_account_id: mobs, webhook_url: 'https://example.com/hooks/other-secret-path', ciphertext: 'other-bytes', admin_actions: [] }
  ];
  const masterOptions = { roleReady: true, roleAdmins: [mobs], catalog, coreColumns: ['actor', 'bot_id', 'action'], owner: { ...OWNER } };
  const master = harness(masterOptions);
  const listed = await master.call('GET', '/api/developers/bots', { steamId: mobs });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.admin, true);
  assert.equal(listed.body.bots.length, 2);
  const packed = JSON.stringify(listed.body);
  assert.equal(packed.includes('night-clerk-secret'), false);
  assert.equal(packed.includes('sealed-bytes'), false);
  assert.equal(packed.includes('omb_'), false);
  const mine = listed.body.bots.find(bot => bot.id === BOT_ID);
  assert.equal(mine.adminActions[0].action, 'token_revoke');
  assert.match(mine.webhookUrl, /…/);
  const owner = harness({ catalog, owner: { ...OWNER } });
  const ownList = await owner.call('GET', '/api/developers/bots', { steamId: 'member' });
  assert.equal(ownList.body.admin, false);
  assert.equal(ownList.body.bots.length, 1);
  assert.equal(ownList.body.bots[0].adminActions[0].action, 'token_revoke');

  const revoked = await master.call('POST', '/api/developers/bots/:id/revoke', {
    steamId: mobs,
    params: { id: BOT_ID },
    body: { reason: 'stolen token' }
  });
  assert.equal(revoked.statusCode, 200);
  assert.deepEqual(masterOptions.coreAudits[0], [mobs, BOT_ID, 'token_revoke']);
  assert.equal(masterOptions.audits.some(row => row.action === 'token_revoke' && row.actorId === mobs && row.detail.override === true), true);

  const downOptions = { roleReady: true, roleAdmins: ['admin'], coreColumns: ['actor', 'bot_id', 'action'], coreDown: true, owner: { ...OWNER } };
  const down = harness(downOptions);
  const still = await down.call('POST', '/api/developers/bots/:id/enabled', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { enabled: false, reason: 'core is down' }
  });
  assert.equal(still.statusCode, 200);
  assert.equal(downOptions.coreAudits, undefined);
  assert.equal(downOptions.audits.some(row => row.action === 'bot_disable' && row.actorId === 'admin' && row.detail.override === true), true);
  assert.equal(down.pool.queries.some(query => query.args[0] === `disable:${BOT_ID}`), true);
  const stranger = await master.call('POST', '/api/developers/bots/:id/enabled', {
    steamId: 'stranger',
    params: { id: BOT_ID },
    body: { enabled: false, reason: 'no' }
  });
  assert.equal(stranger.statusCode, 403);
});
