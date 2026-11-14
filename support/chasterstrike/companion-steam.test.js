'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const steam = require('./companion-steam');

const SECRET = 'companion-steam-secret';
const REALM = 'https://omerta.example/';

test('Steam OpenID starts on the server and the redirect carries no secret', () => {
  const flow = steam.createCompanionSteam({ secret: SECRET, realm: REALM });
  const started = flow.begin('http://127.0.0.1:4312/callback');
  const url = new URL(started.location);
  assert.equal(url.origin + url.pathname, 'https://steamcommunity.com/openid/login');
  assert.equal(url.searchParams.get('openid.mode'), 'checkid_setup');
  assert.equal(url.searchParams.get('openid.realm'), REALM);
  assert.equal(new URL(url.searchParams.get('openid.return_to')).pathname, '/chasterstrike/companion/oauth/steam/callback');
  assert.equal(started.location.includes('/auth/steam/callback'), false);
  assert.equal(started.location.includes(SECRET), false);
  assert.equal(started.location.includes('client_secret'), false);
});

test('a confirmed Steam OpenID becomes a companion session and not an Omerta account', async () => {
  const calls = [];
  const flow = steam.createCompanionSteam({
    secret: SECRET,
    realm: REALM,
    fetchImpl: async (url, options) => {
      calls.push({ url, body: options.body.toString() });
      return { ok: true, text: async () => 'ns:http://specs.openid.net/auth/2.0\nis_valid:true\n' };
    }
  });
  const started = flow.begin('http://127.0.0.1:4312/callback');
  const steamId = '76561198000000000';
  const finished = await flow.finish({
    headers: { cookie: `${steam.COOKIE}=${encodeURIComponent(started.cookie)}` },
    query: {
      state: started.state,
      'openid.mode': 'id_res',
      'openid.return_to': started.returnTo,
      'openid.claimed_id': `https://steamcommunity.com/openid/id/${steamId}`
    }
  });
  const back = new URL(finished.location);
  assert.equal(back.origin, 'http://127.0.0.1:4312');
  assert.equal(calls[0].url, 'https://steamcommunity.com/openid/login');
  assert.match(calls[0].body, /openid.mode=check_authentication/);
  assert.equal(calls[0].body.includes(SECRET), false);
  const redeemed = flow.redeem(back.searchParams.get('code'));
  assert.equal(redeemed.status, 200);
  assert.equal(redeemed.body.provider, 'steam');
  assert.equal(redeemed.body.companionOnly, true);
  assert.equal(redeemed.body.steamId, steamId);
  assert.equal(Object.hasOwn(redeemed.body, 'accountId'), false);
  assert.equal(Object.hasOwn(redeemed.body, 'client_secret'), false);
  assert.equal(flow.redeem(back.searchParams.get('code')).status, 400);
});

test('Steam rejection and a missing realm do not invent an account', async () => {
  const flow = steam.createCompanionSteam({
    secret: SECRET,
    realm: REALM,
    fetchImpl: async () => ({ ok: true, text: async () => 'is_valid:false\n' })
  });
  const started = flow.begin('http://127.0.0.1:4312/callback');
  const finished = await flow.finish({
    headers: { cookie: `${steam.COOKIE}=${encodeURIComponent(started.cookie)}` },
    query: {
      state: started.state,
      'openid.mode': 'id_res',
      'openid.return_to': started.returnTo,
      'openid.claimed_id': 'https://steamcommunity.com/openid/id/76561198000000000'
    }
  });
  assert.match(new URL(finished.location).searchParams.get('error'), /rejected/);
  assert.equal(steam.createCompanionSteam({ secret: '', realm: REALM }).begin('http://127.0.0.1:1/callback').status, 404);
});

test('companion Steam sign-in is not the account-creating website callback', () => {
  const source = fs.readFileSync(path.join(__dirname, 'companion-steam.js'), 'utf8');
  assert.equal(source.includes('saveAuthenticatedUser'), false);
  assert.equal(source.includes('INSERT'), false);
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const callback = server.slice(server.indexOf("app.get('/auth/chaster/callback'"), server.indexOf("app.get('/auth/reddit'"));
  assert.match(callback, /if \(!chasterCompanionOauth\.owns\(req\)\) return completeDirectOAuth/);
  const websiteSteam = server.slice(server.indexOf('async function completeSteamOpenId'), server.indexOf('function directOAuthConfig'));
  assert.equal(websiteSteam.includes('companion/oauth/steam'), false);
  assert.match(server, /createCompanionSteam/);
});
