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
const {
  createLimiter, overLimit, COUNTER_SQL, SPEND_SQL, CLAIM_SQL, REFUND_SQL,
  applyCounterClaim, applySpendClaim, applyClaimSpend, applyMarkSent, applyRefund, applySettle, applyClaimSweep
} = require('./bot-limits');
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
      if (text.includes('FROM players') && text.includes('deleted_at')) {
        if ((options.deleted || []).includes(args[0]) || options.noPlayer) return { rows: [] };
        return { rows: [{ is_admin: (options.admins || []).includes(args[0]), moderator: false }] };
      }
      if (text.includes('to_regprocedure') && text.includes('core.audit')) {
        return { rows: [{ proc: options.auditReady ? 'core.audit(text,uuid,text,uuid,jsonb)' : null }] };
      }
      if (text.includes('to_regprocedure')) {
        return { rows: [{ proc: options.roleReady ? 'core.has_role(text,text,text)' : null }] };
      }
      if (text.includes('core.has_role')) {
        if (text.includes('core.account_roles')) throw new Error('core.account_roles is not readable');
        if (options.roleThrows) throw new Error('core down');
        const steam = args[1];
        if ((options.staff || []).includes(steam)) {
          const asksAdmin = text.includes("'admin'");
          return { rows: [{ owner: false, admin: asksAdmin, moderator: false, ok: asksAdmin }] };
        }
        const listed = (options.roleAdmins || []).includes(steam);
        if (text.includes('AS owner')) return { rows: [{ owner: listed, admin: false, moderator: false }] };
        return { rows: [{ ok: listed }] };
      }
      if (text.includes('core.audit(')) {
        if (options.coreDown) throw new Error('core down');
        options.coreAudits = options.coreAudits || [];
        options.coreAudits.push(args);
        return { rows: [{ ok: true }] };
      }
      if (text.includes('core.product_accounts')) {
        return { rows: options.illicitId ? [{ illicit_id: options.illicitId }] : [] };
      }
      if (text.includes('ORDER BY b.created_at') && text.includes('owner_account_id = $1')) {
        const rows = (options.catalog || []).filter(row => args[1] === true || row.owner_account_id === args[0]);
        return { rows };
      }
      if (text.includes('FROM chat_bot_tokens t') && (text.includes('ANY($1') || text.includes('WHERE t.id = $1'))) {
        if (options.tokenLive === false || options.adminDisabled) return { rows: [] };
        const ids = Array.isArray(args[0]) ? args[0] : [args[0]];
        return { rows: ids.filter(Boolean).map(id => ({ id })) };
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
        if (text.includes('admin_disabled_at') && options.adminDisabled) return { rows: [] };
        let rows = options.webhooks || [];
        if (text.includes('w.enabled = true')) rows = rows.filter(row => row.enabled !== false);
        if (text.includes('WHERE bot_id = $1') || text.includes('w.bot_id = $1')) rows = rows.filter(row => row.bot_id === args[0]);
        if (text.includes('t.id = $2')) {
          if (options.webhookLive === false || (options.revokedTokenId && args[1] === options.revokedTokenId)) return { rows: [] };
          if (options.liveWebhook) return { rows: [options.liveWebhook] };
          const hook = rows.find(row => row.enabled !== false && row.token_id === args[1]);
          return { rows: hook ? [{ ...hook }] : [] };
        }
        return { rows };
      }
      if (text.includes('JOIN chat_bots') && text.includes('i.channel = $1') && text.includes('b.enabled = true')) {
        if (text.includes('admin_disabled_at') && options.adminDisabled) return { rows: [] };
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
        if (options.liveToken === false || options.adminDisabled) return { rows: [] };
        const row = options.dmBot || options.owner;
        if (!row || row.account_id !== args[0]) return { rows: [] };
        return { rows: [{ ...row }] };
      }
      if (text.includes('INSERT INTO chat_bot_ai_claims')) {
        if (!options.claims) options.claims = [];
        if (!options.counts) options.counts = new Map();
        return applyClaimSpend({ claims: options.claims, counters: options.counts }, args, options.windowStart || 'day');
      }
      if (text.includes('chat_bot_ai_claims') && text.includes("SET status = 'sent'")) {
        if (!options.claims) options.claims = [];
        return applyMarkSent({ claims: options.claims, counters: options.counts }, args);
      }
      if (text.includes('GREATEST') && text.includes('chat_bot_ai_claims')) {
        if (!options.claims) options.claims = [];
        if (!options.counts) options.counts = new Map();
        return applyRefund({ claims: options.claims, counters: options.counts }, args);
      }
      if (text.includes('chat_bot_ai_claims') && text.includes('10 minutes')) {
        if (!options.claims) options.claims = [];
        applyClaimSweep({ claims: options.claims, counters: options.counts });
        return { rows: [] };
      }
      if (text.includes('chat_bot_ai_claims') && text.includes("SET status = 'settled'")) {
        if (!options.claims) options.claims = [];
        return applySettle({ claims: options.claims, counters: options.counts }, args);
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
      if (text.startsWith('UPDATE chat_bots') && text.includes('admin_disabled_at')) {
        if (options.owner) {
          if (text.includes('admin_disabled_at = NULL')) {
            options.owner.admin_disabled_at = null;
            options.owner.admin_disabled_by = null;
            options.owner.admin_disabled_reason = null;
            options.owner.enabled = true;
          } else if (text.includes('admin_disabled_at = NOW()')) {
            options.owner.admin_disabled_at = '2026-10-18T04:00:00Z';
            options.owner.admin_disabled_by = args[1] || null;
            options.owner.admin_disabled_reason = args[2] || null;
            options.owner.enabled = false;
          }
        }
        return { rows: options.owner ? [{ ...options.owner }] : [] };
      }
      if (text.startsWith('DELETE FROM chat_bot_secrets')) {
        const keep = secrets.filter(row => {
          if (row.bot_id !== args[0]) return true;
          if (text.includes('provider = $2')) return row.provider !== args[1];
          if (text.includes('provider <> $2')) return row.provider === args[1];
          return false;
        });
        secrets.length = 0;
        secrets.push(...keep);
        return { rows: [] };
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
      if (options.authenticate) return options.authenticate(token, scope);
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
    now: options.now,
    maxSocketsPerBot: options.maxSocketsPerBot,
    maxSocketsPerIp: options.maxSocketsPerIp,
    keepaliveMs: options.keepaliveMs,
    listenBackoffMs: options.listenBackoffMs,
    limiter: options.limiter,
    sendLimits: options.sendLimits,
    notify: options.notify,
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
        req.emit('finish');
        callback(res);
        const auth = opts.headers.authorization || opts.headers['x-api-key'] || '';
        const status = options.providerStatus || 200;
        res.statusCode = status;
        res.emit('data', Buffer.from(options.providerBody || JSON.stringify({ choices: [{ message: { content: `echo ${auth}` } }] })));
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
  async function call(method, route, { authorization = '', headers = {}, body = {}, params = {}, query = {}, rawBody = '', steamId = 'member' } = {}) {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) { this.headers[key] = value; },
      status(code) { this.statusCode = code; return this; },
      json(data) { this.body = data; return this; }
    };
    await routes[`${method} ${route}`]({ steamId, headers: { ...headers, authorization }, body, params, query, rawBody }, res);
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
  buckets.allow('idle', 'send');
  clock += 5000;
  buckets.sweep();
  assert.equal(buckets.size(), 0);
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
  assert.equal((sql.match(/attrelid = to_regclass\(tbl\) AND attname = 'id' AND NOT attisdropped/g) || []).length, 2);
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
  const { TAIL_MIGRATION_FILES } = require('./schema-bootstrap');
  const bootstrap = fs.readFileSync(path.join(__dirname, 'schema-bootstrap.js'), 'utf8');
  assert.ok(TAIL_MIGRATION_FILES.includes('20261018140000_bot_developer.sql'));
  const claims = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261018200000_bot_admin_disable_and_ai_claims.sql'), 'utf8');
  const firstSql = text => text.replace(/--[^\n]*/g, '').trim().split(';')[0].trim();
  assert.equal(firstSql(sql), "SELECT set_config('lock_timeout','3s',true)");
  assert.equal(firstSql(claims), "SELECT set_config('lock_timeout','3s',true)");
  const applyStart = bootstrap.indexOf('async function applyMigrationFiles(');
  const applyBody = bootstrap.slice(applyStart, bootstrap.indexOf('async function runOptionalAuthSchemaQuery(', applyStart));
  assert.match(applyBody, /BEGIN/);
  assert.match(applyBody, /COMMIT/);
  assert.doesNotMatch(claims, /\bpublic\./);
  assert.match(claims, /admin_disabled_at/);
  assert.match(claims, /CREATE TABLE IF NOT EXISTS chat_bot_ai_claims/);
  assert.match(claims, /REVOKE ALL ON TABLE chat_bot_ai_claims/);
  assert.match(claims, /psql -1/);
  assert.ok(TAIL_MIGRATION_FILES.includes('20261018200000_bot_admin_disable_and_ai_claims.sql'));
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.doesNotMatch(server, /20261018140000_bot_developer\.sql/);
  assert.doesNotMatch(server, /20261018200000_bot_admin_disable_and_ai_claims\.sql/);
  assert.match(server, /\/api\/bots\/gateway/);
  assert.match(server, /scheduleAfterCommit\(\(\) => deliverChatBotMessage\(loaded, \{ aiRegion: options.aiRegion \|\| null \}\)\)/);
  assert.match(server, /aiRegion: aiRegion.regionFor\(req\)/);
  assert.match(server, /ws.aiRegion = aiRegion.regionFor\(req\)/);
  assert.match(server, /if \(client.steamId === accountId\) sendChatClient\(client, \{ type: 'chat_notice', \.\.\.notice \}\)/);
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
  assert.equal(denied.statusCode, 404);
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
  assert.equal(edited.statusCode, 403);
  assert.match(edited.body.error, /disable, revoke, or lower caps/);
  assert.equal(admin.pool.queries.some(query => query.text.startsWith('UPDATE chat_bots') && query.args[4] === 'public'), false);
  const rotated = await admin.call('POST', '/api/developers/bots/:id/token', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { reason: 'token leaked' }
  });
  assert.equal(rotated.statusCode, 403);
  assert.equal(rotated.body.token, undefined);
  const templated = await admin.call('PUT', '/api/developers/bots/:id/template', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { template: 'dice', reason: 'change the template' }
  });
  assert.equal(templated.statusCode, 403);
  const hooked = await admin.call('PUT', '/api/developers/bots/:id/webhook', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { url: 'https://example.com/hooks/admin', events: ['message_create'], reason: 'point the webhook' }
  });
  assert.equal(hooked.statusCode, 403);
  const invited = await admin.call('POST', '/api/developers/bots/:id/invites', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { permissions: ['read_messages'], reason: 'invite it in' }
  });
  assert.equal(invited.statusCode, 403);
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
  assert.equal(replaced.statusCode, 403);
  assert.match(replaced.body.error, /write-only/);
  assert.equal(admin.pool.secrets.length, 0);
  const lowered = await admin.call('PUT', '/api/developers/bots/:id/ai', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { dailyMessages: 2, dailySpendCents: 10, maxTokens: 40, reason: 'lower the cap' }
  });
  assert.equal(lowered.statusCode, 200);
  assert.equal(lowered.body.dailyMessages, 2);
  assert.equal(lowered.body.dailySpendCents, 10);
  assert.equal(admin.pool.queries.some(query => query.text.includes('ciphertext') && query.text.includes('chat_bot_secrets')), false);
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

  const beforeDelete = admin.pool.queries.length;
  const removed = await admin.call('DELETE', '/api/developers/bots/:id', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { reason: 'retired the bot' }
  });
  assert.equal(removed.statusCode, 403);
  assert.match(removed.body.error, /cannot delete/);
  assert.equal(admin.pool.queries.slice(beforeDelete).some(query => query.text.startsWith('DELETE FROM chat_bots')), false);
  for (const action of ['token_revoke', 'ai_save', 'ai_delete']) {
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
  const ringOnly = { BOT_SECRETS_KEYS: `k1:${KEY},k2:${crypto.randomBytes(32).toString('base64')}` };
  assert.equal(memberIdFor(BOT_ID, 'guest-04', ringOnly), memberIdFor(BOT_ID, 'guest-04', env));
  assert.notEqual(memberIdFor(BOT_ID, 'guest-04', ringOnly), bare);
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
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, 'bot-developer.js'), 'utf8'), /TODO\(Claude Jr\./);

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
  assert.equal(pool.queries.some(query => query.text.includes('pg_try_advisory_lock')), false);
  assert.equal(pool.queries.some(query => query.text.includes('10 minutes')), true);

  const clientQueries = [];
  const client = {
    async query(sql) {
      const text = String(sql).replace(/\s+/g, ' ').trim();
      clientQueries.push(text);
      if (text.includes('pg_try_advisory_lock')) return { rows: [{ ok: true }] };
      return { rows: [] };
    },
    release() { clientQueries.push('release'); }
  };
  const locked = harness({ owner: { ...OWNER }, connect: async () => client });
  await locked.dev.sweepReminders();
  const lockAt = clientQueries.findIndex(text => text.includes('pg_try_advisory_lock'));
  const deleteAt = clientQueries.findIndex(text => text.includes('DELETE FROM chat_bot_counters'));
  const settleAt = clientQueries.findIndex(text => text.includes('10 minutes'));
  const unlockAt = clientQueries.findIndex(text => text.includes('pg_advisory_unlock'));
  const releaseAt = clientQueries.findIndex(text => text === 'release');
  assert.ok(lockAt >= 0 && lockAt < deleteAt && deleteAt < settleAt && settleAt < unlockAt && unlockAt < releaseAt);
  assert.equal(locked.pool.queries.some(query => query.text.includes('pg_try_advisory_lock')), false);
});

