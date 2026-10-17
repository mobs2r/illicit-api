'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDiscordLink } = require('./discord-link');

const steamId = '76561198000000001';
const otherSteam = '76561198000000002';
const discordId = '100000000000000042';
const redirectUri = 'https://illicit.up.railway.app/auth/chasterstrike/discord/callback';
const source = { role: 'wearer', userId: 'wearer', session: { sessionId: 'session', lock: { _id: 'lock', user: { _id: 'wearer' } } } };

function response() {
  return {
    statusCode: 200, body: null, redirected: '', headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    type() { return this; },
    send(data) { this.body = data; return this; },
    redirect(url) { this.redirected = url; return this; }
  };
}
function harness(options = {}) {
  const routes = {};
  const calls = [];
  const rows = options.rows || [];
  const sql = [];
  const client = { released: 0, query: async (text, args) => { sql.push([text, args]); return query(text, args); }, release() { this.released += 1; } };
  function query(text, args) {
    if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] };
    if (text.startsWith('SELECT steam_id FROM chasterstrike_discord_links')) {
      const row = rows.find(item => item.discord_user_id === args[0]);
      return { rows: row ? [{ steam_id: row.steam_id }] : [] };
    }
    if (text.startsWith('SELECT discord_user_id FROM chasterstrike_discord_links')) {
      const row = rows.find(item => item.steam_id === args[0]);
      return { rows: row ? [{ discord_user_id: row.discord_user_id }] : [] };
    }
    if (text.startsWith('DELETE FROM chasterstrike_discord_links')) {
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        if (rows[index].steam_id === args[0] && rows[index].discord_user_id !== args[1]) rows.splice(index, 1);
      }
      return { rows: [] };
    }
    if (text.startsWith('INSERT INTO chasterstrike_discord_links')) {
      const existing = rows.find(item => item.discord_user_id === args[0]);
      if (existing) Object.assign(existing, { steam_id: args[1], chaster_user_id: args[2], username: args[3] });
      else rows.push({ discord_user_id: args[0], steam_id: args[1], chaster_user_id: args[2], username: args[3] });
      return { rows: [] };
    }
    throw new Error('Unexpected SQL ' + text);
  }
  const fetchImpl = async (url, init) => {
    calls.push([url, init]);
    if (url.endsWith('/oauth2/token')) return { ok: options.tokenOk !== false, json: async () => ({ access_token: options.token || 'access-token-value' }) };
    return { ok: options.userOk !== false, json: async () => options.profile || { id: discordId, username: 'player', global_name: 'Player Name' } };
  };
  const link = createDiscordLink({
    pool: { connect: async () => client, query },
    clientId: options.clientId === undefined ? '100000000000000123' : options.clientId,
    clientSecret: options.clientSecret === undefined ? 'client-secret' : options.clientSecret,
    redirectUri: options.redirectUri === undefined ? redirectUri : options.redirectUri,
    steamIdentity: async () => options.steam === undefined ? steamId : options.steam,
    ensureSchema: async () => {},
    rateLimit: () => options.allowed !== false,
    fetch: fetchImpl
  });
  link.register({
    post(route, _auth, handler) { routes[route] = handler; },
    get(route, handler) { routes[route] = handler; }
  }, (_req, _res, next) => next());
  return { routes, calls, rows, sql, client, link };
}
const start = (f, sessionSource = source) => {
  const res = response();
  return f.routes['/api/chasterstrike/extension/discord-link']({ chasterExtensionSession: sessionSource, session: {} }, res).then(() => res);
};

test('linking stays on this app and uses the Chaster-Strike Discord application', async () => {
  const f = harness();
  const res = await start(f);
  assert.equal(res.statusCode, 200);
  assert.match(res.body.url, /^\/auth\/chasterstrike\/discord\?ticket=[a-f0-9]{64}$/);
  assert.doesNotMatch(res.body.url, /omerta\.chat/);
  const session = { save(callback) { callback(); } };
  const redirect = response();
  await f.routes['/auth/chasterstrike/discord']({ query: { ticket: res.body.url.split('=')[1] }, session }, redirect);
  const authorize = new URL(redirect.redirected);
  assert.equal(authorize.origin, 'https://discord.com');
  assert.equal(authorize.pathname, '/oauth2/authorize');
  assert.equal(authorize.searchParams.get('client_id'), '100000000000000123');
  assert.equal(authorize.searchParams.get('scope'), 'identify');
  assert.equal(authorize.searchParams.get('redirect_uri'), redirectUri);
  assert.equal(authorize.searchParams.get('prompt'), 'consent');
  assert.doesNotMatch(redirect.redirected, /client-secret|Bot |DISCORD_BOT_TOKEN|omerta\.chat/);
  const done = response();
  await f.routes['/auth/chasterstrike/discord/callback']({
    query: { state: session.strikeDiscord.state, code: 'authorization-code' },
    session
  }, done);
  assert.equal(done.statusCode, 200);
  assert.match(done.body, /Discord linked/);
  assert.doesNotMatch(done.body, /omerta\.chat/);
  assert.equal(f.rows[0].discord_user_id, discordId);
  assert.equal(f.rows[0].steam_id, steamId);
  assert.equal(f.rows[0].username, 'Player Name');
  assert.equal(f.calls[0][0], 'https://discord.com/api/oauth2/token');
  assert.match(String(f.calls[0][1].body), /client_secret=client-secret/);
  assert.equal(f.calls[1][1].headers.Authorization, 'Bearer access-token-value');
  assert.doesNotMatch(f.calls[1][1].headers.Authorization, /^Bot /);
  assert.equal(f.client.released, 1);
  assert.equal(await f.link.isLinked(steamId), true);
});

