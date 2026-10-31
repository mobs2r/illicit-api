'use strict';

// Chaster sign-in for the desktop companion. The app never sees the client
// secret. The browser is sent to Chaster with the already-registered
// CHASTER_CALLBACK_URL, this server exchanges the code, then the app redeems
// a short-lived sealed handoff over its own loopback. This path does not
// create an Omerta account. The website login is a different callback branch.

const crypto = require('crypto');

const AUTHORIZE_URL = 'https://sso.chaster.app/auth/realms/app/protocol/openid-connect/auth';
const TOKEN_URL = 'https://sso.chaster.app/auth/realms/app/protocol/openid-connect/token';
const USERINFO_URL = 'https://sso.chaster.app/auth/realms/app/protocol/openid-connect/userinfo';
const COOKIE = 'chasterstrike_companion_oauth';
const HANDOFF_MS = 60 * 1000;
const STATE_MS = 10 * 60 * 1000;

function enabled(env = process.env) {
  const flag = String(env.CHASTERSTRIKE_COMPANION_OAUTH ?? '').trim().toLowerCase();
  if (['0', 'false', 'off', 'no'].includes(flag)) return false;
  return Boolean(String(env.CHASTER_CLIENT_ID || '').trim()
    && String(env.CHASTER_CLIENT_SECRET || '').trim()
    && String(env.CHASTER_CALLBACK_URL || '').trim());
}

function loopbackUrl(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { return ''; }
  if (url.protocol !== 'http:') return '';
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return '';
  if (url.username || url.password || url.port === '') return '';
  return url.toString();
}

function keyFor(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest();
}