test('a missed cut is caught on the next push and after listen reconnects', async () => {
  let clock = 1_000_000;
  const options = { owner: { ...OWNER }, now: () => clock };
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
  assert.equal(pool.queries.some(query => query.text.includes('ANY($1::uuid[])') && Array.isArray(query.args[0]) && query.args[0].includes('token-1')), true);
  const tokenChecks = pool.queries.filter(query => query.text.includes('ANY($1::uuid[])')).length;
  await dev.onChatMessage({
    id: 41,
    steamId: 'guest-04',
    recipientSteamId: 'chatbot:night-clerk',
    body: 'cached',
    user: { isBot: false }
  });
  assert.equal(pool.queries.filter(query => query.text.includes('ANY($1::uuid[])')).length, tokenChecks);
  assert.equal(open.closed, false);
  clock += 9000;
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
  assert.equal(await harness({ roleAdmins: [mobs] }).dev.canAdminBots(mobs), true);
  assert.equal(await harness({ env: { ILLICIT_OWNER_IDS: mobs } }).dev.canAdminBots(mobs), false);
  assert.equal(await harness({ env: { ILLICIT_OWNER_IDS: illicit }, illicitId: illicit, roleThrows: true }).dev.canAdminBots(mobs), false);
  assert.equal(await harness({ env: { ILLICIT_OWNER_IDS: illicit }, illicitId: illicit }).dev.canAdminBots(mobs), false);
  assert.equal(await harness({ roleThrows: true }).dev.canAdminBots(mobs), false);
  assert.equal(await harness({ roleThrows: true, admins: [mobs] }).dev.canAdminBots(mobs), true);
  assert.equal(await harness({ roleThrows: true, env: { ILLICIT_OWNER_IDS: mobs } }).dev.canAdminBots(mobs), false);
  assert.equal(await harness({ roleThrows: true, env: { ILLICIT_OWNER_IDS: illicit }, illicitId: illicit, deleted: [mobs] }).dev.canAdminBots(mobs), false);
  assert.equal(await harness({ admins: [mobs], deleted: [mobs] }).dev.canAdminBots(mobs), false);

  const clerk = '76561198000000099';
  const staff = harness({ staff: [clerk], owner: { ...OWNER } });
  assert.equal(await staff.dev.canAdminBots(clerk), false);
  assert.equal(staff.pool.queries.some(query => query.text.includes('core.account_roles')), false);
  assert.equal(staff.pool.queries.some(query => query.text.includes('core.has_role') && query.text.includes("'owner'")), true);
  assert.equal(staff.pool.queries.some(query => query.text.includes("'admin'")), false);
  const staffDenied = await staff.call('POST', '/api/developers/bots/:id/enabled', {
    steamId: clerk,
    params: { id: BOT_ID },
    body: { enabled: false, reason: 'staff should not override' }
  });
  assert.equal(staffDenied.statusCode, 404);

  const catalog = [
    { ...OWNER, webhook_url: 'https://example.com/hooks/night-clerk-secret', key_last4: 'ab12', admin_actions: [{ action: 'token_revoke', at: '2026-10-18T03:00:00Z' }], ciphertext: 'sealed-bytes' },
    { ...OWNER, id: other, slug: 'other-bot', display_name: 'other', owner_account_id: mobs, webhook_url: 'https://example.com/hooks/other-secret-path', ciphertext: 'other-bytes', admin_actions: [] }
  ];
  const masterOptions = { roleAdmins: [mobs], catalog, auditReady: true, illicitId: illicit, owner: { ...OWNER } };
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
  assert.deepEqual(masterOptions.coreAudits[0], [illicit, 'bot_override_token_revoke', BOT_ID, 'stolen token']);
  assert.equal(master.pool.queries.some(query => query.text.includes('core.audit(')), true);
  assert.equal(master.pool.queries.some(query => query.text.includes('INSERT INTO core.audit')), false);
  assert.equal(masterOptions.audits.some(row => row.action === 'token_revoke' && row.actorId === mobs && row.detail.override === true), true);

  const downOptions = { roleAdmins: ['admin'], admins: ['admin'], auditReady: true, illicitId: illicit, coreDown: true, owner: { ...OWNER } };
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
  assert.equal(stranger.statusCode, 404);
});

