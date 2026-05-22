const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const DiscordStrategy = require('passport-discord').Strategy;
const crypto = require('crypto');
const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const startedAt = Date.now();
const mainHtmlPath = path.join(__dirname, 'index.html');

function sendFrontendMissingPage(res) {
  res.status(503).type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>OMERTA frontend missing</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #050505;
      color: #FFCCCC;
      font-family: "Segoe UI", Tahoma, Verdana, Arial, sans-serif;
    }
    .panel {
      width: min(560px, calc(100vw - 32px));
      background: #1A1A1A;
      border: 1px solid #8B0000;
      border-radius: 20px;
      box-shadow: 0 10px 30px rgba(255, 0, 0, 0.2);
      overflow: hidden;
    }
    .header {
      background: linear-gradient(145deg, #8B0000, #330000);
      color: #FFF;
      padding: 12px 16px;
      font-weight: 700;
    }
    .body {
      padding: 18px;
      line-height: 1.5;
    }
    code {
      color: #FF8888;
    }
    a {
      color: #FF8888;
    }
  </style>
</head>
<body>
  <div class="panel">
    <div class="header">⚡ OMERTA</div>
    <div class="body">
      <strong>The API is online, but <code>index.html</code> is missing from this deployment.</strong><br>
      Add <code>index.html</code> beside <code>server.js</code> and redeploy so mmm.page can load the widget instead of a blank embed.
    </div>
  </div>
</body>
</html>`);
}

app.set('trust proxy', 1);

const {
  DATABASE_URL,
  SUPABASE_DB_URL,
  POSTGRES_URL,
  DATABASE_SSL = 'true',
  STEAM_API_KEY,
  STEAM_CALLBACK_URL: STEAM_CALLBACK_URL_ENV,
  STEAM_REALM: STEAM_REALM_ENV,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_CALLBACK_URL: GOOGLE_CALLBACK_URL_ENV,
  DISCORD_CLIENT_ID,
  DISCORD_CLIENT_SECRET,
  DISCORD_CALLBACK_URL: DISCORD_CALLBACK_URL_ENV,
  API_BASE_URL,
  PUBLIC_API_URL,
  RAILWAY_PUBLIC_DOMAIN,
  ALLOWED_ORIGINS = '',
  FRONTEND_URL = 'https://illicit.page',
  API_SECRET,
  SESSION_SECRET,
  PORT = 3000
} = process.env;

const DATABASE_CONNECTION_URL = DATABASE_URL || SUPABASE_DB_URL || POSTGRES_URL;
const API_ORIGIN = (API_BASE_URL || PUBLIC_API_URL || (RAILWAY_PUBLIC_DOMAIN ? `https://${RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${PORT}`)).replace(/\/+$/, '');
const STEAM_CALLBACK_URL = STEAM_CALLBACK_URL_ENV || `${API_ORIGIN}/auth/steam/callback`;
const STEAM_REALM = (STEAM_REALM_ENV || API_ORIGIN).replace(/\/?$/, '/');
const GOOGLE_CALLBACK_URL = GOOGLE_CALLBACK_URL_ENV || `${API_ORIGIN}/auth/google/callback`;
const DISCORD_CALLBACK_URL = DISCORD_CALLBACK_URL_ENV || `${API_ORIGIN}/auth/discord/callback`;
const allowedOrigins = new Set([
  'https://illicit.page',
  'https://www.illicit.page',
  'https://crab.quest',
  'https://mmm.page',
  'http://localhost:3000',
  'http://localhost:5500',
  FRONTEND_URL.replace(/\/+$/, ''),
  ...ALLOWED_ORIGINS.split(',').map(origin => origin.trim().replace(/\/+$/, '')).filter(Boolean)
]);

function isAllowedOrigin(origin) {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    return allowedOrigins.has(parsed.origin) || host === 'mmm.page' || host.endsWith('.mmm.page');
  } catch (err) {
    return false;
  }
}

if (!STEAM_API_KEY) {
  console.warn('STEAM_API_KEY is not set; Steam sign-in will fail until it is configured.');
}
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
  console.warn('Google OAuth is not configured; set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable it.');
}
if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
  console.warn('Discord OAuth is not configured; set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET to enable it.');
}
if (!SESSION_SECRET) {
  console.warn('SESSION_SECRET is not set; users may be signed out when the server restarts.');
}
console.log(`Auth origin ${API_ORIGIN}`);

app.use(cors({
  origin(origin, callback) {
    if (isAllowedOrigin(origin)) return callback(null, true);
    return callback(new Error(`CORS blocked for origin ${origin}`));
  },
  credentials: true
}));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Request-Id', crypto.randomUUID());
  next();
});

app.use(express.json({ limit: '64kb' }));

let dbConnected = false;
const pool = new Pool({
  connectionString: DATABASE_CONNECTION_URL,
  ssl: DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000,
  max: 10
});

pool.on('error', (err) => console.error('Database error:', err.message));

pool.connect((err, client, release) => {
  if (err) {
    console.error('Database connection failed:', err.message);
  } else {
    dbConnected = true;
    console.log('Database connected successfully');
    release();
  }
});

async function ensureSessionTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS "session" (
        "sid"    varchar      NOT NULL COLLATE "default",
        "sess"   json         NOT NULL,
        "expire" timestamp(6) NOT NULL,
        CONSTRAINT "session_pkey" PRIMARY KEY ("sid")
      );
      CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");
    `);
    console.log('Session table ready');
  } catch (err) {
    console.error('Failed to create session table:', err.message);
  }
}

ensureSessionTable();

app.use(session({
  store: new pgSession({
    pool,
    tableName: 'session',
    createTableIfMissing: false
  }),
  secret: SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { 
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    sameSite: 'lax'
  }
}));

app.use(passport.initialize());
app.use(passport.session());

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

const authProviders = new Set();

function cleanAccountId(provider, providerUserId) {
  const safeProvider = String(provider || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const safeId = String(providerUserId || '').replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 160);
  if (safeProvider === 'steam') return safeId;
  return `${safeProvider}:${safeId}`;
}

function providerFromAccountId(accountId) {
  if (isValidSteamId(accountId)) return 'steam';
  const provider = String(accountId || '').split(':')[0];
  return ['google', 'discord'].includes(provider) ? provider : 'steam';
}

function getDiscordAvatar(profile) {
  if (!profile?.avatar) return null;
  if (String(profile.avatar).startsWith('http')) return profile.avatar;
  const ext = String(profile.avatar).startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.${ext}?size=128`;
}

if (STEAM_API_KEY) {
  passport.use(new SteamStrategy({
    returnURL: STEAM_CALLBACK_URL,
    realm: STEAM_REALM,
    apiKey: STEAM_API_KEY
  }, (identifier, profile, done) => {
    const steamId = identifier.split('/').pop();
    const avatar = profile.photos?.[0]?.value || null;
    return done(null, {
      provider: 'steam',
      providerUserId: steamId,
      accountId: steamId,
      username: profile.displayName || 'Steam User',
      avatar,
      email: null
    });
  }));
  authProviders.add('steam');
}

if (GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET) {
  passport.use(new GoogleStrategy({
    clientID: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    callbackURL: GOOGLE_CALLBACK_URL
  }, (accessToken, refreshToken, profile, done) => {
    const email = profile.emails?.[0]?.value || null;
    return done(null, {
      provider: 'google',
      providerUserId: profile.id,
      accountId: cleanAccountId('google', profile.id),
      username: profile.displayName || email?.split('@')[0] || 'Google User',
      avatar: profile.photos?.[0]?.value || null,
      email
    });
  }));
  authProviders.add('google');
}

if (DISCORD_CLIENT_ID && DISCORD_CLIENT_SECRET) {
  passport.use(new DiscordStrategy({
    clientID: DISCORD_CLIENT_ID,
    clientSecret: DISCORD_CLIENT_SECRET,
    callbackURL: DISCORD_CALLBACK_URL,
    scope: ['identify', 'email']
  }, (accessToken, refreshToken, profile, done) => {
    return done(null, {
      provider: 'discord',
      providerUserId: profile.id,
      accountId: cleanAccountId('discord', profile.id),
      username: profile.global_name || profile.username || 'Discord User',
      avatar: getDiscordAvatar(profile),
      email: profile.email || null
    });
  }));
  authProviders.add('discord');
}

const rateLimits = new Map();
const B1_CLASSID_FALLBACK = '515054177';
const STEAM_ID_RE = /^\d{17}$/;
const PLAYER_ID_RE = /^(?:\d{17}|google:[a-zA-Z0-9_.:-]{3,160}|discord:\d{5,32})$/;
const publicCache = new Map();
let b1ClassIdCache = { value: B1_CLASSID_FALLBACK, expiresAt: 0 };

function isValidSteamId(steamId) {
  return STEAM_ID_RE.test(String(steamId || ''));
}