function seal(payload, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFor(secret), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function unseal(token, secret) {
  try {
    const raw = Buffer.from(String(token || ''), 'base64url');
    if (raw.length < 29) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const body = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyFor(secret), iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return '';
}

function firstQuery(value) {
  return String(Array.isArray(value) ? value[0] : value || '');
}

function publicTokens(tokenSet, scope) {
  return {
    accessToken: String(tokenSet.access_token || ''),
    refreshToken: String(tokenSet.refresh_token || ''),
    expiresIn: Number(tokenSet.expires_in) || 0,
    tokenType: String(tokenSet.token_type || 'Bearer'),
    scope: String(tokenSet.scope || scope || ''),
    provider: 'chaster',
    // Companion Chaster login never creates or returns an Omerta account.
    companionOnly: true
  };
}

function createCompanionOauth({ env = process.env, fetchImpl = fetch, now = Date.now, randomBytes = crypto.randomBytes, scope = '' } = {}) {
  const clientId = String(env.CHASTER_CLIENT_ID || '').trim();
  const clientSecret = String(env.CHASTER_CLIENT_SECRET || '').trim();
  const callbackUrl = String(env.CHASTER_CALLBACK_URL || '').trim();
  const scopes = scope || 'openid profile offline_access locks keyholder';
  const spent = new Set();

  function authorizeUrl(state, verifier) {
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', callbackUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scopes);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('code_challenge', crypto.createHash('sha256').update(verifier).digest('base64url'));
    url.searchParams.set('prompt', 'consent');
    return url.toString();
  }

  function begin(loopback) {
    if (!enabled(env)) return { status: 404, error: 'Companion Chaster sign-in is not configured.' };
    const target = loopbackUrl(loopback);
    if (!target) return { status: 400, error: 'loopback must be http://127.0.0.1 or http://localhost with a port.' };
    const state = randomBytes(24).toString('hex');
    const verifier = randomBytes(48).toString('base64url');
    const cookie = seal({ state, verifier, loopback: target, exp: now() + STATE_MS }, clientSecret);
    return { status: 302, location: authorizeUrl(state, verifier), cookie, state };
  }

  function payloadFrom(req) {
    if (!enabled(env)) return null;
    const state = firstQuery(req.query && req.query.state);
    const cookie = readCookie(req.headers && req.headers.cookie, COOKIE);
    const payload = unseal(cookie, clientSecret);
    if (!payload || payload.state !== state || !payload.verifier || !payload.loopback) return null;
    if (Number(payload.exp) <= now()) return null;
    return payload;
  }

  async function exchange(body) {
    const response = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error_description || data.error || 'Chaster token exchange failed');
      error.statusCode = response.status;
      throw error;
    }
    return data;
  }

  async function finish(req) {
    const saved = payloadFrom(req);
    if (!saved) return null;
    const error = firstQuery(req.query && req.query.error);
    const code = firstQuery(req.query && req.query.code);
    const back = new URL(saved.loopback);
    if (error || !code) {
      back.searchParams.set('error', error || 'missing_code');
      return { location: back.toString(), clearCookie: true };
    }
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: callbackUrl,
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: saved.verifier
    });
    let tokenSet;
    try {
      tokenSet = await exchange(body);
    } catch (error) {
      back.searchParams.set('error', 'token_exchange_failed');
      console.error('companion chaster oauth failed:', error.message);
      return { location: back.toString(), clearCookie: true };
    }
    const handoff = seal({
      jti: randomBytes(16).toString('hex'),
      exp: now() + HANDOFF_MS,
      tokens: publicTokens(tokenSet, scopes)
    }, clientSecret);
    back.searchParams.set('code', handoff);
    return { location: back.toString(), clearCookie: true };
  }

  function redeem(code) {
    if (!enabled(env)) return { status: 404, error: 'Companion Chaster sign-in is not configured.' };
    const payload = unseal(code, clientSecret);
    if (!payload || !payload.tokens || Number(payload.exp) <= now()) return { status: 400, error: 'Sign-in code expired.' };
    if (spent.has(payload.jti)) return { status: 400, error: 'Sign-in code was already used.' };
    spent.add(payload.jti);
    return { status: 200, body: payload.tokens };
  }

  async function refresh(refreshToken) {
    if (!enabled(env)) return { status: 404, error: 'Companion Chaster sign-in is not configured.' };
    const token = String(refreshToken || '').trim();
    if (!token) return { status: 400, error: 'Refresh token is required.' };
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: token,
      client_id: clientId,
      client_secret: clientSecret
    });
    const tokenSet = await exchange(body);
    return { status: 200, body: publicTokens(tokenSet, scopes) };
  }

  function owns(req) {
    return Boolean(payloadFrom(req));
  }

  function register(app, { rateLimit, reportEvent } = {}) {
    const limit = (req, res) => {
      if (typeof rateLimit === 'function' && !rateLimit(`chasterstrike-companion-oauth:${req.ip}`, 60000, 30)) {
        res.status(429).type('text/plain').send('Too many requests.');
        return false;
      }
      return true;
    };
    const cookieOptions = {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: STATE_MS,
      path: '/auth/chaster',
      secure: callbackUrl.startsWith('https:')
    };
    app.get('/chasterstrike/companion/oauth/start', (req, res) => {
      if (!limit(req, res)) return undefined;
      const started = begin(req.query.loopback);
      if (started.status !== 302) return res.status(started.status).type('text/plain').send(started.error);
      res.cookie(COOKIE, started.cookie, cookieOptions);
      return res.redirect(started.location);
    });
    app.post('/chasterstrike/companion/oauth/redeem', (req, res) => {
      if (!limit(req, res)) return undefined;
      const result = redeem(req.body && req.body.code);
      return res.status(result.status).json(result.body || { error: result.error });
    });
    app.post('/chasterstrike/companion/oauth/refresh', (req, res) => {
      if (!limit(req, res)) return undefined;
      return refresh(req.body && req.body.refreshToken).then(result => {
        res.status(result.status).json(result.body || { error: result.error });
      }).catch(error => {
        res.status(502).json({ error: 'Chaster did not refresh the session.' });
        console.error('companion chaster refresh failed:', error.message);
      });
    });
    app.post('/api/chasterstrike/companion/event', (req, res) => {
      if (!limit(req, res)) return undefined;
      if (!enabled(env)) return res.status(404).json({ error: 'Companion Chaster sign-in is not configured.' });
      const header = String(req.headers.authorization || '');
      const accessToken = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (typeof reportEvent !== 'function') return res.status(404).json({ error: 'Live lock events are not configured.' });
      return reportEvent({ accessToken, ...(req.body || {}) }).then(result => {
        res.status(result.status).json(result.body);
      }).catch(error => {
        res.status(502).json({ error: 'The lock event could not be posted.' });
        console.error('companion lock event failed:', error.message);
      });
    });
  }

  return { begin, finish, redeem, refresh, owns, payloadFrom, register };
}

module.exports = {
  AUTHORIZE_URL,
  COOKIE,
  TOKEN_URL,
  USERINFO_URL,
  createCompanionOauth,
  enabled,
  loopbackUrl,
  publicTokens,
  readCookie,
  seal,
  unseal
};