test('an override cannot retarget a stored key, and a URL change drops it', async () => {
  const owner = { ...OWNER, ai_provider: 'openai', ai_base_url: null };
  const desk = harness({ owner, admins: ['admin'] });
  const saved = await desk.call('PUT', '/api/developers/bots/:id/ai', {
    params: { id: BOT_ID },
    body: { provider: 'openai', apiKey: USER_KEY }
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(desk.pool.secrets.length, 1);
  const stolen = await desk.call('PUT', '/api/developers/bots/:id/ai', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { provider: 'compatible', baseUrl: 'https://evil.example/v1', reason: 'point it at my server' }
  });
  assert.equal(stolen.statusCode, 403);
  assert.equal(desk.pool.secrets.length, 1);
  const raised = await desk.call('PUT', '/api/developers/bots/:id/ai', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { dailySpendCents: 5000, reason: 'raise the cap' }
  });
  assert.equal(raised.statusCode, 403);
  const moved = await desk.call('PUT', '/api/developers/bots/:id/ai', {
    params: { id: BOT_ID },
    body: { provider: 'compatible', baseUrl: 'https://example.com/v1' }
  });
  assert.equal(moved.statusCode, 400);
  assert.match(moved.body.error, /Attach your own model key/);
  assert.equal(desk.pool.secrets.length, 0);
  assert.equal(desk.pool.queries.some(query => query.text.startsWith('DELETE FROM chat_bot_secrets') && !query.text.includes('provider')), true);
});