function isValidPlayerId(playerId) {
  return PLAYER_ID_RE.test(String(playerId || ''));
}

function parseLimit(value, fallback = 100, max = 100) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

function setPublicCache(res, seconds = 60) {
  res.setHeader('Cache-Control', `public, max-age=${seconds}, stale-while-revalidate=${seconds * 4}`);
}

function setNoStore(res) {
  res.setHeader('Cache-Control', 'no-store');
}

function getCachedValue(key) {
  const cached = publicCache.get(key);
  if (!cached || Date.now() > cached.expiresAt) {
    publicCache.delete(key);
    return null;
  }
  return cached.value;
}

function setCachedValue(key, value, ttlMs) {
  publicCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

function invalidatePublicEconomyCache() {
  for (const key of publicCache.keys()) {
    if (key.startsWith('leaderboard:') || key === 'global-stats') publicCache.delete(key);
  }
}

function normalizeEmoteName(name) {
  return String(name || '')
    .trim()
    .replace(/^:+|:+$/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function isB1InventoryItem(asset, desc, classId) {
  if (String(asset?.classid || '') === String(classId || '')) return true;
  const text = `${desc?.name || ''} ${desc?.market_name || ''} ${desc?.market_hash_name || ''}`.toLowerCase();
  return text.includes(':b1:') || normalizeEmoteName(text).split('_').includes('b1');
}

function b1MultiplierFromCount(count) {
  return 1 + Math.min(Math.max(parseInt(count, 10) || 0, 0), 10000) * 0.001;
}

function getBearerToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7);
  return req.query.token;
}

async function requireUser(req, res, next) {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const token = getBearerToken(req);
  if (!token) return res.status(401).json({ error: 'No token' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  req.token = token;
  req.steamId = steamId;
  next();
}

async function fetchJsonWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'OmertaWidget/1.0 (+https://illicit.page)' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

function rateLimit(key, windowMs = 1000, maxRequests = 5) {
  const now = Date.now();
  const record = rateLimits.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > record.resetAt) {
    record.count = 1;
    record.resetAt = now + windowMs;
  } else {
    record.count++;
  }
  rateLimits.set(key, record);
  return record.count <= maxRequests;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, record] of rateLimits) {
    if (now > record.resetAt) {
      rateLimits.delete(key);
    }
  }
}, 60000);

async function getUserFromToken(token) {
  if (!dbConnected) return null;
  try {
    const result = await pool.query(
      'SELECT steam_id FROM web_sessions WHERE token = $1 AND created_at > NOW() - INTERVAL \'7 days\'',
      [token]
    );
    return result.rows[0]?.steam_id;
  } catch (err) {
    return null;
  }
}

async function getB1ClassId() {
  if (Date.now() < b1ClassIdCache.expiresAt) return b1ClassIdCache.value;
  try {
    const result = await pool.query('SELECT value FROM app_config WHERE key = $1', ['b1_classid']);
    if (result.rows.length > 0) {
      b1ClassIdCache = { value: result.rows[0].value, expiresAt: Date.now() + 5 * 60 * 1000 };
      return b1ClassIdCache.value;
    }
    b1ClassIdCache = { value: B1_CLASSID_FALLBACK, expiresAt: Date.now() + 5 * 60 * 1000 };
    return b1ClassIdCache.value;
  } catch (err) {
    return b1ClassIdCache.value || B1_CLASSID_FALLBACK;
  }
}

async function fetchUserInventory(steamId, startAssetId = null) {
  const appId = '245070';
  const contextId = '1';
  const url = `https://steamcommunity.com/inventory/${steamId}/${appId}/${contextId}/` + (startAssetId ? `?start_assetid=${startAssetId}` : '');
  
  return await fetchJsonWithTimeout(url);
}

async function getAllEmotesFromInventory(steamId, retryCount = 0) {
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 1000;
  
  const B1_CLASSID = await getB1ClassId();
  const emotesMap = new Map();
  let startAssetId = null;
  let more = true;
  let pages = 0;
  
  while (more && pages < 25) {
    try {
      pages++;
      const data = await fetchUserInventory(steamId, startAssetId);
      
      if (!data.assets || !data.assets.length) {
        break;
      }
      
      const descriptionsMap = new Map();
      if (data.descriptions) {
        for (const desc of data.descriptions) {
          descriptionsMap.set(desc.classid, desc);
        }
      }
      
      for (const asset of data.assets) {
        const classId = asset.classid;
        const desc = descriptionsMap.get(classId);
        
        if (desc && String(desc.type || '').toLowerCase().includes('emoticon')) {
          const emoteName = desc.name || desc.market_hash_name || `emote_${classId}`;
          const cleanName = normalizeEmoteName(emoteName);
          const amount = parseInt(asset.amount) || 1;
          
          if (emotesMap.has(cleanName)) {
            emotesMap.set(cleanName, emotesMap.get(cleanName) + amount);
          } else {
            emotesMap.set(cleanName, amount);
          }
        }
      }
      
      more = data.more === 1;
      if (more) startAssetId = data.last_assetid;
      else startAssetId = null;
      
    } catch (err) {
      if (retryCount < MAX_RETRIES) {
        await new Promise(r => setTimeout(r, RETRY_DELAY));
        return getAllEmotesFromInventory(steamId, retryCount + 1);
      }
      break;
    }
  }
  
  return emotesMap;
}

async function countB1Emote(steamId, retryCount = 0) {
  const B1_CLASSID = await getB1ClassId();
  const appId = '245070';
  const contextId = '1';
  
  let totalCount = 0;
  let startAssetId = null;
  let more = true;
  const seenAssets = new Set();
  let pages = 0;
  
  while (more && pages < 25) {
    const url = `https://steamcommunity.com/inventory/${steamId}/${appId}/${contextId}/` + (startAssetId ? `?start_assetid=${startAssetId}` : '');
    
    try {
      pages++;
      const data = await fetchJsonWithTimeout(url);
      if (!data.assets || !data.assets.length) {
        break;
      }

      const descriptionsMap = new Map();
      if (Array.isArray(data.descriptions)) {
        for (const desc of data.descriptions) descriptionsMap.set(desc.classid, desc);
      }
      
      let pageCount = 0;
      for (const asset of data.assets) {
        const assetKey = `${asset.classid}_${asset.instanceid || asset.assetid}`;
        const desc = descriptionsMap.get(asset.classid);
        if (isB1InventoryItem(asset, desc, B1_CLASSID) && !seenAssets.has(assetKey)) {
          seenAssets.add(assetKey);
          const amount = parseInt(asset.amount) || 1;
          pageCount += amount;
        }
      }
      
      totalCount += pageCount;
      
      more = data.more === 1;
      if (more) startAssetId = data.last_assetid;
      else startAssetId = null;
    } catch (err) {
      if (retryCount < 3) {
        await new Promise(r => setTimeout(r, 1000));
        return countB1Emote(steamId, retryCount + 1);
      }
      break;
    }
  }
  
  return totalCount;
}

async function refreshAllEmotes(steamId) {
  if (!dbConnected) return null;
  try {
    const emotesMap = await getAllEmotesFromInventory(steamId);
    const b1Count = emotesMap.get('B1') || await countB1Emote(steamId);
    
    await pool.query(
      'UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2',
      [b1Count, steamId]
    );
    publicCache.delete(`b1count:${steamId}`);
    invalidatePublicEconomyCache();
    
    const existingEmotes = await pool.query(
      'SELECT emote_name FROM player_emotes WHERE steam_id = $1',
      [steamId]
    );
    
    const existingEmoteNames = new Set(existingEmotes.rows.map(r => r.emote_name));
    
    for (const [emoteName, count] of emotesMap.entries()) {
      if (existingEmoteNames.has(emoteName)) {
        await pool.query(
          'UPDATE player_emotes SET count = $1, updated_at = NOW() WHERE steam_id = $2 AND emote_name = $3',
          [count, steamId, emoteName]
        );
      } else {
        await pool.query(
          'INSERT INTO player_emotes (steam_id, emote_name, count) VALUES ($1, $2, $3)',
          [steamId, emoteName, count]
        );
      }
    }
    
    return { emotesMap, b1Count };
  } catch (err) {
    return null;
  }
}

async function refreshB1Count(steamId) {
  if (!dbConnected) return;
  try {
    const count = await countB1Emote(steamId);
    await pool.query(
      'UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2',
      [count, steamId]
    );
    publicCache.delete(`b1count:${steamId}`);
    invalidatePublicEconomyCache();
    return count;
  } catch (err) {
    return 0;
  }
}

