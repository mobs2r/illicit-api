'use strict';
const express = require('express');
const session = require('express-session');
const { Passport } = require('passport');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const path = require('node:path');
const { CATALOG } = require('./economy');
const { rateLimit } = require('express-rate-limit');
const { exactOrigin, embedOrigins, releaseMode } = require('./config');
function equal(a, b) { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && x.length > 0 && timingSafeEqual(x, y); }
const route = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
function createApp({ store, sessionStore, env }) {
  const app = express(); const passport = new Passport();
  releaseMode(env);
  const origin = exactOrigin(env.ATLANTIS_ORIGIN, env.NODE_ENV !== 'production');
  const parents = embedOrigins(env.ATLANTIS_EMBED_ALLOWED_ORIGINS);
  const secure = origin.startsWith('https:');
  app.disable('x-powered-by'); app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set({ 'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors ${parents.length ? parents.join(' ') : "'none'"}; base-uri 'none'; form-action 'self'`, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' });
    if (secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.get('/health', route(async (_req, res) => { await store.ready(); res.json({ status: 'ok', product: 'atlantis' }); }));
  // Single-replica request limits apply before password checks.
  app.use(rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }));
  if (env.ATLANTIS_PRIVATE_PASSWORD) app.use((req, res, next) => {
    const encoded = String(req.headers.authorization || '');
    const pair = encoded.startsWith('Basic ') ? Buffer.from(encoded.slice(6), 'base64').toString() : '';
    if (pair.indexOf(':') < 1 || !equal(pair.slice(pair.indexOf(':') + 1), env.ATLANTIS_PRIVATE_PASSWORD)) return res.set('WWW-Authenticate', 'Basic realm="Atlantis"').status(401).send('Private deployment');
    next();
  });
  // Cookie-free configuration for the guest embed. Never exposes account data.
  app.get('/api/config', (_req,res) => res.json({ product:'atlantis', origin, embedOrigins:parents }));
  app.use(express.json({ limit: '8kb' }));
  app.use(session({ name: 'atlantis.sid', secret: env.ATLANTIS_SESSION_SECRET, store: sessionStore, resave: false, saveUninitialized: false, cookie: { httpOnly: true, sameSite: 'lax', secure, maxAge: 7 * 86400000 } }));
  passport.serializeUser((id, done) => done(null, id));
  passport.deserializeUser((id, done) => done(null, id));
  app.use(passport.initialize()); app.use(passport.session());
  const configured = [];
  app.use('/auth', (req,res,next) => req.get('sec-fetch-dest') === 'iframe' ? res.status(409).send('Open Atlantis in its own tab to sign in.') : next());
  app.use('/auth', rateLimit({ windowMs: 600000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }));
  const doneProfile = provider => async (_access, _refresh, profile, done) => {
    try { done(null, await store.signIn(provider, profile.id, profile.displayName || profile.username)); } catch (error) { done(error); }
  };
  for (const provider of ['google', 'discord']) {
    const key = provider.toUpperCase();
    if (!env[`ATLANTIS_${key}_CLIENT_ID`] || !env[`ATLANTIS_${key}_CLIENT_SECRET`]) continue;
    const Strategy = require(provider === 'google' ? 'passport-google-oauth20' : 'passport-discord').Strategy;
    passport.use(provider, new Strategy({ clientID: env[`ATLANTIS_${key}_CLIENT_ID`], clientSecret: env[`ATLANTIS_${key}_CLIENT_SECRET`], callbackURL: `${origin}/auth/${provider}/callback`, state: true }, doneProfile(provider)));
    configured.push(provider);
    app.get(`/auth/${provider}`, passport.authenticate(provider, { scope: provider === 'google' ? ['profile'] : ['identify'] }));
    app.get(`/auth/${provider}/callback`, passport.authenticate(provider, { failureRedirect: '/?signIn=failed' }), (_req, res) => res.redirect('/'));
  }
  if (env.ATLANTIS_STEAM_API_KEY) {
    const Strategy = require('passport-steam').Strategy;
    // A per-attempt return URL binds the signed OpenID assertion to this browser.
    const steamStrategy = value => new Strategy({ returnURL: `${origin}/auth/steam/callback?state=${encodeURIComponent(value)}`, realm: origin, apiKey: env.ATLANTIS_STEAM_API_KEY }, async (identifier, profile, done) => {
      try {
        if (!/^https:\/\/steamcommunity\.com\/openid\/id\/\d{17}$/.test(identifier)) throw new Error('Invalid Steam identity');
        done(null, await store.signIn('steam', identifier.split('/').pop(), profile.displayName));
      } catch (error) { done(error); }
    });
    configured.push('steam');
    app.get('/auth/steam', (req, res, next) => {
      const state = { value: randomBytes(32).toString('hex'), created: Date.now() };
      req.session.steamState = state;
      req.session.save(error => error ? next(error) : passport.authenticate(steamStrategy(state.value))(req,res,next));
    });
    app.get('/auth/steam/callback', (req, res, next) => {
      const state = req.session.steamState; delete req.session.steamState;
      req.session.save(error => {
        if (error) return next(error);
        if (!state || Date.now()-state.created>600000 || typeof req.query.state !== 'string' || !equal(req.query.state,state.value)) return res.redirect('/?signIn=failed');
        passport.authenticate(steamStrategy(state.value), { failureRedirect:'/?signIn=failed', successRedirect:'/' })(req,res,next);
      });
    });
  }
  if (env.ATLANTIS_TWITCH_CLIENT_ID && env.ATLANTIS_TWITCH_CLIENT_SECRET) {
    configured.push('twitch');
    app.get('/auth/twitch', (req, res, next) => {
      req.session.twitchState = { value: randomBytes(32).toString('hex'), created: Date.now() };
      const url = new URL('https://id.twitch.tv/oauth2/authorize');
      url.search = new URLSearchParams({ client_id: env.ATLANTIS_TWITCH_CLIENT_ID, redirect_uri: `${origin}/auth/twitch/callback`, response_type: 'code', scope: '', state: req.session.twitchState.value }).toString();
      req.session.save(error => error ? next(error) : res.redirect(url.href));
    });
    app.get('/auth/twitch/callback', route(async (req, res) => {
      const state = req.session.twitchState; delete req.session.twitchState;
      await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
      if (!state || Date.now() - state.created > 600000 || !equal(req.query.state, state.value) || typeof req.query.code !== 'string') return res.redirect('/?signIn=failed');
      const response = await fetch('https://id.twitch.tv/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.ATLANTIS_TWITCH_CLIENT_ID, client_secret: env.ATLANTIS_TWITCH_CLIENT_SECRET, code: req.query.code, grant_type: 'authorization_code', redirect_uri: `${origin}/auth/twitch/callback` }), signal: AbortSignal.timeout(10000) });
      const tokens = await response.json();
      if (!response.ok || !tokens.access_token) return res.redirect('/?signIn=failed');
      const profileResponse = await fetch('https://api.twitch.tv/helix/users', { headers: { Authorization: `Bearer ${tokens.access_token}`, 'Client-Id': env.ATLANTIS_TWITCH_CLIENT_ID }, signal: AbortSignal.timeout(10000) });
      const profile = (await profileResponse.json()).data?.[0];
      if (!profileResponse.ok || !profile?.id) return res.redirect('/?signIn=failed');
      const id = await store.signIn('twitch', profile.id, profile.display_name);
      await new Promise((resolve, reject) => req.logIn(id, error => error ? reject(error) : resolve()));
      res.redirect('/');
    }));
  }
  const requireUser = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'Sign in first.' });
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && (req.get('origin') !== origin || !equal(req.get('x-atlantis-csrf'), req.session.csrf))) return res.status(403).json({ error: 'Refresh the page and try again.' });
    next();
  });
  app.get('/api/session', route(async (req, res) => {
    req.session.csrf ||= randomBytes(32).toString('hex');
    res.json({ csrf: req.session.csrf, providers: configured, account: req.user ? await store.snapshot(req.user) : null, catalog: CATALOG });
  }));
  app.post('/api/daily', requireUser, route(async (req, res) => res.json(await store.claim(req.user))));
  app.post('/api/shop', requireUser, route(async (req, res) => res.json(await store.purchase(req.user, req.body.itemId))));
  app.post('/api/equip', requireUser, route(async (req, res) => res.json(await store.equip(req.user, req.body.itemId, req.body.enabled))));
  app.post('/api/logout', (req, res, next) => req.session.destroy(error => { if (error) return next(error); res.clearCookie('atlantis.sid', { httpOnly: true, sameSite: 'lax', secure }); res.json({ ok: true }); }));
  for (const file of ['index.html', 'app.js', 'catalog.js', 'item-art.js', 'style.css']) app.get(file === 'index.html' ? ['/', '/index.html'] : `/${file}`, (_req, res) => res.sendFile(path.join(__dirname, 'public', file)));
  app.use((_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((error, _req, res, _next) => { const status = [400,401,403,404,409,429].includes(error.status) ? error.status : 503; res.status(status).json({ error: status === 503 ? 'Service unavailable. Please try again later.' : error.message }); });
  return app;
}
async function start(env = process.env) {
  for (const name of ['ATLANTIS_DATABASE_URL','ATLANTIS_ORIGIN','ATLANTIS_SESSION_SECRET']) if (!env[name]) throw new Error(`${name} is required`);
  releaseMode(env);
  if (env.ATLANTIS_SESSION_SECRET.length < 32) throw new Error('Use a separate random session secret of at least 32 characters');
  const origin = new URL(env.ATLANTIS_ORIGIN);
  if (env.NODE_ENV === 'production' && origin.protocol !== 'https:') throw new Error('Production requires HTTPS');
  exactOrigin(env.ATLANTIS_ORIGIN, env.NODE_ENV !== 'production');
  embedOrigins(env.ATLANTIS_EMBED_ALLOWED_ORIGINS);
  const { Pool } = require('pg');
  const databaseUrl = new URL(env.ATLANTIS_DATABASE_URL);
  if (env.ATLANTIS_DATABASE_CA_FILE) {
    databaseUrl.searchParams.set('sslmode', 'verify-full');
    databaseUrl.searchParams.set('sslrootcert', env.ATLANTIS_DATABASE_CA_FILE);
  }
  const pool = new Pool({ connectionString: databaseUrl.href, max: 5, connectionTimeoutMillis: 10000, statement_timeout: 15000 });
  const { Store } = require('./store'); const store = new Store(pool);
  pool.on('error', () => console.error('Atlantis database connection interrupted.'));
  try { await store.ready(); } catch (error) { await pool.end(); throw error; }
  const SessionStore = require('connect-pg-simple')(session);
  const app = createApp({ store, sessionStore: new SessionStore({ pool, tableName: 'atlantis_sessions', createTableIfMissing: false }), env });
  const server = app.listen(Number(env.PORT || 3000), '0.0.0.0');
  const shutdown = () => server.close(() => pool.end().finally(() => process.exit(0)));
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
  return server;
}
if (require.main === module) start().catch(error => {
  // Report machine-readable failure codes without logging URLs or credentials.
  const code = String(error.code || error.name || 'STARTUP_ERROR').replace(/[^A-Za-z0-9_]/g, '').slice(0,64);
  const missing = String(error.message || '').match(/^(ATLANTIS_[A-Z_]+) is required$/);
  console.error(`Atlantis startup failed (${code}${missing ? ': ' + missing[1] : ''}). Check its dedicated environment and database installation.`);
  process.exitCode = 1;
});
module.exports = { createApp, start };
