'use strict';
const crypto = require('node:crypto');
const { snowflake } = require('./discord-client');
const { participants } = require('./workspace');

const STEAM_ID = /^7656119\d{10}$/;
const CODE = /^[A-Za-z0-9._-]{8,2048}$/;
const TICKET = /^[a-f0-9]{64}$/;
const STATE = /^[a-f0-9]{64}$/;
const TOKEN_URL = 'https://discord.com/api/oauth2/token';
const USER_URL = 'https://discord.com/api/users/@me';
const AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';

function fail(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}
function cleanName(value) {
  const name = String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32);
  return name || null;
}

function createDiscordLink(options = {}) {
  const pool = options.pool;
  const fetchImpl = options.fetch || fetch;
  const tickets = new Map();
  const clientId = () => snowflake(options.clientId);
  const clientSecret = () => {
    const value = String(options.clientSecret ?? '').trim();
    return value.length >= 8 && value.length <= 200 && !/\s/.test(value) ? value : '';
  };
  function redirectUri() {
    let parsed;
    try { parsed = new URL(String(options.redirectUri || '').trim()); } catch { return ''; }
    const host = parsed.hostname.toLowerCase();
    const local = host === 'localhost' || host === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) return '';
    if (host === 'omerta.chat' || host === 'www.omerta.chat') return '';
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return '';
    if (parsed.pathname !== '/auth/chasterstrike/discord/callback') return '';
    return parsed.toString();
  }
  function configured() {
    return Boolean(clientId() && clientSecret() && redirectUri());
  }
  function prune(now = Date.now()) {
    for (const [key, value] of tickets) if (value.expires < now) tickets.delete(key);
  }
  async function exchange(code) {
    const body = new URLSearchParams({
      client_id: clientId(),
      client_secret: clientSecret(),
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri()
    });
    const tokenResponse = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body
    });
    const token = await tokenResponse.json().catch(() => ({}));
    const access = typeof token.access_token === 'string' ? token.access_token : '';
    if (!tokenResponse.ok || !access || access.length > 4000 || /\s/.test(access)) {
      throw fail(502, 'Discord did not confirm this account. Return to Chaster-Strike and try again.');
    }
    const userResponse = await fetchImpl(USER_URL, { headers: { Authorization: `Bearer ${access}`, Accept: 'application/json' } });
    const profile = await userResponse.json().catch(() => ({}));
    const id = snowflake(profile.id);
    if (!userResponse.ok || !id) throw fail(502, 'Discord did not confirm this account. Return to Chaster-Strike and try again.');
    return { id, username: cleanName(profile.global_name || profile.username) };
  }
  async function saveLink({ discordUserId, steamId, chasterUserId, username }) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const taken = await client.query('SELECT steam_id FROM chasterstrike_discord_links WHERE discord_user_id=$1 FOR UPDATE', [discordUserId]);
      if (taken.rows[0] && taken.rows[0].steam_id !== steamId) throw fail(409, 'This Discord account is already linked to another Steam account.');
      await client.query('DELETE FROM chasterstrike_discord_links WHERE steam_id=$1 AND discord_user_id<>$2', [steamId, discordUserId]);
      await client.query(`INSERT INTO chasterstrike_discord_links(discord_user_id,steam_id,chaster_user_id,username)
        VALUES($1,$2,$3,$4)
        ON CONFLICT(discord_user_id) DO UPDATE SET steam_id=EXCLUDED.steam_id,chaster_user_id=EXCLUDED.chaster_user_id,username=EXCLUDED.username,linked_at=NOW()`,
      [discordUserId, steamId, chasterUserId, username]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error.statusCode) throw error;
      if (error.code === '23505') throw fail(409, 'This Discord account is already linked to another Steam account.');
      throw fail(502, 'Discord did not confirm this account. Return to Chaster-Strike and try again.');
    } finally {
      client.release();
    }
  }
  async function isLinked(steamId) {
    if (!STEAM_ID.test(String(steamId || ''))) return false;
    const rows = (await pool.query('SELECT discord_user_id FROM chasterstrike_discord_links WHERE steam_id=$1 LIMIT 1', [steamId])).rows;
    return snowflake(rows[0]?.discord_user_id) !== '';
  }
  function begin(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const ticket = String(req.query.ticket || '');
    const entry = TICKET.test(ticket) ? tickets.get(ticket) : null;
    if (TICKET.test(ticket)) tickets.delete(ticket);
    if (!configured() || !entry || entry.expires < Date.now() || !STEAM_ID.test(entry.steamId)) {
      return res.status(401).type('text').send('Sign-in expired. Return to Chaster-Strike and try again.');
    }
    const state = crypto.randomBytes(32).toString('hex');
    req.session.strikeDiscord = { state, steamId: entry.steamId, chasterUserId: entry.chasterUserId, expires: entry.expires };
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', clientId());
    url.searchParams.set('redirect_uri', redirectUri());
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'identify');
    url.searchParams.set('state', state);
    url.searchParams.set('prompt', 'consent');
    const send = () => res.redirect(url.toString());
    if (typeof req.session.save === 'function') req.session.save(error => (error ? res.status(503).type('text').send('Discord linking is unavailable.') : send()));
    else send();
  }
  async function finish(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const entry = req.session?.strikeDiscord;
    if (req.session) delete req.session.strikeDiscord;
    try {
      if (!configured()) throw fail(503, 'Discord linking is not configured.');
      const state = String(req.query.state || '');
      if (!entry || entry.expires < Date.now() || !STATE.test(state) || entry.state !== state || !STEAM_ID.test(entry.steamId)) {
        throw fail(401, 'Sign-in expired. Return to Chaster-Strike and try again.');
      }
      const code = String(req.query.code || '');
      if (!CODE.test(code)) throw fail(401, 'Discord did not confirm this account. Return to Chaster-Strike and try again.');
      const user = await exchange(code);
      await saveLink({ discordUserId: user.id, steamId: entry.steamId, chasterUserId: String(entry.chasterUserId || '').slice(0, 80), username: user.username });
      return res.status(200).type('html').send('<!doctype html><meta name="viewport" content="width=device-width"><title>Discord linked</title><body style="background:#2e2c3b;color:white;font:18px system-ui;padding:40px"><h1>Discord linked</h1><p>Return to Chaster-Strike. This Discord account is connected to your Steam account.</p></body>');
    } catch (error) {
      const status = error.statusCode || 502;
      return res.status(status).type('text').send(error.statusCode ? error.message : 'Discord did not confirm this account. Return to Chaster-Strike and try again.');
    }
  }
  function register(app, authenticate) {
    const endpoint = fn => async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      try {
        await options.ensureSchema?.();
        await fn(req, res);
      } catch (error) {
        res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Could not link Discord. Please retry.' });
      }
    };
    app.post('/api/chasterstrike/extension/discord-link', authenticate, endpoint(async (req, res) => {
      if (!configured()) throw fail(503, 'Discord linking is not configured.');
      const who = participants(req.chasterExtensionSession);
      if (!options.rateLimit(`strike-discord:${who.actor}`, 60000, 5)) throw fail(429, 'Please wait before linking Discord again.');
      const steamId = await options.steamIdentity(who.actor, who.lockId);
      if (!STEAM_ID.test(String(steamId || ''))) throw fail(401, 'Connect Steam before linking Discord.');
      prune();
      const ticket = crypto.randomBytes(32).toString('hex');
      tickets.set(ticket, { chasterUserId: who.actor, steamId, expires: Date.now() + 600000 });
      res.json({ url: `/auth/chasterstrike/discord?ticket=${ticket}` });
    }));
    app.get('/auth/chasterstrike/discord', begin);
    app.get('/auth/chasterstrike/discord/callback', (req, res) => finish(req, res).catch(() => res.status(502).type('text').send('Discord did not confirm this account. Return to Chaster-Strike and try again.')));
  }
  return { register, isLinked, configured, redirectUri };
}

module.exports = { createDiscordLink };