async function refreshStaleLeaderboardB1Batch(limit = 12) {
  if (!dbConnected) return;
  try {
    const stale = await pool.query(`
      SELECT steam_id
      FROM players
      WHERE steam_id ~ '^[0-9]{17}$'
        AND hide_from_leaderboard = false
        AND (b1_last_synced IS NULL OR b1_last_synced < NOW() - INTERVAL '4 hours')
      ORDER BY b1_last_synced NULLS FIRST
      LIMIT $1
    `, [limit]);

    for (const row of stale.rows) {
      if (!rateLimit('steam-inventory-background', 60 * 1000, 18)) break;
      await refreshB1Count(row.steam_id);
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  } catch (err) {
    console.warn('Background B1 refresh failed:', err.message);
  }
}

async function getB1BonusForSteamId(steamId, client = pool) {
  if (!dbConnected || !isValidSteamId(steamId)) return { count: 0, multiplier: 1, bonusPercent: 0 };
  const result = await client.query('SELECT COALESCE(b1_count, 0) AS b1_count FROM players WHERE steam_id = $1', [steamId]);
  const count = parseInt(result.rows[0]?.b1_count, 10) || 0;
  const multiplier = b1MultiplierFromCount(count);
  return { count, multiplier, bonusPercent: Math.round((multiplier - 1) * 1000) / 10 };
}

function getSafeReturnTo(value) {
  const fallback = FRONTEND_URL.replace(/\/+$/, '');
  if (!value) return fallback;
  try {
    const parsed = new URL(value);
    if (!isAllowedOrigin(parsed.origin)) return fallback;
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch (err) {
    return fallback;
  }
}

function redirectWithParams(base, params) {
  const url = new URL(getSafeReturnTo(base));
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, value);
  }
  return url.toString();
}

function beginAuth(provider, options = {}) {
  return (req, res, next) => {
    if (!authProviders.has(provider)) {
      return res.redirect(redirectWithParams(req.query.returnTo || FRONTEND_URL, { error: `${provider}_not_configured` }));
    }
    req.session.authReturnTo = getSafeReturnTo(req.query.returnTo || req.headers.referer || FRONTEND_URL);
    passport.authenticate(provider, options)(req, res, next);
  };
}

async function saveAuthenticatedUser(user) {
  const accountId = user.accountId || cleanAccountId(user.provider, user.providerUserId);
  const token = crypto.randomBytes(48).toString('hex');
  await pool.query(
    `INSERT INTO players (steam_id, username, avatar)
     VALUES ($1, $2, $3)
     ON CONFLICT (steam_id) DO UPDATE
     SET username = EXCLUDED.username, avatar = EXCLUDED.avatar`,
    [accountId, user.username, user.avatar]
  );
  try {
    await pool.query(
      `INSERT INTO auth_identities (provider, provider_user_id, account_id, username, avatar, email, last_login_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (provider, provider_user_id) DO UPDATE
       SET account_id = EXCLUDED.account_id,
           username = EXCLUDED.username,
           avatar = EXCLUDED.avatar,
           email = EXCLUDED.email,
           last_login_at = NOW()`,
      [user.provider, user.providerUserId, accountId, user.username, user.avatar, user.email]
    );
  } catch (err) {
    console.warn(`auth identity save skipped: ${err.message}`);
  }
  await pool.query(
    `INSERT INTO web_sessions (token, steam_id, created_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (steam_id) DO UPDATE
     SET token = $1, created_at = NOW()`,
    [token, accountId]
  );
  if (user.provider === 'steam') refreshAllEmotes(accountId);
  return token;
}

function completeAuth(provider) {
  return (req, res, next) => {
    const returnTo = getSafeReturnTo(req.session.authReturnTo || FRONTEND_URL);
    passport.authenticate(provider, { session: false }, async (err, user) => {
      if (err || !user) {
        return res.redirect(redirectWithParams(returnTo, { error: 'auth_failed' }));
      }
      if (!dbConnected) {
        return res.redirect(redirectWithParams(returnTo, { error: 'database_not_connected' }));
      }
      try {
        const token = await saveAuthenticatedUser(user);
        req.session.authReturnTo = null;
        return res.redirect(redirectWithParams(returnTo, { token }));
      } catch (error) {
        return res.redirect(redirectWithParams(returnTo, { error: 'login_failed' }));
      }
    })(req, res, next);
  };
}

app.get('/auth/steam', beginAuth('steam'));
app.get('/auth/steam/callback', completeAuth('steam'));
app.get('/auth/google', beginAuth('google', { scope: ['profile', 'email'] }));
app.get('/auth/google/callback', completeAuth('google'));
app.get('/auth/discord', beginAuth('discord'));
app.get('/auth/discord/callback', completeAuth('discord'));

app.get('/api/me', async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });

  const token = getBearerToken(req);
  if (!token) return res.status(401).json({ error: 'No token' });

  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });

  try {
    const player = await pool.query('SELECT username, balance, avatar, is_admin FROM players WHERE steam_id = $1', [steamId]);
    const provider = providerFromAccountId(steamId);
    res.json({
      steamId: steamId,
      username: player.rows[0]?.username || 'User',
      balance: parseFloat(player.rows[0]?.balance) || 0,
      avatar: player.rows[0]?.avatar || null,
      isAdmin: player.rows[0]?.is_admin || false,
      provider,
      isSteam: provider === 'steam' && isValidSteamId(steamId)
    });
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/me/refresh-b1', requireUser, async (req, res) => {
  setNoStore(res);
  if (!isValidSteamId(req.steamId)) return res.status(400).json({ error: 'Steam inventory refresh is only available for Steam accounts' });
  if (!rateLimit(`manual-b1:${req.steamId}`, 10 * 60 * 1000, 1)) {
    return res.status(429).json({ error: 'B1 refresh is cooling down. Try again in a few minutes.' });
  }

  try {
    const result = await refreshAllEmotes(req.steamId);
    const count = result?.b1Count ?? await refreshB1Count(req.steamId);
    publicCache.delete(`b1count:${req.steamId}`);
    res.json({ success: true, count: parseInt(count) || 0 });
  } catch (err) {
    res.status(500).json({ error: 'Failed to refresh B1 count' });
  }
});

app.post('/api/logout', async (req, res) => {
  setNoStore(res);
  const token = getBearerToken(req);
  if (token && dbConnected) await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  res.json({ success: true });
});