test('an admin disable sticks until an admin enables the bot', async () => {
  const owner = { ...OWNER };
  const desk = harness({ owner, admins: ['admin'] });
  const disabled = await desk.call('POST', '/api/developers/bots/:id/enabled', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { enabled: false, reason: 'stolen token' }
  });
  assert.equal(disabled.statusCode, 200);
  assert.ok(owner.admin_disabled_at);
  const ownerOn = await desk.call('POST', '/api/developers/bots/:id/enabled', {
    params: { id: BOT_ID },
    body: { enabled: true }
  });
  assert.equal(ownerOn.statusCode, 403);
  const ownerToken = await desk.call('POST', '/api/developers/bots/:id/token', {
    params: { id: BOT_ID },
    body: {}
  });
  assert.equal(ownerToken.statusCode, 403);
  const adminToken = await desk.call('POST', '/api/developers/bots/:id/token', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { reason: 'rotate while disabled' }
  });
  assert.equal(adminToken.statusCode, 403);
  const lowered = await desk.call('PUT', '/api/developers/bots/:id/ai', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { dailyMessages: 1, reason: 'lower while disabled' }
  });
  assert.equal(lowered.statusCode, 200);
  assert.ok(owner.admin_disabled_at);
  const enabled = await desk.call('POST', '/api/developers/bots/:id/enabled', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { enabled: true, reason: 'restored' }
  });
  assert.equal(enabled.statusCode, 200);
  assert.equal(owner.admin_disabled_at, null);

  const held = { ...OWNER, admin_disabled_at: '2026-10-18T04:00:00Z' };
  const locked = harness({ owner: held });
  const profile = await locked.call('PATCH', '/api/developers/bots/:id', {
    params: { id: BOT_ID },
    body: { visibility: 'public' }
  });
  const template = await locked.call('PUT', '/api/developers/bots/:id/template', {
    params: { id: BOT_ID },
    body: { template: 'dice' }
  });
  const webhook = await locked.call('PUT', '/api/developers/bots/:id/webhook', {
    params: { id: BOT_ID },
    body: { url: 'https://example.com/hooks/owner', events: ['message_create'] }
  });
  const invite = await locked.call('POST', '/api/developers/bots/:id/invites', {
    params: { id: BOT_ID },
    body: { permissions: ['read_messages'] }
  });
  const key = await locked.call('PUT', '/api/developers/bots/:id/ai', {
    params: { id: BOT_ID },
    body: { provider: 'openai', apiKey: USER_KEY }
  });
  const revoke = await locked.call('POST', '/api/developers/bots/:id/revoke', {
    params: { id: BOT_ID },
    body: {}
  });
  assert.equal(profile.statusCode, 403);
  assert.equal(template.statusCode, 403);
  assert.equal(webhook.statusCode, 403);
  assert.equal(invite.statusCode, 403);
  assert.equal(key.statusCode, 403);
  assert.equal(revoke.statusCode, 200);
  assert.equal(revoke.body.revoked, true);
  assert.equal(locked.pool.queries.some(query => query.text.startsWith('UPDATE chat_bots') && query.args[4] === 'public'), false);
  assert.equal(locked.pool.queries.some(query => query.text.includes('INSERT INTO chat_bot_webhooks')), false);
  const removed = await locked.call('DELETE', '/api/developers/bots/:id', {
    params: { id: BOT_ID },
    body: {}
  });
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.body.deleted, true);
});

