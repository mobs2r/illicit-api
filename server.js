const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');

const app = express();

// ---------- CORS ----------
const allowedDomains = [
  'https://illicit.page',
  'https://crab.quest',
  'https://mmm.page',
  'http://localhost:3000',
  'http://localhost:5500'
];
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    const allowed = allowedDomains.includes(origin) || origin.includes('localhost');
    allowed ? callback(null, true) : callback(new Error('CORS denied'));
  },
  credentials: true
}));
app.use(express.json());

// ---------- Env vars ----------
const {
  DATABASE_URL,
  SESSION_SECRET,
  STEAM_API_KEY,
  STEAM_CALLBACK_URL,
  STEAM_REALM,
  FRONTEND_URL,
  API_SECRET
} = process.env;

// ---------- Database (Supabase IPv4 pooler) ----------
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: false,
  max: 20
});
pool.on('error', err => console.error('DB error:', err));

// ---------- Session & Passport ----------
app.use(session({
  secret: SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { secure: process.env.NODE_ENV === 'production', maxAge: 7*24*60*60*1000 }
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
  done(null, { steamId, username: profile.displayName, avatar: profile._json.avatarfull });
}));

// ---------- Helper functions ----------
function isWebRequest(req) {
  const origin = req.headers.origin;
  return origin && allowedDomains.includes(origin);
}

// Update balance with B1 multiplier for rewards (positive amounts only)
async function addWithMultiplier(steamId, baseAmount, reason, gameServer = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const user = await client.query(
      'SELECT balance, b1_count FROM players WHERE steam_id = $1 FOR UPDATE',
      [steamId]
    );
    if (user.rows.length === 0) {
      await client.query(
        'INSERT INTO players (steam_id) VALUES ($1)',
        [steamId]
      );
      user.rows.push({ balance: 0, b1_count: 0 });
    }
    const b1Count = user.rows[0].b1_count;
    // multiplier = 1 + (b1_count / 1000), capped at 2.0
    const multiplier = Math.min(1 + b1Count / 1000, 2.0);
    const finalAmount = baseAmount * multiplier;
    const newBalance = user.rows[0].balance + finalAmount;
    await client.query(
      'UPDATE players SET balance = $1 WHERE steam_id = $2',
      [newBalance, steamId]
    );
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason, game_server) VALUES ($1, $2, $3, $4)',
      [steamId, finalAmount, reason, gameServer]
    );
    await client.query('COMMIT');
    return { newBalance, multiplier, finalAmount };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function deductBalance(steamId, amount, reason, gameServer = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const user = await client.query(
      'SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE',
      [steamId]
    );
    if (user.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steamId]);
      user.rows.push({ balance: 0 });
    }
    const newBalance = user.rows[0].balance - amount;
    if (newBalance < 0) throw new Error('Insufficient balance');
    await client.query(
      'UPDATE players SET balance = $1 WHERE steam_id = $2',
      [newBalance, steamId]
    );
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason, game_server) VALUES ($1, $2, $3, $4)',
      [steamId, -amount, reason, gameServer]
    );
    await client.query('COMMIT');
    return newBalance;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function getUserFromToken(token) {
  const res = await pool.query(
    'SELECT steam_id FROM web_sessions WHERE token = $1 AND created_at > NOW() - INTERVAL \'7 days\'',
    [token]
  );
  return res.rows[0]?.steam_id;
}

// ---------- Steam Auth ----------
app.get('/auth/steam', passport.authenticate('steam'));

app.get('/auth/steam/callback',
  passport.authenticate('steam', { failureRedirect: `${FRONTEND_URL}/?error=auth_failed` }),
  async (req, res) => {
    const { steamId, username } = req.user;
    const token = crypto.randomBytes(48).toString('hex');
    try {
      await pool.query(
        'INSERT INTO players (steam_id, username) VALUES ($1, $2) ON CONFLICT (steam_id) DO UPDATE SET username = EXCLUDED.username',
        [steamId, username]
      );
      await pool.query(
        'INSERT INTO web_sessions (token, steam_id, created_at) VALUES ($1, $2, NOW()) ON CONFLICT (steam_id) DO UPDATE SET token = $1, created_at = NOW()',
        [token, steamId]
      );
      res.redirect(`${FRONTEND_URL}/?token=${token}`);
    } catch (err) {
      console.error(err);
      res.redirect(`${FRONTEND_URL}/?error=login_failed`);
    }
  }
);