app.get('/api/public/leaderboard', async (req, res) => {
  setPublicCache(res, 45);
  if (!dbConnected) return res.json([]);
  const limit = parseLimit(req.query.limit, 100, 250);
  const cacheKey = `leaderboard:${limit}`;
  const cached = getCachedValue(cacheKey);
  if (cached) return res.json(cached);
  try {
    const result = await pool.query(`
      SELECT steam_id, username, balance, b1_count,
             (balance * (1 + LEAST(COALESCE(b1_count, 0), 10000) * 0.001)) AS effective_balance
      FROM players
      WHERE hide_from_leaderboard = false
      ORDER BY effective_balance DESC, balance DESC LIMIT $1
    `, [limit]);
    const formattedRows = result.rows.map(row => ({
      steam_id: row.steam_id,
      username: row.username || 'Anonymous',
      balance: parseFloat(row.balance) || 0,
      b1_count: parseInt(row.b1_count) || 0,
      b1_bonus_percent: Math.round((b1MultiplierFromCount(row.b1_count) - 1) * 1000) / 10
    }));
    res.json(setCachedValue(cacheKey, formattedRows, 45 * 1000));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/public/global-stats', async (req, res) => {
  setPublicCache(res, 60);
  if (!dbConnected) return res.json({ total_coins: 0, total_b1: 0 });
  const cached = getCachedValue('global-stats');
  if (cached) return res.json(cached);
  try {
    const result = await pool.query(`
      SELECT COALESCE(SUM(balance), 0) as total_coins, COALESCE(SUM(b1_count), 0) as total_b1
      FROM players WHERE hide_from_leaderboard = false
    `);
    res.json(setCachedValue('global-stats', {
      total_coins: parseFloat(result.rows[0].total_coins) || 0,
      total_b1: parseInt(result.rows[0].total_b1) || 0
    }, 60 * 1000));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/public/b1count/:steamId', async (req, res) => {
  const steamId = req.params.steamId;
  if (!isValidSteamId(steamId)) return res.status(400).json({ error: 'Invalid steamId' });
  setPublicCache(res, 300);

  const forceRefresh = req.query.refresh === 'true';

  try {
    if (!forceRefresh && dbConnected) {
      const cachedResult = await pool.query(
        'SELECT b1_count, b1_last_synced FROM players WHERE steam_id = $1',
        [steamId]
      );
      const now = new Date();
      const cacheAge = cachedResult.rows[0]?.b1_last_synced
        ? now - new Date(cachedResult.rows[0].b1_last_synced)
        : Infinity;
      if (cachedResult.rows.length > 0 && cacheAge < 4 * 60 * 60 * 1000) {
        return res.json({
          count: parseInt(cachedResult.rows[0].b1_count) || 0,
          steamId: steamId,
          cached: true
        });
      }
    }

    const count = await countB1Emote(steamId);

    if (dbConnected) {
      await pool.query(`
        UPDATE players
        SET b1_count = $1, b1_last_synced = NOW()
        WHERE steam_id = $2
      `, [count, steamId]);
      publicCache.delete(`b1count:${steamId}`);
      invalidatePublicEconomyCache();
    }

    res.json({ count: count, steamId: steamId, cached: false });
  } catch (err) {
    if (dbConnected) {
      const cached = await pool.query('SELECT b1_count FROM players WHERE steam_id = $1', [steamId]);
      return res.json({ count: parseInt(cached.rows[0]?.b1_count) || 0, steamId: steamId, cached: true });
    }
    res.status(200).json({ count: 0, steamId: steamId, error: err.message });
  }
});

app.get('/api/public/player-emotes/:steamId', async (req, res) => {
  const steamId = req.params.steamId;
  if (!isValidSteamId(steamId)) return res.status(400).json({ error: 'Invalid steamId' });
  setPublicCache(res, 300);

  const forceRefresh = req.query.refresh === 'true';

  try {
    if (!forceRefresh && dbConnected) {
      const cachedResult = await pool.query(
        'SELECT b1_last_synced FROM players WHERE steam_id = $1',
        [steamId]
      );
      const now = new Date();
      const cacheAge = cachedResult.rows[0]?.b1_last_synced
        ? now - new Date(cachedResult.rows[0].b1_last_synced)
        : Infinity;
      
      if (cachedResult.rows.length > 0 && cacheAge < 24 * 60 * 60 * 1000) {
        const emotesResult = await pool.query(
          'SELECT emote_name, count FROM player_emotes WHERE steam_id = $1 ORDER BY count DESC',
          [steamId]
        );
        
        if (emotesResult.rows.length > 0) {
          return res.json({
            steamId: steamId,
            emotes: emotesResult.rows,
            cached: true
          });
        }
      }
    }

    const emotesMap = await getAllEmotesFromInventory(steamId);
    const emotesArray = Array.from(emotesMap.entries()).map(([name, count]) => ({
      emote_name: name,
      count: count
    }));
    
    emotesArray.sort((a, b) => b.count - a.count);

    if (dbConnected) {
      await pool.query('DELETE FROM player_emotes WHERE steam_id = $1', [steamId]);
      
      for (const emote of emotesArray) {
        await pool.query(
          'INSERT INTO player_emotes (steam_id, emote_name, count) VALUES ($1, $2, $3)',
          [steamId, emote.emote_name, emote.count]
        );
      }
      
      const b1Count = emotesMap.get('B1') || await countB1Emote(steamId);
      await pool.query(
        'UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2',
        [b1Count, steamId]
      );
      publicCache.delete(`b1count:${steamId}`);
      invalidatePublicEconomyCache();
    }

    res.json({
      steamId: steamId,
      emotes: emotesArray,
      cached: false
    });
  } catch (err) {
    if (dbConnected) {
      const emotesResult = await pool.query(
        'SELECT emote_name, count FROM player_emotes WHERE steam_id = $1 ORDER BY count DESC',
        [steamId]
      );
      if (emotesResult.rows.length > 0) {
        return res.json({
          steamId: steamId,
          emotes: emotesResult.rows,
          cached: true,
          error: err.message
        });
      }
    }
    res.status(500).json({ error: err.message, steamId: steamId, emotes: [] });
  }
});

app.get('/api/public/top-emotes', async (req, res) => {
  setPublicCache(res, 120);
  if (!dbConnected) return res.json([]);
  const limit = parseLimit(req.query.limit, 20, 100);
  const cacheKey = `top-emotes:${limit}`;
  const cached = getCachedValue(cacheKey);
  if (cached) return res.json(cached);
  
  try {
    const result = await pool.query(`
      SELECT emote_name, SUM(count) as total_count, COUNT(DISTINCT steam_id) as owners
      FROM player_emotes
      GROUP BY emote_name
      ORDER BY total_count DESC
      LIMIT $1
    `, [limit]);
    
    res.json(setCachedValue(cacheKey, result.rows, 120 * 1000));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/game/deduct-coins', async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = getBearerToken(req);
  if (!token) return res.status(401).json({ error: 'No token' });
  
  if (!rateLimit(`deduct:${token}`, 1000, 10)) {
    return res.status(429).json({ error: 'Too many requests' });
  }
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const amount = Number(req.body.amount);
  const reason = String(req.body.reason || 'game_bet').slice(0, 80);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) return res.status(400).json({ error: 'Invalid amount' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    if (currentBalance < amount) throw new Error('Insufficient balance');
    const newBalance = currentBalance - amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, -amount, reason]);
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: 'Insufficient balance' });
    res.status(500).json({ error: 'Failed to deduct coins' });
  } finally {
    client.release();
  }
});

app.post('/api/game/pachinko-score', async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = getBearerToken(req);
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const score = Number(req.body.score);
  if (!Number.isFinite(score) || score <= 0 || score > 100000000) return res.status(400).json({ error: 'Invalid score' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const effectResult = await client.query(
      'SELECT multiplier FROM active_effects WHERE steam_id = $1 AND effect_type = $2 AND expires_at > NOW() AND remaining_uses > 0',
      [steamId, 'coin_boost']
    );
    let multiplier = 1.0;
    if (effectResult.rows.length > 0) {
      multiplier = parseFloat(effectResult.rows[0].multiplier);
      await client.query(
        'UPDATE active_effects SET remaining_uses = remaining_uses - 1 WHERE steam_id = $1 AND effect_type = $2',
        [steamId, 'coin_boost']
      );
    }
    const b1Bonus = await getB1BonusForSteamId(steamId, client);
    const boostedScore = Math.floor(score * multiplier * b1Bonus.multiplier);
    
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    const newBalance = currentBalance + boostedScore;
    
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
      [steamId, boostedScore, 'pachinko_win']
    );
    await client.query(
      'INSERT INTO pachinko_scores (steam_id, score) VALUES ($1, $2)',
      [steamId, boostedScore]
    );
    
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, new_balance: newBalance, score: boostedScore, b1_count: b1Bonus.count, b1_bonus_percent: b1Bonus.bonusPercent });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to add score' });
  } finally {
    client.release();
  }
});

app.post('/api/game/send', async (req, res) => {
  setNoStore(res);
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = getBearerToken(req);
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const senderSteamId = await getUserFromToken(token);
  if (!senderSteamId) return res.status(401).json({ error: 'Invalid token' });
  
  const recipientSteamId = String(req.body.recipientSteamId || '');
  const amount = Number(req.body.amount);
  if (!isValidPlayerId(recipientSteamId) || !Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
    return res.status(400).json({ error: 'Invalid recipient or amount' });
  }
  if (recipientSteamId === senderSteamId) return res.status(400).json({ error: 'Cannot send coins to yourself' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const sender = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [senderSteamId]);
    if (sender.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [senderSteamId]);
      sender.rows.push({ balance: 0 });
    }
    
    const senderNewBalance = parseFloat(sender.rows[0].balance) - amount;
    if (senderNewBalance < 0) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [senderNewBalance, senderSteamId]);
    
    const recipient = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [recipientSteamId]);
    let recipientNewBalance;
    if (recipient.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [recipientSteamId]);
      recipientNewBalance = amount;
    } else {
      recipientNewBalance = parseFloat(recipient.rows[0].balance) + amount;
    }
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [recipientNewBalance, recipientSteamId]);
    
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [senderSteamId, -amount, 'user_transfer']);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [recipientSteamId, amount, 'user_transfer']);
    
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, new_balance: senderNewBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: 'Insufficient balance' });
    res.status(500).json({ error: 'Failed to send coins' });
  } finally {
    client.release();
  }
});

app.get('/api/game/daily-spin', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1] || req.query.token;
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    const spinRecord = await pool.query(
      'SELECT last_spin FROM daily_spins WHERE steam_id = $1',
      [steamId]
    );
    
    const now = new Date();
    const lastSpin = spinRecord.rows[0]?.last_spin ? new Date(spinRecord.rows[0].last_spin) : null;
    const canSpin = !lastSpin || (now - lastSpin) >= 24 * 60 * 60 * 1000;
    
    res.json({ canSpin: canSpin, lastSpin: lastSpin });
  } catch (err) {
    res.status(500).json({ error: 'Failed to check spin status' });
  }
});

