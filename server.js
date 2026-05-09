const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');
const http = require('http');
const WebSocket = require('ws');

const {
  DATABASE_URL,
  STEAM_API_KEY,
  STEAM_CALLBACK_URL,
  STEAM_REALM,
  FRONTEND_URL = 'https://illicit.page',
  FRONTEND_ORIGINS = '',
  API_SECRET,
  SESSION_SECRET,
  NODE_ENV = 'development',
  PORT = 3000
} = process.env;

if (NODE_ENV === 'production' && !SESSION_SECRET) {
  throw new Error('SESSION_SECRET is required in production.');
}

if (!DATABASE_URL) {
  throw new Error('DATABASE_URL is required.');
}

const app = express();
app.set('trust proxy', 1);

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const allowedOrigins = new Set([
  'https://illicit.page',
  'https://www.illicit.page',
  'https://crab.quest',
  'https://www.crab.quest',
  'https://mmm.page',
  'https://www.mmm.page',
  'http://localhost:3000',
  'http://localhost:5500',
  ...FRONTEND_ORIGINS.split(',').map(origin => origin.trim()).filter(Boolean)
]);

app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.has(origin) || /^https:\/\/[^/]+\.mmm\.page$/.test(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS blocked: ${origin}`));
  },
  credentials: true
}));

app.use(express.json({ limit: '1mb' }));

let dbConnected = false;
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000,
  max: 10
});

pool.on('error', err => {
  dbConnected = false;
  console.error('Database error:', err.message);
});

async function query(sql, params) {
  const result = await pool.query(sql, params);
  dbConnected = true;
  return result;
}

async function ensureSessionTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS "session" (
      "sid" varchar NOT NULL COLLATE "default",
      "sess" json NOT NULL,
      "expire" timestamp(6) NOT NULL,
      CONSTRAINT "session_pkey" PRIMARY KEY ("sid")
    );
    CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");
  `);
}

app.use(session({
  store: new pgSession({
    pool,
    tableName: 'session',
    createTableIfMissing: false
  }),
  secret: SESSION_SECRET || 'dev-only-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: NODE_ENV === 'production',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

app.use(passport.initialize());
app.use(passport.session());

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

passport.use(new SteamStrategy({
  returnURL: STEAM_CALLBACK_URL,
  realm: STEAM_REALM,
  apiKey: STEAM_API_KEY
}, (identifier, profile, done) => {
  const steamId = identifier.split('/').pop();
  const avatar = profile.photos?.[2]?.value || profile.photos?.[0]?.value || null;
  done(null, { steamId, username: profile.displayName, avatar });
}));

const rateLimits = new Map();
const DAILY_REWARDS = [10, 25, 50, 75, 100, 150, 250, 500];
const PACHINKO_MULTIPLIERS = [100, 50, 25, 10, -25, -50, -100, -100, -50, -25, 10, 25, 50, 100];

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
    if (now > record.resetAt) rateLimits.delete(key);
  }
}, 60000);