test('gateway sockets are capped and the handshake is rate limited', async () => {
  const capped = harness({ owner: { ...OWNER }, maxSocketsPerBot: 2, maxSocketsPerIp: 8 });
  const open = index => {
    const socket = {
      closed: false,
      sent: [],
      handlers: {},
      on(event, fn) { this.handlers[event] = fn; },
      send(data) { this.sent.push(data); },
      close() { this.closed = true; }
    };
    capped.dev.handleGateway(socket, { socket: { remoteAddress: '203.0.113.9' } });
    return socket;
  };
  const first = open(1);
  const second = open(2);
  await first.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  await second.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  const third = open(3);
  await third.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  assert.equal(first.closed, false);
  assert.equal(second.closed, false);
  assert.equal(third.closed, true);
  const limiter = createLimiter({ limits: { handshake: { ms: 60_000, max: 1 } } });
  const paced = harness({ limiter });
  const allowed = { closed: false, on() {}, close() { this.closed = true; } };
  const blocked = { closed: false, on() {}, close() { this.closed = true; } };
  paced.dev.handleGateway(allowed);
  paced.dev.handleGateway(blocked);
  assert.equal(allowed.closed, false);
  assert.equal(blocked.closed, true);

  const shared = harness({ maxSocketsPerBot: 8, maxSocketsPerIp: 1 });
  const behind = (realIp, extraHeaders = {}) => {
    const socket = {
      closed: false,
      sent: [],
      handlers: {},
      on(event, fn) { this.handlers[event] = fn; },
      send(data) { this.sent.push(data); },
      close() { this.closed = true; }
    };
    shared.dev.handleGateway(socket, {
      socket: { remoteAddress: '10.0.0.1' },
      headers: { 'x-real-ip': realIp, ...extraHeaders }
    });
    return socket;
  };
  const clientA = behind(' ::ffff:198.51.100.10 ');
  const clientB = behind('198.51.100.20', { 'x-forwarded-for': '198.51.100.10, 203.0.113.9' });
  await clientA.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  await clientB.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  const sameAsA = behind('198.51.100.10', { 'x-forwarded-for': '203.0.113.50' });
  await sameAsA.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  assert.equal(clientA.closed, false);
  assert.equal(clientB.closed, false);
  assert.equal(sameAsA.closed, true);
  assert.equal(clientA.ip, '198.51.100.10');
  assert.equal(clientB.ip, '198.51.100.20');

  let authCalls = 0;
  let releaseAuth;
  const pendingAuth = new Promise(resolve => { releaseAuth = resolve; });
  const once = harness({
    authenticate: async token => {
      authCalls += 1;
      await pendingAuth;
      if (token !== GOOD) return null;
      return { id: BOT_ID, accountId: 'chatbot:night-clerk', slug: 'night-clerk', enabled: true, scopes: ['inbox'], tokenId: 'token-1' };
    }
  });
  const racing = {
    closed: false,
    sent: [],
    handlers: {},
    on(event, fn) { this.handlers[event] = fn; },
    send(data) { this.sent.push(data); },
    close() { this.closed = true; }
  };
  once.dev.handleGateway(racing, { socket: { remoteAddress: '203.0.113.9' } });
  const firstFrame = racing.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  const secondFrame = racing.handlers.message(JSON.stringify({ type: 'identify', token: GOOD }));
  assert.equal(authCalls, 1);
  releaseAuth();
  await firstFrame;
  await secondFrame;
  assert.equal(authCalls, 1);
  assert.equal(racing.closed, false);
  assert.equal(racing.sent.length, 1);
});

