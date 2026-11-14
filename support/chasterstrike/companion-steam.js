'use strict';

// Steam OpenID for the LockLink companion. The desktop app never sees an API
// key. This path checks the assertion with Steam and returns a sealed
// companion session. It does not create or link an Omerta account.

const crypto = require('crypto');
const { loopbackUrl, readCookie, seal, unseal } = require('./companion-oauth');

const COOKIE = 'locklink_companion_steam';
const HANDOFF_MS = 60 * 1000;
const STATE_MS = 10 * 60 * 1000;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const IDENTIFIER = 'http://specs.openid.net/auth/2.0/identifier_select';

function first(value) {
  return String(Array.isArray(value) ? value[0] : value || '');
}

function callbackFor(realm, state) {
  const url = new URL('/chasterstrike/companion/oauth/steam/callback', realm);
  url.searchParams.set('state', state);
  return url.toString();
}

function createCompanionSteam({ secret, realm, fetchImpl = fetch, now = Date.now, randomBytes = crypto.randomBytes } = {}) {
  const key = String(secret || '');
  const site = String(realm || '');
  const spent = new Set();

  function configured() {
    return Boolean(key && site);
  }

  function begin(loopback) {
    if (!configured()) return { status: 404, error: 'Steam sign-in is not configured.' };
    const target = loopbackUrl(loopback);
    if (!target) return { status: 400, error: 'loopback must be http://127.0.0.1 or http://localhost with a port.' };
    const state = randomBytes(24).toString('hex');
    const returnTo = callbackFor(site, state);
    const cookie = seal({ state, loopback: target, returnTo, exp: now() + STATE_MS }, key);
    const url = new URL('https://steamcommunity.com/openid/login');
    url.searchParams.set('openid.ns', 'http://specs.openid.net/auth/2.0');
    url.searchParams.set('openid.mode', 'checkid_setup');
    url.searchParams.set('openid.return_to', returnTo);
    url.searchParams.set('openid.realm', site);
    url.searchParams.set('openid.identity', IDENTIFIER);
    url.searchParams.set('openid.claimed_id', IDENTIFIER);
    return { status: 302, location: url.toString(), cookie, state, returnTo };
  }

  async function verify(query) {
    const mode = String(query['openid.mode'] || '');
    if (mode !== 'id_res') {
      throw Object.assign(new Error('Steam did not confirm this sign-in.'), { statusCode: 400 });
    }
    const claimed = String(query['openid.claimed_id'] || query['openid.identity'] || '');
    const match = claimed.match(/^https:\/\/steamcommunity\.com\/openid\/id\/(7656119\d{10})$/);
    if (!match) throw Object.assign(new Error('Steam did not return a SteamID64.'), { statusCode: 400 });
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
      if (!name.startsWith('openid.') || value == null || value === '') continue;
      params.set(name, String(value).slice(0, 500));
    }
    params.set('openid.mode', 'check_authentication');
    const response = await fetchImpl('https://steamcommunity.com/openid/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/plain' },
      body: params
    });
    const text = typeof response.text === 'function' ? await response.text() : '';
    if (!response.ok || !/^is_valid\s*:\s*true\s*$/mi.test(text)) {
      throw Object.assign(new Error('Steam rejected this sign-in.'), { statusCode: 401 });
    }
    return match[1];
  }

  function savedFrom(req) {
    const state = first(req.query && req.query.state);
    const payload = unseal(readCookie(req.headers && req.headers.cookie, COOKIE), key);
    if (!payload || payload.state !== state || !payload.loopback || !payload.returnTo) return null;
    if (Number(payload.exp) <= now()) return null;
    return payload;
  }

  async function finish(req) {
    if (!configured()) return { status: 404, error: 'Steam sign-in is not configured.' };
    const saved = savedFrom(req);
    if (!saved) return { status: 400, error: 'Steam sign-in expired.' };
    const back = new URL(saved.loopback);
    const mode = first(req.query && req.query['openid.mode']);
    if (mode === 'cancel' || mode === 'error') {
      back.searchParams.set('error', 'Steam sign-in was cancelled.');
      return { location: back.toString(), clearCookie: true };
    }
    const query = {};
    for (const [name, value] of Object.entries(req.query || {})) {
      if (name.startsWith('openid.')) query[name] = first(value).slice(0, 500);
    }
    if (query['openid.return_to'] !== saved.returnTo) {
      back.searchParams.set('error', 'Steam returned an unexpected callback.');
      return { location: back.toString(), clearCookie: true };
    }
    try {
      const steamId = await verify(query);
      const sessionToken = seal({
        kind: 'locklink-companion',
        provider: 'steam',
        steamId,
        exp: now() + SESSION_MS
      }, key);
      const code = seal({
        jti: randomBytes(16).toString('hex'),
        exp: now() + HANDOFF_MS,
        session: { provider: 'steam', steamId, sessionToken, companionOnly: true }
      }, key);
      back.searchParams.set('code', code);
      return { location: back.toString(), clearCookie: true };
    } catch (error) {
      back.searchParams.set('error', 'Steam rejected this sign-in.');
      console.error('companion steam openid failed:', error.message);
      return { location: back.toString(), clearCookie: true };
    }
  }

  function redeem(code) {
    if (!configured()) return { status: 404, error: 'Steam sign-in is not configured.' };
    const payload = unseal(code, key);
    if (!payload || !payload.session || payload.session.companionOnly !== true || Number(payload.exp) <= now()) {
      return { status: 400, error: 'Sign-in code expired.' };
    }
    if (payload.session.provider !== 'steam' || !payload.session.sessionToken) {
      return { status: 400, error: 'Sign-in code expired.' };
    }
    if (spent.has(payload.jti)) return { status: 400, error: 'Sign-in code was already used.' };
    spent.add(payload.jti);
    return { status: 200, body: payload.session };
  }

  function register(app, { rateLimit } = {}) {
    const limit = (req, res) => {
      if (typeof rateLimit === 'function' && !rateLimit(`locklink-steam:${req.ip}`, 60000, 30)) {
        res.status(429).type('text/plain').send('Too many requests.');
        return false;
      }
      return true;
    };
    const cookieOptions = {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: STATE_MS,
      path: '/chasterstrike/companion/oauth/steam',
      secure: site.startsWith('https:')
    };
    app.get('/chasterstrike/companion/oauth/steam/start', (req, res) => {
      if (!limit(req, res)) return undefined;
      const started = begin(req.query.loopback);
      if (started.status !== 302) return res.status(started.status).type('text/plain').send(started.error);
      res.cookie(COOKIE, started.cookie, cookieOptions);
      return res.redirect(started.location);
    });
    app.get('/chasterstrike/companion/oauth/steam/callback', (req, res) => {
      if (!limit(req, res)) return undefined;
      return finish(req).then(result => {
        res.clearCookie(COOKIE, { path: cookieOptions.path });
        if (!result.location) return res.status(result.status).type('text/plain').send(result.error);
        return res.redirect(result.location);
      }).catch(error => {
        console.error('companion steam callback failed:', error.message);
        return res.status(502).type('text/plain').send('Steam sign-in failed.');
      });
    });
    app.post('/chasterstrike/companion/oauth/steam/redeem', (req, res) => {
      if (!limit(req, res)) return undefined;
      const result = redeem(req.body && req.body.code);
      return res.status(result.status).json(result.body || { error: result.error });
    });
  }

  return { begin, finish, redeem, verify, register };
}

module.exports = { COOKIE, createCompanionSteam };
