'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createSecretBox, redact } = require('./bot-crypto');
const { assertPublicHttps, assertPublicHttpsResolved } = require('./bot-ssrf');
const { createLimiter, overLimit } = require('./bot-limits');
const { signWebhook, verifyWebhook } = require('./bot-webhook');
const { completeModel, platformKey } = require('./bot-ai');
const { planTemplate } = require('./bot-templates');
const { createBotDeveloper, tokenFromHeader, grantAllows } = require('./bot-developer');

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
      if (text.includes('FROM chat_bot_installs') && text.includes("status = 'active'") && text.includes('nsfw_ok')) {
        return { rows: (options.installs || []).filter(row => row.bot_id === args[0] && row.channel === args[1] && row.status === 'active') };
      }
      if (text.includes('AS minute')) return { rows: [{ minute: options.minute || 0, day: options.day || 0 }] };
      if (text.includes('FROM chat_bot_hits') && text.includes('AS n')) return { rows: [{ n: options.hits || 0 }] };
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
    }
  };
}

function harness(options = {}) {
  const pool = memoryPool(options);
  const sent = [];
  const bots = {
    async authenticate(token, scope) {
      if (token !== GOOD) return null;
      if (scope && options.scopes && !options.scopes.includes(scope)) return null;
      return { id: BOT_ID, accountId: 'chatbot:night-clerk', slug: 'night-clerk', displayName: 'night clerk', enabled: true };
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
    env: { BOT_SECRETS_KEY: KEY, BOT_SECRETS_KEY_ID: 'k1', OPENAI_API_KEY: options.platformKey || '' },
    limiter: options.limiter,
    insertMessage: async (accountId, body, message) => ({ id: 7, channel: message.channel, body, steamId: accountId, user: { isBot: true } }),
    fetch: async (url, init) => {
      fetches.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: `echo ${init.headers.authorization || init.headers['x-api-key'] || ''}` } }] }) };
    },
    lookup: async () => [{ address: '93.184.0.34', family: 4 }]
  });
  const routes = {};
  const remember = method => (route, ...handlers) => {
    for (const item of (Array.isArray(route) ? route : [route])) routes[`${method} ${item}`] = handlers.at(-1);
  };
  dev.register({ get: remember('GET'), post: remember('POST'), patch: remember('PATCH'), put: remember('PUT'), delete: remember('DELETE') }, {
    requireUser(req, res, next) { next?.(); }
  });
  async function call(method, route, { authorization = '', body = {}, params = {}, query = {}, rawBody = '' } = {}) {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) { this.headers[key] = value; },
      status(code) { this.statusCode = code; return this; },
      json(data) { this.body = data; return this; }
    };
    await routes[`${method} ${route}`]({ steamId: 'member', headers: { authorization }, body, params, query, rawBody }, res);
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

test('webhook signatures cover the body and expire', () => {
  const secret = 'whsec_door';
  const body = JSON.stringify({ t: 'message_create', d: { body: 'hi' } });
  const now = 1_700_000_000_000;
  const header = signWebhook(secret, body, 1_700_000_000);
  assert.equal(verifyWebhook(secret, body, header, now), true);
  assert.equal(verifyWebhook('other', body, header, now), false);
  assert.equal(verifyWebhook(secret, body + ' ', header, now), false);
  assert.equal(verifyWebhook(secret, body, header, now + 301_000), false);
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
    const sealed = box.encrypt(USER_KEY);
    assert.notEqual(sealed.ciphertext, USER_KEY);
    assert.equal(sealed.keyId, 'k1');
    assert.equal(box.decrypt(sealed), USER_KEY);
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
  assert.match(flagged.fetches[0].init.headers.authorization, new RegExp(PLATFORM_KEY));
  assert.equal(JSON.stringify(allowed.body).includes(PLATFORM_KEY), false);
});

test('per-bot and per-room rate limits fail closed', async () => {
  assert.equal(overLimit({ minute: 20, day: 1 }, { perMinute: 20, perDay: 400 }), true);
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
  assert.doesNotMatch(sql, /api_key text/i);
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.match(server, /20261018140000_bot_developer\.sql/);
  assert.match(server, /\/api\/bots\/gateway/);
  const page = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.match(page, /chat-bot-badge/);
  assert.match(page, /\/developers/);
});

test('a model call redacts the key from a hostile reply', async () => {
  const result = await completeModel({
    provider: 'openai',
    apiKey: USER_KEY,
    prompt: 'hi',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: `leak ${USER_KEY}` } }] }) }),
    lookup: async () => [{ address: '93.184.0.34' }]
  });
  assert.equal(result.reply.includes(USER_KEY), false);
});