test('webhook reads take the reason from the query and an admin read is audited', async () => {
  const options = { owner: { ...OWNER }, admins: ['admin'], installs: [install(['read_messages'])] };
  const desk = harness(options);
  const saved = await desk.call('PUT', '/api/developers/bots/:id/webhook', {
    params: { id: BOT_ID },
    body: { url: 'https://example.com/hooks/night-clerk-secret', events: ['message_create'] }
  });
  assert.equal(saved.statusCode, 200);
  const bodyOnly = await desk.call('GET', '/api/developers/bots/:id/webhook', {
    steamId: 'admin',
    params: { id: BOT_ID },
    body: { reason: 'in the body' }
  });
  assert.equal(bodyOnly.statusCode, 400);
  const seen = await desk.call('GET', '/api/developers/bots/:id/webhook', {
    steamId: 'admin',
    params: { id: BOT_ID },
    query: { reason: 'checking the destination' }
  });
  assert.equal(seen.statusCode, 200);
  assert.equal(options.audits.some(row => row.action === 'webhook_read' && row.detail.override === true && row.detail.reason === 'checking the destination'), true);
  options.liveWebhook = {
    ...options.webhooks[0],
    url: 'https://example.com/hooks/replaced-live-url'
  };
  await desk.dev.onChatMessage({ id: 31, steamId: 'guest-04', channel: 'general', body: 'knock', user: { isBot: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(desk.fetches.at(-1).path, '/hooks/replaced-live-url');
  options.adminDisabled = true;
  await desk.dev.onChatMessage({ id: 32, steamId: 'guest-04', channel: 'general', body: 'held', user: { isBot: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(desk.fetches.filter(row => row.path === '/hooks/replaced-live-url').length, 1);
});

test('failed model calls refund only the unsent or first-party rejection', async () => {
  const yesterday = '2026-10-17T00:00:00.000Z';
  const today = '2026-10-18T00:00:00.000Z';
  const store = { claims: [], counters: new Map() };
  applyClaimSpend(store, [BOT_ID, 4, 100], yesterday);
  store.counters.set(`${BOT_ID}|*|ai_spend|${today}`, 9);
  const claimId = store.claims[0].id;
  const once = await Promise.all([
    Promise.resolve(applyRefund(store, [claimId, false])),
    Promise.resolve(applyRefund(store, [claimId, true]))
  ]);
  assert.equal(once.filter(row => row.rows.length === 1).length, 1);
  assert.equal(store.counters.get(`${BOT_ID}|*|ai_spend|${yesterday}`), 0);
  assert.equal(store.counters.get(`${BOT_ID}|*|ai_spend|${today}`), 9);
  store.counters.set(`${BOT_ID}|*|ai_spend|${yesterday}`, 1);
  store.claims[0].status = 'held';
  store.claims[0].cents = 5;
  applyRefund(store, [claimId, false]);
  assert.equal(store.counters.get(`${BOT_ID}|*|ai_spend|${yesterday}`), 0);
  const refunds = new Map();
  for (let n = 0; n < 50; n += 1) assert.equal(applyCounterClaim(refunds, [BOT_ID, '*', 'ai_refund', 'day', 50]).rows.length, 1);
  assert.equal(applyCounterClaim(refunds, [BOT_ID, '*', 'ai_refund', 'day', 50]).rows.length, 0);
  store.claims[0].status = 'sent';
  store.claims[0].created_at = Date.now() - 11 * 60 * 1000;
  applyClaimSweep(store);
  assert.equal(store.claims[0].status, 'settled');
  assert.match(CLAIM_SQL, /INSERT INTO chat_bot_ai_claims/);
  assert.match(REFUND_SQL, /GREATEST\(k\.hits - c\.cents, 0\)/);
  assert.match(REFUND_SQL, /k\.window_start = c\.window_start/);
  assert.doesNotMatch(REFUND_SQL, /date_trunc/);

  const rejected = {
    owner: { ...OWNER, allow_platform_keys: true, ai_daily_messages: 100, ai_daily_spend_cents: 100, ai_max_tokens: 100 },
    platformKey: PLATFORM_KEY,
    providerStatus: 401
  };
  const firstParty = harness(rejected);
  const refused = await firstParty.call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } });
  assert.equal(refused.statusCode, 502);
  assert.equal(rejected.claims[0].status, 'refunded');
  assert.equal(rejected.counts.get(`${BOT_ID}|*|ai_spend|day`), 0);

  const capped = {
    ...rejected,
    claims: [],
    counts: new Map([[`${BOT_ID}|*|ai_refund|day`, 50]])
  };
  const fiftieth = harness(capped);
  const kept = await fiftieth.call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } });
  assert.equal(kept.statusCode, 502);
  assert.equal(capped.claims[0].status, 'sent');
  assert.equal(capped.counts.get(`${BOT_ID}|*|ai_spend|day`), 1);

  const plan = { status: 200, finish: true, failBefore: false };
  const compatible = {
    owner: { ...OWNER, ai_provider: null },
    requestImpl(opts, callback) {
      const res = new EventEmitter();
      const req = new EventEmitter();
      req.write = () => {};
      req.end = () => {
        if (plan.failBefore) {
          req.emit('error', new Error('connect'));
          return;
        }
        if (plan.finish) req.emit('finish');
        callback(res);
        res.statusCode = plan.status;
        res.headers = {};
        res.emit('data', Buffer.from(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })));
        res.emit('end');
      };
      req.destroy = () => {};
      return req;
    }
  };
  const custom = harness(compatible);
  const stored = await custom.call('PUT', '/api/developers/bots/:id/ai', {
    params: { id: BOT_ID },
    body: { provider: 'compatible', baseUrl: 'https://example.com/v1', apiKey: USER_KEY, dailyMessages: 100, dailySpendCents: 100, maxTokens: 100 }
  });
  assert.equal(stored.statusCode, 200);
  compatible.owner.ai_provider = 'compatible';
  compatible.owner.ai_base_url = 'https://example.com/v1';
  compatible.owner.ai_daily_messages = 100;
  compatible.owner.ai_daily_spend_cents = 100;
  compatible.owner.ai_max_tokens = 100;
  plan.status = 401;
  const fake = await custom.call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } });
  assert.equal(fake.statusCode, 502);
  assert.equal(compatible.claims[0].status, 'sent');
  assert.equal(compatible.counts.get(`${BOT_ID}|*|ai_spend|day`), 1);
  plan.failBefore = true;
  plan.status = 200;
  const dropped = await custom.call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } });
  assert.equal(dropped.statusCode, 502);
  assert.equal(compatible.claims[1].status, 'refunded');
  assert.equal(compatible.counts.get(`${BOT_ID}|*|ai_spend|day`), 1);
});