app.post('/api/game/daily-spin', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  if (!rateLimit(`spin:${token}`, 2000, 1)) {
    return res.status(429).json({ error: 'Too many requests' });
  }
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const spinRecord = await client.query(
      'SELECT last_spin, spin_count, total_won FROM daily_spins WHERE steam_id = $1 FOR UPDATE',
      [steamId]
    );
    
    const now = new Date();
    const lastSpin = spinRecord.rows[0]?.last_spin ? new Date(spinRecord.rows[0].last_spin) : null;
    const canSpin = !lastSpin || (now - lastSpin) >= 24 * 60 * 60 * 1000;
    
    if (!canSpin) {
      const nextSpin = new Date(lastSpin.getTime() + 24 * 60 * 60 * 1000);
      return res.status(429).json({ 
        error: 'Already spun today', 
        nextSpin: nextSpin.toISOString(),
        canSpin: false
      });
    }
    
    const minReward = 10;
    const maxReward = 500;
    const reward = Math.floor(Math.random() * (maxReward - minReward + 1) + minReward);
    const isJackpot = Math.random() < 0.01;
    const finalReward = isJackpot ? reward * 5 : reward;
    
    const player = await client.query(
      'SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE',
      [steamId]
    );
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steamId]);
      player.rows.push({ balance: 0 });
    }
    
    const b1Bonus = await getB1BonusForSteamId(steamId, client);
    const boostedReward = Math.floor(finalReward * b1Bonus.multiplier);
    const newBalance = parseFloat(player.rows[0].balance) + boostedReward;
    await client.query(
      'UPDATE players SET balance = $1 WHERE steam_id = $2',
      [newBalance, steamId]
    );
    
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
      [steamId, boostedReward, 'daily_spin']
    );
    
    const newSpinCount = (spinRecord.rows[0]?.spin_count || 0) + 1;
    const newTotalWon = (spinRecord.rows[0]?.total_won || 0) + boostedReward;
    
    await client.query(`
      INSERT INTO daily_spins (steam_id, last_spin, spin_count, total_won)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (steam_id) DO UPDATE SET
        last_spin = EXCLUDED.last_spin,
        spin_count = EXCLUDED.spin_count,
        total_won = EXCLUDED.total_won
    `, [steamId, now, newSpinCount, newTotalWon]);
    
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    
    res.json({ 
      success: true, 
      reward: boostedReward,
      baseReward: finalReward,
      b1_count: b1Bonus.count,
      b1_bonus_percent: b1Bonus.bonusPercent,
      isJackpot: isJackpot,
      newBalance: newBalance,
      message: isJackpot ? `JACKPOT! You won ${boostedReward} coins!` : `You won ${boostedReward} coins!`
    });
    
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to process spin' });
  } finally {
    client.release();
  }
});

app.post('/api/game/clicker-claim', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { earned } = req.body;
  if (!earned || earned <= 0) return res.status(400).json({ error: 'Invalid amount' });
  
  if (!rateLimit(`clicker:${steamId}`, 3600000, 1)) {
    return res.status(429).json({ error: 'Clicker already used recently. Try again later.' });
  }
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const effectResult = await client.query(
      'SELECT multiplier FROM active_effects WHERE steam_id = $1 AND effect_type = $2 AND expires_at > NOW() AND remaining_uses > 0',
      [steamId, 'coin_boost']
    );
    let multiplier = 1.0;
    if (effectResult.rows.length > 0) {
      multiplier = parseFloat(effectResult.rows[0].multiplier);
      await client.query(
        'UPDATE active_effects SET remaining_uses = remaining_uses - 1 WHERE steam_id = $1 AND effect_type = $2',
        [steamId, 'coin_boost']
      );
    }
    const b1Bonus = await getB1BonusForSteamId(steamId, client);
    const boostedEarned = Math.floor(earned * multiplier * b1Bonus.multiplier);
    
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steamId]);
      player.rows.push({ balance: 0 });
    }
    
    const newBalance = parseFloat(player.rows[0].balance) + boostedEarned;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, boostedEarned, 'debt_clicker']);
    
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, new_balance: newBalance, earned: boostedEarned, b1_count: b1Bonus.count, b1_bonus_percent: b1Bonus.bonusPercent });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to claim earnings' });
  } finally {
    client.release();
  }
});

app.get('/api/inventory', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    const result = await pool.query(`
      SELECT ui.id, ui.item_id, ui.quantity, ui.equipped, ui.acquired_at,
             i.name, i.type, i.rarity, i.description, i.image_url, i.color_data, i.game_class, i.properties
      FROM user_inventory ui
      JOIN items i ON ui.item_id = i.id
      WHERE ui.steam_id = $1
      ORDER BY i.rarity_order, i.name
    `, [steamId]);
    
    res.json({ inventory: result.rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch inventory' });
  }
});

app.post('/api/inventory/equip', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { itemId } = req.body;
  if (!itemId) return res.status(400).json({ error: 'Missing item ID' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const ownsItem = await client.query(
      'SELECT item_id FROM user_inventory WHERE steam_id = $1 AND item_id = $2',
      [steamId, itemId]
    );
    if (ownsItem.rows.length === 0) {
      throw new Error('Item not found in inventory');
    }
    
    const itemType = await client.query(
      'SELECT type FROM items WHERE id = $1',
      [itemId]
    );
    
    await client.query(
      `UPDATE user_inventory SET equipped = false 
       WHERE steam_id = $1 AND item_id IN (
         SELECT id FROM items WHERE type = $2
       )`,
      [steamId, itemType.rows[0].type]
    );
    
    await client.query(
      'UPDATE user_inventory SET equipped = true WHERE steam_id = $1 AND item_id = $2',
      [steamId, itemId]
    );
    
    await client.query('COMMIT');
    res.json({ success: true, equipped: itemId });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/inventory/use', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { itemId } = req.body;
  if (!itemId) return res.status(400).json({ error: 'Missing item ID' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const item = await client.query(
      `SELECT i.*, ui.quantity 
       FROM user_inventory ui 
       JOIN items i ON ui.item_id = i.id 
       WHERE ui.steam_id = $1 AND ui.item_id = $2`,
      [steamId, itemId]
    );
    
    if (item.rows.length === 0) {
      throw new Error('Item not found');
    }
    
    if (item.rows[0].quantity < 1) {
      throw new Error('No items left');
    }
    
    const itemData = item.rows[0];
    
    if (itemData.type === 'consumable') {
      const props = itemData.properties || {};
      
      await client.query(
        `INSERT INTO active_effects (steam_id, effect_type, multiplier, remaining_uses, expires_at)
         VALUES ($1, $2, $3, $4, NOW() + INTERVAL '1 hour')
         ON CONFLICT (steam_id, effect_type) DO UPDATE SET
           multiplier = EXCLUDED.multiplier,
           remaining_uses = active_effects.remaining_uses + EXCLUDED.remaining_uses,
           expires_at = GREATEST(active_effects.expires_at, EXCLUDED.expires_at)`,
        [steamId, 'coin_boost', props.multiplier || 2.0, props.duration || 10]
      );
    }
    
    await client.query(
      'UPDATE user_inventory SET quantity = quantity - 1 WHERE steam_id = $1 AND item_id = $2',
      [steamId, itemId]
    );
    
    await client.query(
      'DELETE FROM user_inventory WHERE steam_id = $1 AND item_id = $2 AND quantity <= 0',
      [steamId, itemId]
    );
    
    await client.query('COMMIT');
    res.json({ success: true, used: itemId });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.get('/api/inventory/effects', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    await pool.query('DELETE FROM active_effects WHERE expires_at < NOW()');
    
    const result = await pool.query(
      'SELECT effect_type, multiplier, remaining_uses, expires_at FROM active_effects WHERE steam_id = $1',
      [steamId]
    );
    
    res.json({ effects: result.rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch effects' });
  }
});

app.get('/api/shop/items', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const result = await pool.query('SELECT * FROM shop_items ORDER BY price');
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch shop items' });
  }
});

app.post('/api/shop/buy', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { shop_item_id } = req.body;
  if (!shop_item_id) return res.status(400).json({ error: 'Missing shop item ID' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const shopItem = await client.query('SELECT * FROM shop_items WHERE id = $1 FOR UPDATE', [shop_item_id]);
    if (shopItem.rows.length === 0) throw new Error('Item not found');
    
    const price = parseFloat(shopItem.rows[0].price);
    const itemId = shopItem.rows[0].item_id;
    
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    if (currentBalance < price) throw new Error('Insufficient balance');
    
    const newBalance = currentBalance - price;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, -price, 'shop_purchase']);
    
    await client.query(
      `INSERT INTO user_inventory (steam_id, item_id, quantity)
       VALUES ($1, $2, 1)
       ON CONFLICT (steam_id, item_id) DO UPDATE SET quantity = user_inventory.quantity + 1`,
      [steamId, itemId]
    );
    
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    res.json({ success: true, new_balance: newBalance, item_id: itemId });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: 'Insufficient balance' });
    if (err.message === 'Item not found') return res.status(404).json({ error: 'Item not found' });
    res.status(500).json({ error: 'Purchase failed' });
  } finally {
    client.release();
  }
});