// ---------- Public API ----------
app.get('/api/me', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1] || req.query.token;
  if (!token) return res.status(401).json({ error: 'No token' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  const player = await pool.query(
    'SELECT username, balance, is_admin, hide_from_leaderboard, public_profile FROM players WHERE steam_id = $1',
    [steamId]
  );
  res.json({
    steamId,
    username: player.rows[0]?.username || 'Steam User',
    balance: parseFloat(player.rows[0]?.balance || 0),
    isAdmin: !!player.rows[0]?.is_admin,
    hideFromLeaderboard: !!player.rows[0]?.hide_from_leaderboard,
    publicProfile: !!player.rows[0]?.public_profile
  });
});

app.post('/api/logout', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  res.json({ success: true });
});

app.get('/api/public/leaderboard', async (req, res) => {
  if (!isWebRequest(req)) return res.status(403).json({ error: 'Access denied' });
  const players = await pool.query(`
    SELECT steam_id, username, balance, b1_count
    FROM players
    WHERE hide_from_leaderboard = false
    ORDER BY balance DESC
    LIMIT 100
  `);
  res.json(players.rows.map(p => ({
    steam_id: p.steam_id,
    username: p.username || 'Anonymous',
    balance: parseFloat(p.balance),
    b1_count: p.b1_count
  })));
});

app.get('/api/public/b1count/:steamId', async (req, res) => {
  if (!isWebRequest(req)) return res.status(403).json({ error: 'Access denied' });
  const steamId = req.params.steamId;
  try {
    // First, check cached value
    let player = await pool.query(
      'SELECT b1_count, b1_last_synced FROM players WHERE steam_id = $1',
      [steamId]
    );
    const now = new Date();
    const cacheOk = player.rows[0]?.b1_last_synced &&
      (now - player.rows[0].b1_last_synced) < 24 * 60 * 60 * 1000; // 1 day cache

    if (cacheOk) {
      return res.json({ count: player.rows[0].b1_count });
    }

    // Fetch fresh inventory from Steam
    const invRes = await fetch(`https://steamcommunity.com/inventory/${steamId}/245070/1/?l=english&count=5000`);
    if (!invRes.ok) {
      return res.json({ count: player.rows[0]?.b1_count || 0, error: 'Inventory unavailable' });
    }
    const invData = await invRes.json();
    let count = 0;
    if (invData.success && invData.assets) {
      count = invData.assets.filter(asset => asset.market_hash_name === ':B1:').length;
    }
    await pool.query(
      'UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2',
      [count, steamId]
    );
    res.json({ count });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch B1 count...' });
  }
});

// ---------- Game Routes (with token) ----------
app.post('/api/game/add', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  const { amount, reason } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });
  try {
    const result = await addWithMultiplier(steamId, amount, reason || 'game_reward', 'web');
    res.json({ success: true, new_balance: result.newBalance, multiplier: result.multiplier });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to add balance' });
  }
});

app.post('/api/game/deduct', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  const { amount, reason } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });
  try {
    const newBalance = await deductBalance(steamId, amount, reason || 'game_deduct', 'web');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    if (err.message === 'Insufficient balance') {
      return res.status(400).json({ error: 'Insufficient balance' });
    }
    res.status(500).json({ error: 'Failed to deduct balance' });
  }
});

// ---------- Admin Routes (API key) ----------
function requireApiKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== process.env.API_SECRET) return res.status(401).json({ error: 'Invalid API key' });
  next();
}

app.post('/api/private/add', requireApiKey, async (req, res) => {
  const { steam_id, amount, reason, game_server } = req.body;
  if (!steam_id || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid' });
  try {
    const result = await addWithMultiplier(steam_id, amount, reason || 'admin_add', game_server);
    res.json({ success: true, new_balance: result.newBalance, multiplier: result.multiplier });
  } catch (err) {
    res.status(500).json({ error: 'Failed' });
  }
});

app.post('/api/private/deduct', requireApiKey, async (req, res) => {
  const { steam_id, amount, reason, game_server } = req.body;
  if (!steam_id || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid' });
  try {
    const newBalance = await deductBalance(steam_id, amount, reason || 'admin_deduct', game_server);
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: 'Insufficient balance' });
    res.status(500).json({ error: 'Failed' });
  }
});

app.post('/api/private/update-b1', requireApiKey, async (req, res) => {
  const { steam_id } = req.body;
  if (!steam_id) return res.status(400).json({ error: 'Missing steam_id' });
  try {
    const invRes = await fetch(`https://steamcommunity.com/inventory/${steam_id}/245070/1/?l=english&count=5000`);
    if (!invRes.ok) throw new Error('Inventory fetch failed');
    const invData = await invRes.json();
    let count = 0;
    if (invData.success && invData.assets) {
      count = invData.assets.filter(asset => asset.market_hash_name === ':B1:').length;
    }
    await pool.query(
      'UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2',
      [count, steam_id]
    );
    res.json({ success: true, count });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- Health & Test ----------
app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/', (req, res) => res.json({ message: 'CrabCoin API' }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server on port ${PORT}`));