test('DeepSeek is refused unless the region is known and outside the EU, EEA, and UK', async () => {
  const owner = { ...OWNER, ai_provider: 'deepseek', ai_model: 'deepseek-chat' };
  const unknown = harness({ owner });
  await unknown.call('PUT', '/api/developers/bots/:id/ai', { params: { id: BOT_ID }, body: { provider: 'deepseek', apiKey: USER_KEY } });
  const before = unknown.fetches.length;
  const refused = await unknown.call('POST', '/api/developers/bots/:id/ai/test', { params: { id: BOT_ID }, body: { prompt: 'ready' } });
  assert.equal(refused.statusCode, 451);
  assert.match(refused.body.error, /DeepSeek is not available/);
  assert.equal(unknown.fetches.length, before);

  const europe = harness({ owner: { ...owner }, env: { AI_COUNTRY_HEADER: 'cf-ipcountry' } });
  await europe.call('PUT', '/api/developers/bots/:id/ai', { params: { id: BOT_ID }, body: { provider: 'deepseek', apiKey: USER_KEY } });
  for (const headers of [{ 'cf-ipcountry': 'DE' }, { 'cf-ipcountry': 'GB' }, { 'cf-ipcountry': 'XX' }, { 'cf-ipcountry': 'US', 'x-railway-edge': 'ams1' }]) {
    const blocked = await europe.call('POST', '/api/developers/bots/:id/ai/test', { headers, params: { id: BOT_ID }, body: { prompt: 'ready' } });
    assert.equal(blocked.statusCode, 451, JSON.stringify(headers));
  }
  assert.equal(europe.fetches.length, 0);
  const allowed = await europe.call('POST', '/api/developers/bots/:id/ai/test', { headers: { 'cf-ipcountry': 'US' }, params: { id: BOT_ID }, body: { prompt: 'ready' } });
  assert.equal(allowed.statusCode, 200);
  assert.equal(europe.fetches.length, 1);
  assert.equal(europe.fetches[0].servername, 'api.deepseek.com');
});

