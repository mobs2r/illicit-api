'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createChatAdmin, registerChatAdminRoutes } = require('./chat-admin');

const roles = {
  admin: { admin: true, staff: true, canModerate: true, canBan: true },
  mod: { admin: false, staff: true, canModerate: true, canBan: false },
  player: { admin: false, staff: false, canModerate: false, canBan: false }
};

function harness() {
  const routes = {};
  const queries = [];
  const app = {
    get: (paths, ...handlers) => [].concat(paths).forEach(route => { routes[`GET ${route}`] = handlers.at(-1); }),
    post: (route, ...handlers) => { routes[`POST ${route}`] = handlers.at(-1); }
  };
  const pool = { query: async (sql, args) => { queries.push({ sql: sql.replace(/\s+/g, ' '), args }); return { rows: [] }; } };
  const moderation = { role: async id => roles[id] || roles.player };
  registerChatAdminRoutes(app, {
    pool, moderation, requireUser: () => {}, rateLimit: () => true, adultAccess: async () => false,
    hidden: () => {}, staticDir: path.join(__dirname, 'chat-admin'), isValidPlayerId: id => /^(admin|mod|player|local:[a-f0-9-]+)$/.test(id)
  });
  async function call(method, route, steamId, { body = {}, query = {}, params = {} } = {}) {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.statusCode = code; return this; }, json(data) { this.body = data; return this; }, sendFile(file) { this.file = file; } };
    await routes[`${method} ${route}`]({ steamId, body, query, params }, res);
    return res;
  }
  return { routes, queries, call };
}

test('every data route rejects players who are not site chat staff', async () => {
  const { routes, call } = harness();
  const dataRoutes = Object.keys(routes).filter(key => key.includes('/api/admin/chat'));
  assert.ok(dataRoutes.length >= 12);
  for (const key of dataRoutes) {
    const [method, route] = key.split(' ');
    const res = await call(method, route, 'player', { params: { id: '1' } });
    assert.equal(res.statusCode, 403, key);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  }
});

test('the word filter is limited to administrators', async () => {
  const { call } = harness();
  assert.equal((await call('GET', '/api/admin/chat/terms', 'mod')).statusCode, 403);
  assert.equal((await call('GET', '/api/admin/chat/terms', 'admin')).statusCode, 200);
});

test('message search escapes LIKE wildcards and never includes direct messages', async () => {
  const { call, queries } = harness();
  const res = await call('GET', '/api/admin/chat/messages', 'mod', { query: { q: '100%_off\\', status: 'nope', channel: 'dm' } });
  assert.equal(res.statusCode, 200);
  const { sql, args } = queries.at(-1);
  assert.match(sql, /cm\.recipient_steam_id IS NULL AND cm\.channel <> 'dm'/);
  assert.match(sql, /\$1::boolean OR cm\.channel <> 'nsfw'/);
  assert.equal(args[0], false);
  assert.equal(args[1], null, 'unknown channels are ignored');
  assert.equal(args[3], '%100\\%\\_off\\\\%');
  assert.equal(args[4], 'all');
});

test('bulk delete is bounded and runs through shared moderation authorization', async () => {
  const authorized = [];
  const client = { query: async () => ({ rows: [{ id: 9, steam_id: 'local:ab', channel: 'general' }] }), release() {} };
  const admin = createChatAdmin({ connect: async () => client }, { authorize: async (...args) => authorized.push(args) });
  await assert.rejects(admin.purgeUser('mod', 'local:ab', 0, 'x', false), error => error.statusCode === 400);
  await assert.rejects(admin.purgeUser('mod', 'local:ab', 169, 'x', false), error => error.statusCode === 400);
  const removed = await admin.purgeUser('mod', 'local:ab', 24, 'spam', false);
  assert.deepEqual(removed, [{ id: 9, steamId: 'local:ab', channel: 'general', recipientSteamId: '' }]);
  assert.deepEqual(authorized[0].slice(0, 4), ['mod', 'local:ab', 'general', 'canModerate']);
});

test('the panel page is not frameable and the audit schema accepts restores', async () => {
  const { call } = harness();
  const res = await call('GET', '/admin/chat', undefined);
  assert.equal(res.headers['X-Frame-Options'], 'DENY');
  assert.match(res.headers['Content-Security-Policy'], /frame-ancestors 'none'/);
  assert.match(res.file, /chat-admin[\\/]index\.html$/);
  const schema = fs.readFileSync(path.join(__dirname, 'chat-moderation-schema.sql'), 'utf8');
  assert.match(schema, /CHECK \(action IN \('hide', 'restore', 'ban', 'timeout', 'unban'\)\)/);
  const page = fs.readFileSync(path.join(__dirname, 'chat-admin', 'index.html'), 'utf8');
  assert.doesNotMatch(page, /<script>|\sstyle=|\son[a-z]+=/i, 'page must work under a self-only CSP');
});

test('Atlantis panel hides #trade/#nsfw, rebrands the page and enables Place', async () => {
  process.env.PRODUCT_PROFILE = 'atlantis';
  const { chatAdminProduct } = require('./atlantis-interface');
  const routes = {};
  const queries = [];
  const app = {
    get: (paths, ...handlers) => [].concat(paths).forEach(route => { routes[`GET ${route}`] = handlers.at(-1); }),
    post: (route, ...handlers) => { routes[`POST ${route}`] = handlers.at(-1); }
  };
  const pool = { query: async (sql, args) => { queries.push({ sql: sql.replace(/\s+/g, ' '), args }); return { rows: [] }; } };
  registerChatAdminRoutes(app, {
    pool, moderation: { role: async id => roles[id] || roles.player }, requireUser: () => {}, rateLimit: () => true,
    adultAccess: async () => false, hidden: () => {}, staticDir: path.join(__dirname, 'chat-admin'),
    isValidPlayerId: id => /^(admin|mod|player)$/.test(id), product: chatAdminProduct
  });
  const res = () => ({ statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; }, type(t) { this.contentType = t; return this; }, send(body) { this.sent = body; return this; }, sendFile(file) { this.file = file; } });

  const me = res();
  await routes['GET /api/admin/chat/me']({ steamId: 'mod', query: {} }, me);
  assert.deepEqual(me.body.product, { name: 'Atlantis', place: true });

  const list = res();
  await routes['GET /api/admin/chat/messages']({ steamId: 'mod', query: { channel: 'trade' } }, list);
  assert.equal(queries.at(-1).args[1], null, '#trade filter is ignored');
  assert.deepEqual(queries.at(-1).args[7], ['trade', 'nsfw']);

  const restrict = res();
  await routes['POST /api/admin/chat/restrictions']({ steamId: 'admin', body: { steamId: 'player', channel: 'trade', minutes: 10 } }, restrict);
  assert.equal(restrict.statusCode, 400);

  const page = res();
  await routes['GET /admin/chat']({}, page);
  assert.equal(page.headers['X-Frame-Options'], 'DENY');
  assert.match(page.sent, /Atlantis/);
  assert.doesNotMatch(page.sent, /Omerta|value="(?:trade|nsfw)"/);
  const css = res();
  await routes['GET /admin/chat/style.css']({}, css);
  assert.doesNotMatch(css.sent, /#db826b/i, 'Omerta red accent is tinted to Atlantis blue');
});