app.get('/api/settings', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    const result = await pool.query(
      'SELECT settings FROM user_settings WHERE steam_id = $1',
      [steamId]
    );
    res.json({ settings: result.rows[0]?.settings || {} });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

app.post('/api/settings', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { settings } = req.body;
  if (!settings) return res.status(400).json({ error: 'Missing settings' });
  
  try {
    await pool.query(
      `INSERT INTO user_settings (steam_id, settings)
       VALUES ($1, $2)
       ON CONFLICT (steam_id) DO UPDATE SET settings = $2, updated_at = NOW()`,
      [steamId, JSON.stringify(settings)]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save settings' });
  }
});

app.get('/api/friends', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    const result = await pool.query(`
      SELECT f.friend_steam_id, p.username, p.avatar, p.balance, p.b1_count
      FROM friends f
      JOIN players p ON f.friend_steam_id = p.steam_id
      WHERE f.steam_id = $1 AND f.status = 'accepted'
      UNION
      SELECT f.steam_id, p.username, p.avatar, p.balance, p.b1_count
      FROM friends f
      JOIN players p ON f.steam_id = p.steam_id
      WHERE f.friend_steam_id = $1 AND f.status = 'accepted'
    `, [steamId]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch friends' });
  }
});

app.post('/api/friends/add', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { friendSteamId } = req.body;
  if (!friendSteamId) return res.status(400).json({ error: 'Missing friend Steam ID' });
  
  try {
    await pool.query(
      `INSERT INTO friends (steam_id, friend_steam_id, status)
       VALUES ($1, $2, 'pending')
       ON CONFLICT (steam_id, friend_steam_id) DO NOTHING`,
      [steamId, friendSteamId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to send friend request' });
  }
});

app.post('/api/friends/accept', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { friendSteamId } = req.body;
  if (!friendSteamId) return res.status(400).json({ error: 'Missing friend Steam ID' });
  
  try {
    await pool.query(
      `UPDATE friends SET status = 'accepted'
       WHERE steam_id = $1 AND friend_steam_id = $2 AND status = 'pending'`,
      [friendSteamId, steamId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to accept friend request' });
  }
});

app.delete('/api/friends/remove', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { friendSteamId } = req.body;
  if (!friendSteamId) return res.status(400).json({ error: 'Missing friend Steam ID' });
  
  try {
    await pool.query(
      `DELETE FROM friends WHERE 
       (steam_id = $1 AND friend_steam_id = $2) OR 
       (steam_id = $2 AND friend_steam_id = $1)`,
      [steamId, friendSteamId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove friend' });
  }
});

app.get('/api/quests/daily', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    const quests = await pool.query(`
      SELECT dq.*, COALESCE(uq.progress, 0) as progress, uq.completed
      FROM daily_quests dq
      LEFT JOIN user_daily_quests uq ON dq.id = uq.quest_id AND uq.steam_id = $1 AND uq.quest_date = CURRENT_DATE
      WHERE dq.active = true
    `, [steamId]);
    res.json(quests.rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch quests' });
  }
});

app.post('/api/quests/claim', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { questId } = req.body;
  if (!questId) return res.status(400).json({ error: 'Missing quest ID' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const quest = await client.query(
      'SELECT * FROM daily_quests WHERE id = $1 AND active = true',
      [questId]
    );
    if (quest.rows.length === 0) throw new Error('Quest not found');
    
    const userQuest = await client.query(
      `SELECT * FROM user_daily_quests 
       WHERE steam_id = $1 AND quest_id = $2 AND quest_date = CURRENT_DATE`,
      [steamId, questId]
    );
    
    if (userQuest.rows.length === 0 || !userQuest.rows[0].completed) {
      throw new Error('Quest not completed');
    }
    
    if (userQuest.rows[0].claimed) {
      throw new Error('Reward already claimed');
    }
    
    const reward = quest.rows[0].reward_coins;
    
    await client.query(
      'UPDATE players SET balance = balance + $1 WHERE steam_id = $2',
      [reward, steamId]
    );
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
      [steamId, reward, 'daily_quest']
    );
    
    await client.query(
      'UPDATE user_daily_quests SET claimed = true WHERE id = $1',
      [userQuest.rows[0].id]
    );
    
    await client.query('COMMIT');
    res.json({ success: true, reward });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Quest not found') return res.status(404).json({ error: err.message });
    if (err.message === 'Quest not completed' || err.message === 'Reward already claimed') {
      return res.status(400).json({ error: err.message });
    }
    res.status(500).json({ error: 'Failed to claim reward' });
  } finally {
    client.release();
  }
});

app.get('/api/achievements', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    const result = await pool.query(`
      SELECT a.*, ua.progress, ua.completed, ua.completed_at
      FROM achievements a
      LEFT JOIN user_achievements ua ON a.id = ua.achievement_id AND ua.steam_id = $1
      WHERE a.active = true
      ORDER BY a.category, a.name
    `, [steamId]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch achievements' });
  }
});

app.get('/api/lottery/current', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  try {
    const result = await pool.query(`
      SELECT * FROM lottery_draws 
      WHERE draw_date > NOW() 
      ORDER BY draw_date ASC 
      LIMIT 1
    `);
    if (result.rows.length === 0) {
      return res.json({ draw: null, tickets_remaining: 1000, ticket_price: 50, jackpot: 50000 });
    }
    const draw = result.rows[0];
    const ticketsSold = await pool.query(
      'SELECT COUNT(*) as count FROM lottery_tickets WHERE draw_id = $1',
      [draw.id]
    );
    const remaining = Math.max(0, 1000 - parseInt(ticketsSold.rows[0].count));
    res.json({ draw, tickets_remaining: remaining, ticket_price: draw.ticket_price, jackpot: draw.jackpot });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch lottery' });
  }
});

app.post('/api/lottery/buy', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { draw_id, numbers } = req.body;
  if (!draw_id || !numbers || !Array.isArray(numbers) || numbers.length !== 5) {
    return res.status(400).json({ error: 'Invalid ticket' });
  }
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const draw = await client.query('SELECT * FROM lottery_draws WHERE id = $1 FOR UPDATE', [draw_id]);
    if (draw.rows.length === 0) throw new Error('Draw not found');
    if (new Date(draw.rows[0].draw_date) < new Date()) throw new Error('Draw has ended');
    
    const ticketPrice = draw.rows[0].ticket_price;
    
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const balance = parseFloat(player.rows[0]?.balance) || 0;
    if (balance < ticketPrice) throw new Error('Insufficient balance');
    
    await client.query('UPDATE players SET balance = balance - $1 WHERE steam_id = $2', [ticketPrice, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, -ticketPrice, 'lottery_ticket']);
    
    await client.query(
      'INSERT INTO lottery_tickets (draw_id, steam_id, numbers) VALUES ($1, $2, $3)',
      [draw_id, steamId, JSON.stringify(numbers)]
    );
    
    await client.query('UPDATE lottery_draws SET tickets_sold = tickets_sold + 1 WHERE id = $1', [draw_id]);
    
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: err.message });
    res.status(500).json({ error: 'Failed to buy ticket' });
  } finally {
    client.release();
  }
});

const tournaments = new Map();
const userConnections = new Map();

const PACHINKO_WIDTH = 520;
const PACHINKO_HEIGHT = 360;
const PACHINKO_BALL_RADIUS = 10;
const PACHINKO_SLOT_COUNT = 9;
const PACHINKO_SLOT_VALUES = Array.from({ length: PACHINKO_SLOT_COUNT }, (_, i) => 100 + Math.abs(i - 4) * 50);
const pachinkoClients = new Set();
const pachinkoBalls = new Map();
let pachinkoBallSeq = 1;

function makePachinkoPins() {
  const pins = [];
  const spacing = 34;
  for (let row = 0; row < 9; row++) {
    const count = 5 + row;
    const startX = (PACHINKO_WIDTH - (count - 1) * spacing) / 2;
    for (let col = 0; col < count; col++) {
      pins.push({ x: startX + col * spacing, y: 60 + row * 26, r: 5 });
    }
  }
  return pins;
}

const pachinkoPins = makePachinkoPins();

function pachinkoSnapshot() {
  const now = Date.now();
  return {
    type: 'pachinko_snapshot',
    serverTime: now,
    balls: Array.from(pachinkoBalls.values()).map(ball => ({
      id: ball.id,
      owner: ball.owner,
      ownerName: ball.ownerName,
      itemId: ball.itemId,
      trailName: ball.trailName,
      x: Number(ball.x.toFixed(2)),
      y: Number(ball.y.toFixed(2)),
      vx: Number(ball.vx.toFixed(3)),
      vy: Number(ball.vy.toFixed(3)),
      r: ball.r,
      rot: Number((ball.rot || 0).toFixed(3)),
      trail: ball.trail.slice(0, 38)
    })),
    viewers: pachinkoClients.size
  };
}

function broadcastPachinko(message) {
  const payload = typeof message === 'string' ? message : JSON.stringify(message);
  pachinkoClients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  });
}