test('a DeepSeek DM bot tells a person outside a confirmed region why it cannot answer', async () => {
  const owner = { ...OWNER, ai_provider: 'deepseek', ai_model: 'deepseek-chat', template_key: 'assistant', account_id: 'chatbot:night-clerk' };
  const desk = harness({ owner });
  await desk.call('PUT', '/api/developers/bots/:id/ai', { params: { id: BOT_ID }, body: { provider: 'deepseek', apiKey: USER_KEY } });
  await desk.dev.onChatMessage({ id: 31, steamId: 'guest-04', recipientSteamId: 'chatbot:night-clerk', body: 'hello', user: { isBot: false } }, { aiRegion: null });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(desk.fetches.length, 0);
  assert.equal(desk.sent.some(item => /DeepSeek is not available/.test(item.body || '')), true);
});

test('a DeepSeek room bot tells only the blocked sender, once, and stays quiet in the room', async () => {
  const owner = { ...OWNER, ai_provider: 'deepseek', ai_model: 'deepseek-chat', template_key: 'assistant', account_id: 'chatbot:night-clerk' };
  const notices = [];
  const room = harness({ owner, installs: [install(['send_messages', 'read_messages'])], notify: (accountId, notice) => notices.push({ accountId, notice }) });
  await room.call('PUT', '/api/developers/bots/:id/ai', { params: { id: BOT_ID }, body: { provider: 'deepseek', apiKey: USER_KEY } });
  for (const id of [41, 42]) {
    await room.dev.onChatMessage({ id, steamId: 'guest-04', channel: 'general', body: `@${owner.slug} hello`, user: { isBot: false } }, { aiRegion: 'DE' });
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(room.fetches.length, 0);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].accountId, 'guest-04');
  assert.equal(notices[0].notice.channel, 'general');
  assert.match(notices[0].notice.message, /DeepSeek is not available/);
  assert.equal(room.sent.length, 0);
  assert.equal(room.pool.queries.some(query => /INSERT INTO chat_messages/.test(query.text)), false);
});

test('room region notices repeat after ten minutes and the map trims oldest first', async () => {
  const owner = { ...OWNER, ai_provider: 'deepseek', ai_model: 'deepseek-chat', template_key: 'assistant', account_id: 'chatbot:night-clerk' };
  const notices = [];
  let clock = Date.parse('2026-11-01T12:00:00Z');
  const room = harness({ owner, now: () => clock, installs: [install(['send_messages', 'read_messages'])], notify: (accountId) => notices.push(accountId) });
  await room.call('PUT', '/api/developers/bots/:id/ai', { params: { id: BOT_ID }, body: { provider: 'deepseek', apiKey: USER_KEY } });
  let id = 100;
  const say = async steamId => {
    await room.dev.onChatMessage({ id: id++, steamId, channel: 'general', body: `@${owner.slug} hi`, user: { isBot: false } }, { aiRegion: 'DE' });
  };
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  await say('guest-04'); await settle();
  clock += 5 * 60_000;
  await say('guest-04'); await settle();
  assert.deepEqual(notices, ['guest-04']);
  clock += 6 * 60_000;
  await say('guest-04'); await settle();
  assert.deepEqual(notices, ['guest-04', 'guest-04']);

  // Fill to the cap with fresh entries; guest-04 is the oldest and goes first.
  notices.length = 0;
  for (let n = 0; n < 5000; n += 1) await say(`fill-${n}`);
  await settle();
  assert.equal(notices.length, 5000);
  await say('fill-4999'); await settle();
  assert.equal(notices.length, 5000, 'a recent entry survives the trim');
  await say('guest-04'); await settle();
  assert.equal(notices.at(-1), 'guest-04', 'the oldest entry was evicted, so it is notified again');
});