test('a Discord account already linked to another Steam id is refused', async () => {
  const f = harness({ rows: [{ discord_user_id: discordId, steam_id: otherSteam }] });
  const res = await start(f);
  const session = { save(callback) { callback(); }, strikeDiscord: null };
  await f.routes['/auth/chasterstrike/discord']({ query: { ticket: res.body.url.split('=')[1] }, session }, response());
  const done = response();
  await f.routes['/auth/chasterstrike/discord/callback']({ query: { state: session.strikeDiscord.state, code: 'authorization-code' }, session }, done);
  assert.equal(done.statusCode, 409);
  assert.match(done.body, /already linked/);
  assert.equal(f.rows.length, 1);
  assert.equal(f.rows[0].steam_id, otherSteam);
  assert.ok(f.sql.some(([text]) => text === 'ROLLBACK'));
});

test('linking again replaces the Discord account on the same Steam id', async () => {
  const f = harness({ rows: [{ discord_user_id: '100000000000000099', steam_id: steamId }] });
  const res = await start(f);
  const session = { save(callback) { callback(); } };
  await f.routes['/auth/chasterstrike/discord']({ query: { ticket: res.body.url.split('=')[1] }, session }, response());
  await f.routes['/auth/chasterstrike/discord/callback']({ query: { state: session.strikeDiscord.state, code: 'authorization-code' }, session }, response());
  assert.deepEqual(f.rows.map(row => row.discord_user_id), [discordId]);
});

test('expired, mismatched, and unconfigured attempts do not call Discord', async () => {
  const missingSteam = harness({ steam: null });
  const denied = await start(missingSteam);
  assert.equal(denied.statusCode, 401);
  assert.match(denied.body.error, /Connect Steam/);
  const closed = harness({ clientSecret: '' });
  const unconfigured = await start(closed);
  assert.equal(unconfigured.statusCode, 503);
  const limited = harness({ allowed: false });
  assert.equal((await start(limited)).statusCode, 429);
  const f = harness();
  const redirect = response();
  await f.routes['/auth/chasterstrike/discord']({ query: { ticket: 'ab'.repeat(32) }, session: { save(callback) { callback(); } } }, redirect);
  assert.equal(redirect.statusCode, 401);
  assert.equal(redirect.redirected, '');
  const callback = response();
  await f.routes['/auth/chasterstrike/discord/callback']({ query: { state: 'nope', code: 'authorization-code' }, session: {} }, callback);
  assert.equal(callback.statusCode, 401);
  assert.equal(f.calls.length, 0);
  for (const bad of ['https://omerta.chat/auth/chasterstrike/discord/callback', 'https://www.omerta.chat/auth/chasterstrike/discord/callback', 'http://example.com/auth/chasterstrike/discord/callback', 'https://illicit.up.railway.app/auth/discord/callback']) {
    assert.equal(harness({ redirectUri: bad }).link.configured(), false);
  }
  assert.equal(harness().link.configured(), true);
});

test('the link module and server wiring stay off the Omerta Discord application', () => {
  const sourceText = fs.readFileSync(path.join(__dirname, 'discord-link.js'), 'utf8');
  assert.doesNotMatch(sourceText, /DISCORD_BOT_TOKEN|DISCORD_CLIENT_SECRET|DISCORD_CLIENT_ID|omerta\.chat\/\?/);
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const block = server.slice(server.indexOf('createDiscordLink({'), server.indexOf('createDiscordLink({') + 700);
  assert.match(block, /clientSecret: process\.env\.CHASTERSTRIKE_DISCORD_CLIENT_SECRET/);
  assert.match(block, /redirectUri: process\.env\.CHASTERSTRIKE_DISCORD_REDIRECT_URI/);
  assert.doesNotMatch(block, /(?<!CHASTERSTRIKE_)DISCORD_BOT_TOKEN|(?<!CHASTERSTRIKE_)DISCORD_CLIENT_SECRET|(?<!CHASTERSTRIKE_)DISCORD_CLIENT_ID/);
  const main = fs.readFileSync(path.join(__dirname, 'extension-main.js'), 'utf8');
  assert.match(main, /id="discordLink"/);
  assert.match(main, /function linkDiscord/);
  assert.match(main, /api\('discord-link'\)/);
  assert.doesNotMatch(main, /omerta\.chat/);
  const example = fs.readFileSync(path.join(__dirname, '../../.env.example'), 'utf8');
  assert.match(example, /CHASTERSTRIKE_DISCORD_CLIENT_SECRET=/);
  assert.match(example, /CHASTERSTRIKE_DISCORD_REDIRECT_URI=/);
});