function numberValue(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function positiveNumber(value, fallback = 0) {
  const parsed = numberValue(value, fallback);
  return parsed > 0 ? parsed : fallback;
}

function pickDailyReward() {
  const baseReward = DAILY_REWARDS[Math.floor(Math.random() * DAILY_REWARDS.length)];
  const isJackpot = Math.random() < 0.01;
  return { baseReward, reward: isJackpot ? baseReward * 5 : baseReward, isJackpot };
}

function pickPachinkoResult() {
  const weights = PACHINKO_MULTIPLIERS.map(multiplier => {
    if (multiplier === 100) return 1;
    if (multiplier === 50) return 3;
    if (multiplier === 25) return 6;
    if (multiplier === 10) return 12;
    if (multiplier === -25) return 14;
    if (multiplier === -50) return 10;
    return 5;
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let roll = Math.random() * total;
  for (let i = 0; i < PACHINKO_MULTIPLIERS.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return { slot_index: i, multiplier: PACHINKO_MULTIPLIERS[i] };
  }
  return { slot_index: 6, multiplier: -100 };
}

async function getUserFromToken(token) {
  if (!token) return null;
  try {
    const result = await query(
      `SELECT steam_id
       FROM web_sessions
       WHERE token = $1 AND created_at > NOW() - INTERVAL '7 days'`,
      [token]
    );
    return result.rows[0]?.steam_id || null;
  } catch {
    return null;
  }
}

async function requireUser(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1] || req.query.token;
  if (!token) return res.status(401).json({ error: 'No token' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  req.token = token;
  req.steamId = steamId;
  next();
}

function requireApiKey(req, res, next) {
  if (!API_SECRET) return res.status(503).json({ error: 'API_SECRET is not configured' });
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== API_SECRET) return res.status(401).json({ error: 'Invalid API key' });
  next();
}

async function applyCoinBoost(client, steamId) {
  const effectResult = await client.query(
    `SELECT multiplier
     FROM active_effects
     WHERE steam_id = $1
       AND effect_type = 'coin_boost'
       AND expires_at > NOW()
       AND remaining_uses > 0
     ORDER BY multiplier DESC
     LIMIT 1`,
    [steamId]
  );
  if (!effectResult.rows.length) return 1;
  const multiplier = positiveNumber(effectResult.rows[0].multiplier, 1);
  await client.query(
    `UPDATE active_effects
     SET remaining_uses = remaining_uses - 1
     WHERE steam_id = $1
       AND effect_type = 'coin_boost'
       AND expires_at > NOW()
       AND remaining_uses > 0`,
    [steamId]
  );
  await client.query('DELETE FROM active_effects WHERE remaining_uses <= 0 OR expires_at < NOW()');
  return multiplier;
}

async function getB1ClassId() {
  try {
    const result = await query('SELECT value FROM app_config WHERE key = $1', ['b1_classid']);
    return result.rows[0]?.value || '515054177';
  } catch {
    return '515054177';
  }
}

async function fetchUserInventory(steamId, startAssetId = null) {
  const url = `https://steamcommunity.com/inventory/${steamId}/245070/1/` +
    (startAssetId ? `?start_assetid=${startAssetId}` : '');
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Steam inventory HTTP ${response.status}`);
  return response.json();
}

async function getAllEmotesFromInventory(steamId, retryCount = 0) {
  const emotes = new Map();
  let startAssetId = null;
  let more = true;
  while (more) {
    try {
      const data = await fetchUserInventory(steamId, startAssetId);
      if (!data.assets?.length) break;
      const descriptions = new Map();
      for (const desc of data.descriptions || []) descriptions.set(desc.classid, desc);
      for (const asset of data.assets) {
        const desc = descriptions.get(asset.classid);
        if (desc?.type === 'Steam Emoticon') {
          const name = (desc.name || desc.market_hash_name || `emote_${asset.classid}`).replace(/[^a-zA-Z0-9]/g, '_');
          const amount = parseInt(asset.amount, 10) || 1;
          emotes.set(name, (emotes.get(name) || 0) + amount);
        }
      }
      more = data.more === 1;
      startAssetId = more ? data.last_assetid : null;
    } catch (err) {
      if (retryCount < 3) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        return getAllEmotesFromInventory(steamId, retryCount + 1);
      }
      break;
    }
  }
  return emotes;
}

async function refreshAllEmotes(steamId) {
  const emotes = await getAllEmotesFromInventory(steamId);
  const b1ClassId = await getB1ClassId();
  const b1Count = emotes.get('B1') || emotes.get('_B1_') || emotes.get(b1ClassId) || 0;
  await query('UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2', [b1Count, steamId]);
  await query('DELETE FROM player_emotes WHERE steam_id = $1', [steamId]);
  for (const [emoteName, count] of emotes.entries()) {
    await query(
      'INSERT INTO player_emotes (steam_id, emote_name, count) VALUES ($1, $2, $3)',
      [steamId, emoteName, count]
    );
  }
  return { emotes, b1Count };
}

app.get('/auth/steam', passport.authenticate('steam'));

app.get('/auth/steam/callback',
  passport.authenticate('steam', { failureRedirect: `${FRONTEND_URL}/?error=auth_failed` }),
  async (req, res) => {
    try {
      const { steamId, username, avatar } = req.user;
      const token = crypto.randomBytes(48).toString('hex');
      await query(
        `INSERT INTO players (steam_id, username, avatar)
         VALUES ($1, $2, $3)
         ON CONFLICT (steam_id) DO UPDATE
         SET username = EXCLUDED.username, avatar = EXCLUDED.avatar`,
        [steamId, username, avatar]
      );
      await query(
        `INSERT INTO web_sessions (token, steam_id, created_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (steam_id) DO UPDATE
         SET token = EXCLUDED.token, created_at = NOW()`,
        [token, steamId]
      );
      refreshAllEmotes(steamId).catch(err => console.error('Emote refresh failed:', err.message));
      res.redirect(`${FRONTEND_URL}/?token=${encodeURIComponent(token)}`);
    } catch (err) {
      console.error('Steam login failed:', err.message);
      res.redirect(`${FRONTEND_URL}/?error=login_failed`);
    }
  }
);

app.get('/api/me', requireUser, async (req, res) => {
  try {
    const result = await query(
      'SELECT username, balance, avatar, is_admin FROM players WHERE steam_id = $1',
      [req.steamId]
    );
    res.json({
      steamId: req.steamId,
      username: result.rows[0]?.username || 'Steam User',
      balance: numberValue(result.rows[0]?.balance),
      avatar: result.rows[0]?.avatar || null,
      isAdmin: !!result.rows[0]?.is_admin
    });
  } catch {
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/logout', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) {
    try { await query('DELETE FROM web_sessions WHERE token = $1', [token]); } catch {}
  }
  res.json({ success: true });
});

app.get('/api/public/leaderboard', async (req, res) => {
  try {
    const result = await query(`
      SELECT steam_id, username, balance, b1_count
      FROM players
      WHERE COALESCE(hide_from_leaderboard, false) = false
      ORDER BY balance DESC
      LIMIT 100
    `);
    res.json(result.rows.map(row => ({
      steam_id: row.steam_id,
      username: row.username || 'Anonymous',
      balance: numberValue(row.balance),
      b1_count: parseInt(row.b1_count, 10) || 0
    })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/public/global-stats', async (req, res) => {
  try {
    const result = await query(`
      SELECT COALESCE(SUM(balance), 0) AS total_coins,
             COALESCE(SUM(b1_count), 0) AS total_b1
      FROM players
      WHERE COALESCE(hide_from_leaderboard, false) = false
    `);
    res.json({
      total_coins: numberValue(result.rows[0]?.total_coins),
      total_b1: parseInt(result.rows[0]?.total_b1, 10) || 0
    });
  } catch {
    res.json({ total_coins: 0, total_b1: 0 });
  }
});

app.get('/api/public/player-emotes/:steamId', async (req, res) => {
  const { steamId } = req.params;
  try {
    if (req.query.refresh !== 'true') {
      const cached = await query('SELECT b1_last_synced FROM players WHERE steam_id = $1', [steamId]);
      const syncedAt = cached.rows[0]?.b1_last_synced;
      const cacheAge = syncedAt ? Date.now() - new Date(syncedAt).getTime() : Infinity;
      if (cached.rows.length && cacheAge < 24 * 60 * 60 * 1000) {
        const emotes = await query(
          'SELECT emote_name, count FROM player_emotes WHERE steam_id = $1 ORDER BY count DESC',
          [steamId]
        );
        if (emotes.rows.length) return res.json({ steamId, emotes: emotes.rows, cached: true });
      }
    }
    const refreshed = await refreshAllEmotes(steamId);
    const emotes = Array.from(refreshed.emotes.entries())
      .map(([emote_name, count]) => ({ emote_name, count }))
      .sort((a, b) => b.count - a.count);
    res.json({ steamId, emotes, cached: false });
  } catch (err) {
    res.status(500).json({ error: err.message, steamId, emotes: [] });
  }
});

app.get('/api/game/daily-spin', requireUser, async (req, res) => {
  try {
    const result = await query('SELECT last_spin FROM daily_spins WHERE steam_id = $1', [req.steamId]);
    const lastSpin = result.rows[0]?.last_spin ? new Date(result.rows[0].last_spin) : null;
    const canSpin = !lastSpin || Date.now() - lastSpin.getTime() >= 24 * 60 * 60 * 1000;
    res.json({ canSpin, lastSpin });
  } catch {
    res.status(500).json({ error: 'Failed to check spin status' });
  }
});

app.post('/api/game/daily-spin', requireUser, async (req, res) => {
  if (!rateLimit(`spin:${req.steamId}`, 2000, 1)) return res.status(429).json({ error: 'Too many requests' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const spinRecord = await client.query(
      'SELECT last_spin, spin_count, total_won FROM daily_spins WHERE steam_id = $1 FOR UPDATE',
      [req.steamId]
    );
    const now = new Date();
    const lastSpin = spinRecord.rows[0]?.last_spin ? new Date(spinRecord.rows[0].last_spin) : null;
    if (lastSpin && now.getTime() - lastSpin.getTime() < 24 * 60 * 60 * 1000) {
      await client.query('ROLLBACK');
      return res.status(429).json({
        error: 'Already spun today',
        nextSpin: new Date(lastSpin.getTime() + 24 * 60 * 60 * 1000).toISOString(),
        canSpin: false
      });
    }
    const { baseReward, reward, isJackpot } = pickDailyReward();
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
    if (!player.rows.length) {
      await client.query('INSERT INTO players (steam_id, balance) VALUES ($1, 0)', [req.steamId]);
      player.rows.push({ balance: 0 });
    }
    const newBalance = numberValue(player.rows[0].balance) + reward;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, reward, 'daily_spin']);
    await client.query(`
      INSERT INTO daily_spins (steam_id, last_spin, spin_count, total_won)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (steam_id) DO UPDATE SET
        last_spin = EXCLUDED.last_spin,
        spin_count = EXCLUDED.spin_count,
        total_won = EXCLUDED.total_won
    `, [
      req.steamId,
      now,
      (parseInt(spinRecord.rows[0]?.spin_count, 10) || 0) + 1,
      numberValue(spinRecord.rows[0]?.total_won) + reward
    ]);
    await client.query('COMMIT');
    res.json({ success: true, baseReward, reward, isJackpot, newBalance });
  } catch {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to process spin' });
  } finally {
    client.release();
  }
});

app.post('/api/game/pachinko-score', (req, res) => {
  res.status(410).json({ error: 'Disabled. Use /api/game/pachinko-drop.' });
});

app.post('/api/game/pachinko-drop', requireUser, async (req, res) => {
  if (!rateLimit(`pachinko:${req.steamId}`, 1000, 4)) return res.status(429).json({ error: 'Too many drops. Slow down.' });
  const betAmount = Math.min(Math.floor(positiveNumber(req.body.betAmount)), 1000000);
  if (!betAmount) return res.status(400).json({ error: 'Invalid bet amount' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
    const currentBalance = numberValue(player.rows[0]?.balance);
    if (currentBalance < betAmount) throw new Error('Insufficient balance');
    const { slot_index, multiplier } = pickPachinkoResult();
    const boost = multiplier > 0 ? await applyCoinBoost(client, req.steamId) : 1;
    const payout = Math.max(0, Math.floor(betAmount * multiplier * boost));
    const net = payout - betAmount;
    const newBalance = currentBalance + net;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, -betAmount, 'pachinko_bet']);
    if (payout > 0) {
      await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, payout, 'pachinko_win']);
      await client.query('INSERT INTO pachinko_scores (steam_id, score) VALUES ($1, $2)', [req.steamId, payout]);
    }
    await client.query('COMMIT');
    res.json({ success: true, slot_index, multiplier, boost, bet: betAmount, payout, net, new_balance: newBalance, jackpot: multiplier === 100 });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(err.message === 'Insufficient balance' ? 400 : 500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/game/clicker-claim', requireUser, async (req, res) => {
  const earned = Math.min(Math.floor(positiveNumber(req.body.earned)), 10000);
  if (!earned) return res.status(400).json({ error: 'Invalid amount' });
  if (!rateLimit(`clicker:${req.steamId}`, 3600000, 1)) return res.status(429).json({ error: 'Clicker already used recently. Try again later.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const boost = await applyCoinBoost(client, req.steamId);
    const boostedEarned = Math.floor(earned * boost);
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
    if (!player.rows.length) {
      await client.query('INSERT INTO players (steam_id, balance) VALUES ($1, 0)', [req.steamId]);
      player.rows.push({ balance: 0 });
    }
    const newBalance = numberValue(player.rows[0].balance) + boostedEarned;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, boostedEarned, 'debt_clicker']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance, earned: boostedEarned });
  } catch {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to claim earnings' });
  } finally {
    client.release();
  }
});

app.post('/api/game/send', requireUser, async (req, res) => {
  const { recipientSteamId } = req.body;
  const amount = positiveNumber(req.body.amount);
  if (!recipientSteamId || !amount) return res.status(400).json({ error: 'Invalid recipient or amount' });
  if (recipientSteamId === req.steamId) return res.status(400).json({ error: 'You cannot send coins to yourself' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const sender = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
    const senderBalance = numberValue(sender.rows[0]?.balance);
    if (senderBalance < amount) throw new Error('Insufficient balance');
    const senderNewBalance = senderBalance - amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [senderNewBalance, req.steamId]);
    const recipient = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [recipientSteamId]);
    if (!recipient.rows.length) await client.query('INSERT INTO players (steam_id, balance) VALUES ($1, $2)', [recipientSteamId, amount]);
    else await client.query('UPDATE players SET balance = balance + $1 WHERE steam_id = $2', [amount, recipientSteamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, -amount, 'user_transfer']);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [recipientSteamId, amount, 'user_transfer']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: senderNewBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(err.message === 'Insufficient balance' ? 400 : 500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.get('/api/inventory', requireUser, async (req, res) => {
  try {
    const result = await query(`
      SELECT ui.id, ui.item_id, ui.quantity, ui.equipped, ui.acquired_at,
             i.name, i.type, i.rarity, i.description, i.image_url, i.color_data, i.game_class, i.properties
      FROM user_inventory ui
      JOIN items i ON ui.item_id = i.id
      WHERE ui.steam_id = $1
      ORDER BY i.rarity_order, i.name
    `, [req.steamId]);
    res.json({ inventory: result.rows });
  } catch {
    res.status(500).json({ error: 'Failed to fetch inventory' });
  }
});

app.post('/api/inventory/equip', requireUser, async (req, res) => {
  const itemId = parseInt(req.body.itemId, 10);
  if (!itemId) return res.status(400).json({ error: 'Missing item ID' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const item = await client.query(`
      SELECT i.type
      FROM user_inventory ui
      JOIN items i ON ui.item_id = i.id
      WHERE ui.steam_id = $1 AND ui.item_id = $2
    `, [req.steamId, itemId]);
    if (!item.rows.length) throw new Error('Item not found in inventory');
    await client.query(`
      UPDATE user_inventory
      SET equipped = false
      WHERE steam_id = $1 AND item_id IN (SELECT id FROM items WHERE type = $2)
    `, [req.steamId, item.rows[0].type]);
    await client.query('UPDATE user_inventory SET equipped = true WHERE steam_id = $1 AND item_id = $2', [req.steamId, itemId]);
    await client.query('COMMIT');
    res.json({ success: true, equipped: itemId });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/inventory/use', requireUser, async (req, res) => {
  const itemId = parseInt(req.body.itemId, 10);
  if (!itemId) return res.status(400).json({ error: 'Missing item ID' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const item = await client.query(`
      SELECT i.*, ui.quantity
      FROM user_inventory ui
      JOIN items i ON ui.item_id = i.id
      WHERE ui.steam_id = $1 AND ui.item_id = $2
      FOR UPDATE
    `, [req.steamId, itemId]);
    if (!item.rows.length) throw new Error('Item not found');
    if (numberValue(item.rows[0].quantity) < 1) throw new Error('No items left');
    if (item.rows[0].type === 'consumable') {
      const props = item.rows[0].properties || {};
      await client.query(`
        INSERT INTO active_effects (steam_id, effect_type, multiplier, remaining_uses, expires_at)
        VALUES ($1, 'coin_boost', $2, $3, NOW() + INTERVAL '1 hour')
        ON CONFLICT (steam_id, effect_type) DO UPDATE SET
          multiplier = EXCLUDED.multiplier,
          remaining_uses = active_effects.remaining_uses + EXCLUDED.remaining_uses,
          expires_at = GREATEST(active_effects.expires_at, EXCLUDED.expires_at)
      `, [req.steamId, props.multiplier || 2, props.duration || 10]);
    }
    await client.query('UPDATE user_inventory SET quantity = quantity - 1 WHERE steam_id = $1 AND item_id = $2', [req.steamId, itemId]);
    await client.query('DELETE FROM user_inventory WHERE steam_id = $1 AND item_id = $2 AND quantity <= 0', [req.steamId, itemId]);
    await client.query('COMMIT');
    res.json({ success: true, used: itemId });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.get('/api/inventory/effects', requireUser, async (req, res) => {
  try {
    await query('DELETE FROM active_effects WHERE expires_at < NOW() OR remaining_uses <= 0');
    const result = await query('SELECT effect_type, multiplier, remaining_uses, expires_at FROM active_effects WHERE steam_id = $1', [req.steamId]);
    res.json({ effects: result.rows });
  } catch {
    res.status(500).json({ error: 'Failed to fetch effects' });
  }
});

app.get('/api/shop/items', async (req, res) => {
  try {
    const result = await query('SELECT * FROM shop_items ORDER BY price');
    res.json(result.rows);
  } catch {
    res.status(500).json({ error: 'Failed to fetch shop items' });
  }
});

app.post('/api/shop/buy', requireUser, async (req, res) => {
  const shopItemId = parseInt(req.body.shop_item_id, 10);
  if (!shopItemId) return res.status(400).json({ error: 'Missing shop item ID' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const shopItem = await client.query('SELECT * FROM shop_items WHERE id = $1 FOR UPDATE', [shopItemId]);
    if (!shopItem.rows.length) throw new Error('Item not found');
    const price = positiveNumber(shopItem.rows[0].price);
    const itemId = shopItem.rows[0].item_id;
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
    const balance = numberValue(player.rows[0]?.balance);
    if (balance < price) throw new Error('Insufficient balance');
    const newBalance = balance - price;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, req.steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, -price, 'shop_purchase']);
    await client.query(`
      INSERT INTO user_inventory (steam_id, item_id, quantity)
      VALUES ($1, $2, 1)
      ON CONFLICT (steam_id, item_id) DO UPDATE SET quantity = user_inventory.quantity + 1
    `, [req.steamId, itemId]);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance, item_id: itemId });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: err.message });
    if (err.message === 'Item not found') return res.status(404).json({ error: err.message });
    res.status(500).json({ error: 'Purchase failed' });
  } finally {
    client.release();
  }
});

app.get('/api/settings', requireUser, async (req, res) => {
  try {
    const result = await query('SELECT settings FROM user_settings WHERE steam_id = $1', [req.steamId]);
    res.json({ settings: result.rows[0]?.settings || {} });
  } catch {
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

app.post('/api/settings', requireUser, async (req, res) => {
  const { settings } = req.body;
  if (!settings || typeof settings !== 'object') return res.status(400).json({ error: 'Missing settings' });
  try {
    await query(`
      INSERT INTO user_settings (steam_id, settings)
      VALUES ($1, $2)
      ON CONFLICT (steam_id) DO UPDATE SET settings = EXCLUDED.settings, updated_at = NOW()
    `, [req.steamId, JSON.stringify(settings)]);
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Failed to save settings' });
  }
});

app.get('/api/friends', requireUser, async (req, res) => {
  try {
    const result = await query(`
      SELECT f.friend_steam_id, p.username, p.avatar, p.balance, p.b1_count
      FROM friends f
      JOIN players p ON f.friend_steam_id = p.steam_id
      WHERE f.steam_id = $1 AND f.status = 'accepted'
      UNION
      SELECT f.steam_id AS friend_steam_id, p.username, p.avatar, p.balance, p.b1_count
      FROM friends f
      JOIN players p ON f.steam_id = p.steam_id
      WHERE f.friend_steam_id = $1 AND f.status = 'accepted'
    `, [req.steamId]);
    res.json(result.rows);
  } catch {
    res.status(500).json({ error: 'Failed to fetch friends' });
  }
});

app.post('/api/friends/add', requireUser, async (req, res) => {
  const { friendSteamId } = req.body;
  if (!friendSteamId) return res.status(400).json({ error: 'Missing friend Steam ID' });
  if (friendSteamId === req.steamId) return res.status(400).json({ error: 'You cannot add yourself' });
  try {
    await query(`
      INSERT INTO friends (steam_id, friend_steam_id, status)
      VALUES ($1, $2, 'pending')
      ON CONFLICT (steam_id, friend_steam_id) DO NOTHING
    `, [req.steamId, friendSteamId]);
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Failed to send friend request' });
  }
});

app.delete('/api/friends/remove', requireUser, async (req, res) => {
  const { friendSteamId } = req.body;
  if (!friendSteamId) return res.status(400).json({ error: 'Missing friend Steam ID' });
  try {
    await query(`
      DELETE FROM friends
      WHERE (steam_id = $1 AND friend_steam_id = $2)
         OR (steam_id = $2 AND friend_steam_id = $1)
    `, [req.steamId, friendSteamId]);
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Failed to remove friend' });
  }
});

app.get('/api/lottery/current', async (req, res) => {
  try {
    const result = await query(`
      SELECT * FROM lottery_draws
      WHERE draw_date > NOW()
      ORDER BY draw_date ASC
      LIMIT 1
    `);
    if (!result.rows.length) return res.json({ draw: null, tickets_remaining: 1000, ticket_price: 50, jackpot: 50000 });
    const draw = result.rows[0];
    const ticketsSold = await query('SELECT COUNT(*) AS count FROM lottery_tickets WHERE draw_id = $1', [draw.id]);
    res.json({
      draw,
      tickets_remaining: Math.max(0, 1000 - parseInt(ticketsSold.rows[0].count, 10)),
      ticket_price: draw.ticket_price,
      jackpot: draw.jackpot
    });
  } catch {
    res.status(500).json({ error: 'Failed to fetch lottery' });
  }
});

app.post('/api/lottery/buy', requireUser, async (req, res) => {
  const { draw_id, numbers } = req.body;
  if (!draw_id || !Array.isArray(numbers) || numbers.length !== 5) return res.status(400).json({ error: 'Invalid ticket' });
  const cleanNumbers = numbers.map(n => parseInt(n, 10));
  if (cleanNumbers.some(n => !Number.isInteger(n) || n < 1 || n > 50)) return res.status(400).json({ error: 'Invalid ticket numbers' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const draw = await client.query('SELECT * FROM lottery_draws WHERE id = $1 FOR UPDATE', [draw_id]);
    if (!draw.rows.length) throw new Error('Draw not found');
    if (new Date(draw.rows[0].draw_date) < new Date()) throw new Error('Draw has ended');
    const price = positiveNumber(draw.rows[0].ticket_price);
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
    if (numberValue(player.rows[0]?.balance) < price) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = balance - $1 WHERE steam_id = $2', [price, req.steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [req.steamId, -price, 'lottery_ticket']);
    await client.query('INSERT INTO lottery_tickets (draw_id, steam_id, numbers) VALUES ($1, $2, $3)', [draw_id, req.steamId, JSON.stringify(cleanNumbers)]);
    await client.query('UPDATE lottery_draws SET tickets_sold = tickets_sold + 1 WHERE id = $1', [draw_id]);
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(err.message === 'Insufficient balance' ? 400 : 500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/private/refresh-emotes', requireApiKey, async (req, res) => {
  const { steam_id } = req.body;
  if (!steam_id) return res.status(400).json({ error: 'Missing steam_id' });
  try {
    const result = await refreshAllEmotes(steam_id);
    res.json({ success: true, steam_id, b1_count: result.b1Count, total_emotes: result.emotes.size });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/private/add', requireApiKey, async (req, res) => {
  const { steam_id, reason } = req.body;
  const amount = positiveNumber(req.body.amount);
  if (!steam_id || !amount) return res.status(400).json({ error: 'Invalid parameters' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steam_id]);
    if (!player.rows.length) {
      await client.query('INSERT INTO players (steam_id, balance) VALUES ($1, 0)', [steam_id]);
      player.rows.push({ balance: 0 });
    }
    const newBalance = numberValue(player.rows[0].balance) + amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steam_id, amount, reason || 'admin_add']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to add balance' });
  } finally {
    client.release();
  }
});

app.post('/api/private/deduct', requireApiKey, async (req, res) => {
  const { steam_id, reason } = req.body;
  const amount = positiveNumber(req.body.amount);
  if (!steam_id || !amount) return res.status(400).json({ error: 'Invalid parameters' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steam_id]);
    if (!player.rows.length) {
      await client.query('INSERT INTO players (steam_id, balance) VALUES ($1, 0)', [steam_id]);
      player.rows.push({ balance: 0 });
    }
    const newBalance = numberValue(player.rows[0].balance) - amount;
    if (newBalance < 0) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steam_id, -amount, reason || 'admin_deduct']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(err.message === 'Insufficient balance' ? 400 : 500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/private/create-item', requireApiKey, async (req, res) => {
  const { name, type, rarity, description, image_url, color_data, game_class, properties } = req.body;
  if (!name || !type) return res.status(400).json({ error: 'Missing required fields' });
  try {
    const result = await query(`
      INSERT INTO items (name, type, rarity, description, image_url, color_data, game_class, properties)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [name, type, rarity || 'Common', description || null, image_url || null, color_data || null, game_class || null, properties || null]);
    res.json({ success: true, item: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/private/add-shop-item', requireApiKey, async (req, res) => {
  const { name, type, price, description, image_url, color_data, rarity, item_id } = req.body;
  if (!name || !type || !price) return res.status(400).json({ error: 'Missing required fields' });
  try {
    const result = await query(`
      INSERT INTO shop_items (name, type, price, description, image_url, color_data, rarity, item_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [name, type, price, description || null, image_url || null, color_data || null, rarity || 'Common', item_id || null]);
    res.json({ success: true, item: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/private/add-inventory-item', requireApiKey, async (req, res) => {
  const { steam_id, item_id } = req.body;
  const quantity = parseInt(req.body.quantity, 10) || 1;
  if (!steam_id || !item_id) return res.status(400).json({ error: 'Missing required fields' });
  try {
    await query(`
      INSERT INTO user_inventory (steam_id, item_id, quantity)
      VALUES ($1, $2, $3)
      ON CONFLICT (steam_id, item_id) DO UPDATE SET quantity = user_inventory.quantity + EXCLUDED.quantity
    `, [steam_id, item_id, quantity]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const tournaments = new Map();
const userConnections = new Map();

wss.on('connection', ws => {
  ws.on('message', async message => {
    try {
      const data = JSON.parse(message);
      if (data.type === 'auth') {
        const steamId = await getUserFromToken(data.token);
        if (!steamId) return ws.send(JSON.stringify({ type: 'auth_error', error: 'Invalid token' }));
        ws.steamId = steamId;
        userConnections.set(steamId, ws);
        return ws.send(JSON.stringify({ type: 'auth_success', steamId }));
      }
      if (!ws.steamId) return;
      if (data.type === 'get_tournaments') {
        const tournamentList = Array.from(tournaments.entries()).map(([roomId, room]) => ({
          roomId,
          playerCount: room.players.size,
          prizePool: room.prizePool,
          timeLeft: Math.max(0, room.endTime - Date.now())
        }));
        return ws.send(JSON.stringify({ type: 'tournament_list', tournaments: tournamentList }));
      }
      if (data.type === 'join_tournament') {
        const roomId = data.roomId || 'global';
        if (!tournaments.has(roomId)) {
          tournaments.set(roomId, { players: new Map(), scores: new Map(), startTime: Date.now(), endTime: Date.now() + 300000, prizePool: 0 });
        }
        const room = tournaments.get(roomId);
        if (room.players.has(ws.steamId)) return;
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [ws.steamId]);
          if (numberValue(player.rows[0]?.balance) < 100) {
            await client.query('ROLLBACK');
            return ws.send(JSON.stringify({ type: 'tournament_error', error: 'Insufficient balance' }));
          }
          await client.query('UPDATE players SET balance = balance - 100 WHERE steam_id = $1', [ws.steamId]);
          await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [ws.steamId, -100, 'tournament_entry']);
          await client.query('COMMIT');
          room.prizePool += 100;
          room.players.set(ws.steamId, ws);
          room.scores.set(ws.steamId, 0);
          broadcastTournament(roomId);
          ws.send(JSON.stringify({ type: 'tournament_joined', roomId, prizePool: room.prizePool }));
        } catch {
          await client.query('ROLLBACK');
          ws.send(JSON.stringify({ type: 'tournament_error', error: 'Failed to join tournament' }));
        } finally {
          client.release();
        }
      }
      if (data.type === 'leave_tournament') {
        const room = tournaments.get(data.roomId || 'global');
        if (room) {
          room.players.delete(ws.steamId);
          room.scores.delete(ws.steamId);
          broadcastTournament(data.roomId || 'global');
        }
      }
      if (data.type === 'submit_score') {
        const score = Math.max(0, Math.min(parseInt(data.score, 10) || 0, 100000));
        for (const [roomId, room] of tournaments) {
          if (room.players.has(ws.steamId)) {
            room.scores.set(ws.steamId, (room.scores.get(ws.steamId) || 0) + score);
            broadcastTournament(roomId);
            break;
          }
        }
      }
    } catch (err) {
      console.error('WebSocket message error:', err.message);
    }
  });

  ws.on('close', () => {
    if (!ws.steamId) return;
    userConnections.delete(ws.steamId);
    for (const [roomId, room] of tournaments) {
      if (room.players.has(ws.steamId)) {
        room.players.delete(ws.steamId);
        room.scores.delete(ws.steamId);
        broadcastTournament(roomId);
      }
    }
  });
});

function broadcastTournament(roomId) {
  const room = tournaments.get(roomId);
  if (!room) return;
  const leaderboard = Array.from(room.scores.entries()).map(([steamId, score]) => ({ steamId, score })).sort((a, b) => b.score - a.score);
  const message = JSON.stringify({
    type: 'tournament_update',
    roomId,
    leaderboard,
    prizePool: room.prizePool,
    timeLeft: Math.max(0, room.endTime - Date.now()),
    playerCount: room.players.size
  });
  room.players.forEach(client => {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  });
}

setInterval(async () => {
  const now = Date.now();
  for (const [roomId, room] of tournaments) {
    if (now < room.endTime || room.players.size === 0) continue;
    const leaderboard = Array.from(room.scores.entries()).map(([steamId, score]) => ({ steamId, score })).sort((a, b) => b.score - a.score);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tournamentResult = await client.query(`
        INSERT INTO tournaments (name, prize_pool, started_at, ended_at)
        VALUES ($1, $2, to_timestamp($3), NOW())
        RETURNING id
      `, [roomId, room.prizePool, Math.floor(room.startTime / 1000)]);
      const tournamentId = tournamentResult.rows[0].id;
      const prizeShares = [0.5, 0.3, 0.2];
      const winners = [];
      for (let i = 0; i < leaderboard.length; i++) {
        const participant = leaderboard[i];
        const prize = i < 3 ? Math.floor(room.prizePool * prizeShares[i]) : 0;
        if (prize > 0) {
          await client.query('UPDATE players SET balance = balance + $1 WHERE steam_id = $2', [prize, participant.steamId]);
          await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [participant.steamId, prize, 'tournament_win']);
          winners.push({ steamId: participant.steamId, score: participant.score, rank: i + 1, prize });
        }
        await client.query(`
          INSERT INTO tournament_participants (tournament_id, steam_id, score, rank, prize_earned)
          VALUES ($1, $2, $3, $4, $5)
        `, [tournamentId, participant.steamId, participant.score, i + 1, prize]);
      }
      await client.query('COMMIT');
      const endMessage = JSON.stringify({ type: 'tournament_end', roomId, winners, prizePool: room.prizePool });
      room.players.forEach(clientWs => {
        if (clientWs.readyState === WebSocket.OPEN) clientWs.send(endMessage);
      });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Tournament close failed:', err.message);
    } finally {
      client.release();
      tournaments.delete(roomId);
    }
  }
}, 10000);

app.get('/health', async (req, res) => {
  try {
    await query('SELECT 1');
    res.json({ status: 'ok', db: 'connected', tournaments: tournaments.size, websocket_clients: wss.clients.size });
  } catch {
    res.status(503).json({ status: 'degraded', db: 'disconnected', tournaments: tournaments.size, websocket_clients: wss.clients.size });
  }
});

app.get('/', (req, res) => {
  res.json({ message: 'Illicit API Server', db: dbConnected ? 'connected' : 'unknown' });
});

async function start() {
  try {
    await ensureSessionTable();
    await query('SELECT 1');
    dbConnected = true;
    console.log('Database connected successfully');
  } catch (err) {
    dbConnected = false;
    console.error('Database startup check failed:', err.message);
  }
  server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
}

start();