async function awardPachinkoScore(steamId, score) {
  if (!dbConnected || !steamId || score <= 0) return null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const b1Bonus = await getB1BonusForSteamId(steamId, client);
    const boostedScore = Math.floor(score * b1Bonus.multiplier);
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    const newBalance = currentBalance + boostedScore;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, boostedScore, 'pachinko_win']);
    await client.query('INSERT INTO pachinko_scores (steam_id, score) VALUES ($1, $2)', [steamId, boostedScore]);
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    return { newBalance, score: boostedScore, b1Bonus };
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Pachinko score award failed:', err.message);
    return null;
  } finally {
    client.release();
  }
}

async function deductPachinkoBet(steamId, amount) {
  if (!dbConnected) throw new Error('Database not connected');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    if (currentBalance < amount) throw new Error('Insufficient balance');
    const newBalance = currentBalance - amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, -amount, 'pachinko_bet']);
    await client.query('COMMIT');
    invalidatePublicEconomyCache();
    return newBalance;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function createPachinkoBall(ws, data) {
  if (!ws.steamId) {
    ws.send(JSON.stringify({ type: 'pachinko_error', error: 'Sign in before dropping synced balls.' }));
    return;
  }
  const bet = Math.max(1, Math.min(1000000, Math.floor(Number(data.bet) || 1)));
  const count = Math.max(1, Math.min(25, Math.floor(Number(data.count) || 1)));
  let newBalance;
  try {
    newBalance = await deductPachinkoBet(ws.steamId, bet * count);
  } catch (err) {
    ws.send(JSON.stringify({ type: 'pachinko_error', error: err.message === 'Insufficient balance' ? 'Insufficient balance' : 'Could not place bet' }));
    return;
  }

  const itemId = String(data.itemId || 'clash').slice(0, 80);
  const trailName = String(data.trailName || 'none').slice(0, 40);
  const ownerName = String(data.ownerName || ws.steamId).slice(0, 80);

  for (let i = 0; i < count; i++) {
    const id = `pb-${Date.now().toString(36)}-${pachinkoBallSeq++}`;
    pachinkoBalls.set(id, {
      id,
      owner: ws.steamId,
      ownerName,
      itemId,
      trailName,
      bet,
      x: PACHINKO_WIDTH / 2 + (Math.random() - 0.5) * 34,
      y: 26 - i * 2,
      vx: (Math.random() - 0.5) * 0.8,
      vy: 0.2,
      r: PACHINKO_BALL_RADIUS,
      rot: 0,
      trail: [],
      scored: false,
      createdAt: Date.now()
    });
  }

  ws.send(JSON.stringify({ type: 'pachinko_bet_accepted', bet, count, new_balance: newBalance }));
  broadcastPachinko({ type: 'pachinko_drop', owner: ws.steamId, ownerName, count, itemId, trailName });
}

async function stepPachinkoServer() {
  const canvasHeight = PACHINKO_HEIGHT;
  const slotW = PACHINKO_WIDTH / PACHINKO_SLOT_COUNT;
  const awards = [];
  pachinkoBalls.forEach((ball, id) => {
    ball.vy += 0.16;
    ball.vx *= 0.986;
    ball.vy *= 0.992;
    ball.x += ball.vx;
    ball.y += ball.vy;
    ball.rot += ball.vx * 0.04;

    const last = ball.trail[0];
    if (!last || Math.hypot(ball.x - last.x, ball.y - last.y) > 2.2) {
      ball.trail.unshift({ x: Number(ball.x.toFixed(2)), y: Number(ball.y.toFixed(2)) });
      ball.trail = ball.trail.slice(0, 38);
    }

    pachinkoPins.forEach(pin => {
      const dx = ball.x - pin.x;
      const dy = ball.y - pin.y;
      const dist = Math.hypot(dx, dy);
      if (dist < ball.r + pin.r) {
        const nx = dx / (dist || 1);
        const ny = dy / (dist || 1);
        const dot = ball.vx * nx + ball.vy * ny;
        ball.x = pin.x + nx * (ball.r + pin.r);
        ball.y = pin.y + ny * (ball.r + pin.r);
        ball.vx = (ball.vx - 2 * dot * nx) * 0.82 + (Math.random() - 0.5) * 0.25;
        ball.vy = (ball.vy - 2 * dot * ny) * 0.82;
      }
    });

    if (ball.x < ball.r) { ball.x = ball.r; ball.vx = Math.abs(ball.vx) * 0.82; }
    if (ball.x > PACHINKO_WIDTH - ball.r) { ball.x = PACHINKO_WIDTH - ball.r; ball.vx = -Math.abs(ball.vx) * 0.82; }

    if (!ball.scored && ball.y > canvasHeight - 48) {
      const slot = Math.max(0, Math.min(PACHINKO_SLOT_COUNT - 1, Math.floor(ball.x / slotW)));
      const slotPoints = Math.floor(PACHINKO_SLOT_VALUES[slot] * Math.max(1, ball.bet || 1) / 100);
      ball.scored = true;
      awards.push({ id, steamId: ball.owner, score: slotPoints, slot });
    }

    if (ball.y > canvasHeight + 35 || Date.now() - ball.createdAt > 25000) {
      pachinkoBalls.delete(id);
    }
  });

  for (const award of awards) {
    const result = await awardPachinkoScore(award.steamId, award.score);
    broadcastPachinko({
      type: 'pachinko_score',
      ballId: award.id,
      steamId: award.steamId,
      score: result?.score || award.score,
      base_score: award.score,
      slot: award.slot,
      new_balance: result?.newBalance ?? null,
      b1_count: result?.b1Bonus?.count || 0,
      b1_bonus_percent: result?.b1Bonus?.bonusPercent || 0
    });
  }
}

setInterval(() => {
  stepPachinkoServer().catch(err => console.error('Pachinko tick failed:', err.message));
}, 1000 / 30).unref?.();

setInterval(() => {
  if (pachinkoClients.size > 0) broadcastPachinko(pachinkoSnapshot());
}, 100).unref?.();

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', async (message) => {
    try {
      const data = JSON.parse(message);
      
      if (data.type === 'auth') {
        const steamId = await getUserFromToken(data.token);
        if (steamId) {
          ws.steamId = steamId;
          userConnections.set(steamId, ws);
          ws.send(JSON.stringify({ type: 'auth_success', steamId }));
        } else {
          ws.send(JSON.stringify({ type: 'auth_error', error: 'Invalid token' }));
        }
      }

      else if (data.type === 'pachinko_join') {
        pachinkoClients.add(ws);
        ws.pachinkoJoined = true;
        ws.send(JSON.stringify(pachinkoSnapshot()));
      }

      else if (data.type === 'pachinko_leave') {
        pachinkoClients.delete(ws);
        ws.pachinkoJoined = false;
      }

      else if (data.type === 'pachinko_drop') {
        if (!ws.pachinkoJoined) pachinkoClients.add(ws);
        await createPachinkoBall(ws, data);
      }
      
      else if (data.type === 'join_tournament' && ws.steamId) {
        let roomId = data.roomId || 'global';
        
        if (!tournaments.has(roomId)) {
          tournaments.set(roomId, {
            players: new Map(),
            scores: new Map(),
            startTime: Date.now(),
            endTime: Date.now() + 300000,
            prizePool: 0
          });
        }
        
        const room = tournaments.get(roomId);
        
        if (!room.players.has(ws.steamId)) {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [ws.steamId]);
            const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
            
            if (currentBalance < 100) {
              ws.send(JSON.stringify({ type: 'tournament_error', error: 'Insufficient balance' }));
              return;
            }
            
            await client.query('UPDATE players SET balance = balance - 100 WHERE steam_id = $1', [ws.steamId]);
            await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [ws.steamId, -100, 'tournament_entry']);
            await client.query('COMMIT');
            
            room.prizePool += 100;
            room.players.set(ws.steamId, ws);
            room.scores.set(ws.steamId, 0);
            
            broadcastTournament(roomId);
            ws.send(JSON.stringify({ type: 'tournament_joined', roomId, prizePool: room.prizePool }));
          } catch (err) {
            await client.query('ROLLBACK');
            ws.send(JSON.stringify({ type: 'tournament_error', error: 'Failed to join tournament' }));
          } finally {
            client.release();
          }
        }
      }
      
      else if (data.type === 'leave_tournament' && ws.steamId) {
        const roomId = data.roomId || 'global';
        const room = tournaments.get(roomId);
        if (room) {
          room.players.delete(ws.steamId);
          room.scores.delete(ws.steamId);
          broadcastTournament(roomId);
        }
      }
      
      else if (data.type === 'submit_score' && ws.steamId) {
        for (const [roomId, room] of tournaments) {
          if (room.players.has(ws.steamId)) {
            const currentScore = room.scores.get(ws.steamId) || 0;
            room.scores.set(ws.steamId, currentScore + (data.score || 0));
            broadcastTournament(roomId);
            break;
          }
        }
      }
      
      else if (data.type === 'get_tournaments') {
        const tournamentList = Array.from(tournaments.entries()).map(([roomId, room]) => ({
          roomId,
          playerCount: room.players.size,
          prizePool: room.prizePool,
          timeLeft: Math.max(0, room.endTime - Date.now())
        }));
        ws.send(JSON.stringify({ type: 'tournament_list', tournaments: tournamentList }));
      }
      
    } catch (e) {
      console.error('WebSocket message error:', e);
    }
  });
  
  ws.on('close', () => {
    pachinkoClients.delete(ws);
    if (ws.steamId) {
      userConnections.delete(ws.steamId);
      
      for (const [roomId, room] of tournaments) {
        if (room.players.has(ws.steamId)) {
          room.players.delete(ws.steamId);
          room.scores.delete(ws.steamId);
          broadcastTournament(roomId);
        }
      }
    }
  });
});

const websocketHeartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

websocketHeartbeat.unref?.();

function broadcastTournament(roomId) {
  const room = tournaments.get(roomId);
  if (!room) return;
  
  const leaderboard = Array.from(room.scores.entries())
    .map(([steamId, score]) => ({ steamId, score }))
    .sort((a, b) => b.score - a.score);
  
  const message = JSON.stringify({
    type: 'tournament_update',
    roomId,
    leaderboard,
    prizePool: room.prizePool,
    timeLeft: Math.max(0, room.endTime - Date.now()),
    playerCount: room.players.size
  });
  
  room.players.forEach((ws) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  });
}

setInterval(async () => {
  const now = Date.now();
  
  for (const [roomId, room] of tournaments) {
    if (now >= room.endTime && room.players.size > 0) {
      const leaderboard = Array.from(room.scores.entries())
        .map(([steamId, score]) => ({ steamId, score }))
        .sort((a, b) => b.score - a.score);
      
      const winners = [];
      const client = await pool.connect();
      
      try {
        await client.query('BEGIN');
        
        const tournamentResult = await client.query(
          `INSERT INTO tournaments (name, prize_pool, started_at, ended_at)
           VALUES ($1, $2, to_timestamp($3), NOW())
           RETURNING id`,
          [roomId, room.prizePool, Math.floor(room.startTime / 1000)]
        );
        const tournamentId = tournamentResult.rows[0].id;
        
        const prizes = [
          { rank: 1, percentage: 0.5 },
          { rank: 2, percentage: 0.3 },
          { rank: 3, percentage: 0.2 }
        ];
        
        for (let i = 0; i < Math.min(3, leaderboard.length); i++) {
          const winner = leaderboard[i];
          const prize = Math.floor(room.prizePool * prizes[i].percentage);
          
          await client.query(
            'UPDATE players SET balance = balance + $1 WHERE steam_id = $2',
            [prize, winner.steamId]
          );
          
          await client.query(
            'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
            [winner.steamId, prize, 'tournament_win']
          );
          
          await client.query(
            `INSERT INTO tournament_participants (tournament_id, steam_id, score, rank, prize_earned)
             VALUES ($1, $2, $3, $4, $5)`,
            [tournamentId, winner.steamId, winner.score, i + 1, prize]
          );
          
          winners.push({
            steamId: winner.steamId,
            score: winner.score,
            rank: i + 1,
            prize
          });
        }
        
        for (let i = 3; i < leaderboard.length; i++) {
          const participant = leaderboard[i];
          await client.query(
            `INSERT INTO tournament_participants (tournament_id, steam_id, score, rank, prize_earned)
             VALUES ($1, $2, $3, $4, 0)`,
            [tournamentId, participant.steamId, participant.score, i + 1]
          );
        }
        
        await client.query('COMMIT');
        
        const endMessage = JSON.stringify({
          type: 'tournament_end',
          roomId,
          winners,
          prizePool: room.prizePool
        });
        
        room.players.forEach((ws) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(endMessage);
          }
        });
        
      } catch (err) {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
      
      tournaments.delete(roomId);
    }
  }
}, 10000);

function requireApiKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== API_SECRET) return res.status(401).json({ error: 'Invalid API key' });
  next();
}

app.post('/api/private/refresh-emotes', requireApiKey, async (req, res) => {
  const { steam_id } = req.body;
  if (!steam_id) return res.status(400).json({ error: 'Missing steam_id' });
  
  try {
    const result = await refreshAllEmotes(steam_id);
    if (result) {
      res.json({ 
        success: true, 
        steam_id: steam_id,
        b1_count: result.b1Count,
        total_emotes: result.emotesMap.size
      });
    } else {
      res.status(500).json({ error: 'Failed to refresh emotes' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/private/add', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const { steam_id, amount, reason } = req.body;
  if (!steam_id || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid parameters' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steam_id]);
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steam_id]);
      player.rows.push({ balance: 0 });
    }
    const newBalance = parseFloat(player.rows[0].balance) + amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steam_id, amount, reason || 'admin_add']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to add balance' });
  } finally {
    client.release();
  }
});

app.post('/api/private/deduct', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const { steam_id, amount, reason } = req.body;
  if (!steam_id || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid parameters' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steam_id]);
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steam_id]);
      player.rows.push({ balance: 0 });
    }
    const newBalance = parseFloat(player.rows[0].balance) - amount;
    if (newBalance < 0) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steam_id, -amount, reason || 'admin_deduct']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: 'Insufficient balance' });
    res.status(500).json({ error: 'Failed to deduct balance' });
  } finally {
    client.release();
  }
});

app.post('/api/private/set-b1', requireApiKey, async (req, res) => {
  const { steam_id, count } = req.body;
  if (!steam_id || typeof count !== 'number') return res.status(400).json({ error: 'Invalid parameters' });
  await pool.query('UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2', [count, steam_id]);
  res.json({ success: true });
});

app.post('/api/private/set-b1-classid', requireApiKey, async (req, res) => {
  const { classid } = req.body;
  if (!classid) return res.status(400).json({ error: 'Missing classid' });
  
  try {
    await pool.query(
      `INSERT INTO app_config (key, value, description) 
       VALUES ('b1_classid', $1, 'ClassID for the :B1: Steam emote from Summer Getaway badge')
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [classid]
    );
    res.json({ success: true, classid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/private/add-shop-item', requireApiKey, async (req, res) => {
  const { name, type, price, description, image_url, color_data, rarity, item_id } = req.body;
  if (!name || !type || !price) return res.status(400).json({ error: 'Missing required fields' });
  
  try {
    const result = await pool.query(
      `INSERT INTO shop_items (name, type, price, description, image_url, color_data, rarity, item_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [name, type, price, description || null, image_url || null, color_data || null, rarity || 'Common', item_id || null]
    );
    res.json({ success: true, item: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/private/add-inventory-item', requireApiKey, async (req, res) => {
  const { steam_id, item_id, quantity } = req.body;
  if (!steam_id || !item_id) return res.status(400).json({ error: 'Missing required fields' });
  
  try {
    await pool.query(
      `INSERT INTO user_inventory (steam_id, item_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (steam_id, item_id) DO UPDATE SET quantity = user_inventory.quantity + $3`,
      [steam_id, item_id, quantity || 1]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/private/create-item', requireApiKey, async (req, res) => {
  const { name, type, rarity, description, image_url, color_data, game_class, properties } = req.body;
  if (!name || !type) return res.status(400).json({ error: 'Missing required fields' });
  
  try {
    const result = await pool.query(
      `INSERT INTO items (name, type, rarity, description, image_url, color_data, game_class, properties)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [name, type, rarity || 'Common', description || null, image_url || null, color_data || null, game_class || null, properties || null]
    );
    res.json({ success: true, item: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    db: dbConnected ? 'connected' : 'disconnected',
    tournaments: tournaments.size,
    websocket_clients: wss.clients.size,
    uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
    steam_auth_configured: Boolean(STEAM_API_KEY && STEAM_CALLBACK_URL && STEAM_REALM),
    auth_providers: Array.from(authProviders),
    frontend_url: FRONTEND_URL
  });
});

app.get('/', (req, res) => {
  if (fs.existsSync(mainHtmlPath)) {
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(mainHtmlPath);
  }
  return sendFrontendMissingPage(res);
});

app.get('/index.html', (req, res) => {
  if (fs.existsSync(mainHtmlPath)) {
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(mainHtmlPath);
  }
  return sendFrontendMissingPage(res);
});

const b1LeaderboardRefreshInterval = setInterval(() => {
  refreshStaleLeaderboardB1Batch(12);
}, 4 * 60 * 60 * 1000);
b1LeaderboardRefreshInterval.unref?.();
setTimeout(() => refreshStaleLeaderboardB1Batch(6), 60000).unref?.();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on 0.0.0.0:${PORT}`);
});

function shutdown(signal) {
  console.log(`${signal} received, shutting down gracefully`);
  clearInterval(websocketHeartbeat);
  clearInterval(b1LeaderboardRefreshInterval);
  wss.clients.forEach((ws) => ws.close(1001, 'Server shutting down'));
  server.close(() => {
    pool.end(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
