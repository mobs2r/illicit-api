const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');

const app = express();

const allowedDomains = [
  'https://illicit.page',
  'https://www.illicit.page',
  'https://crab.quest',
  'https://mmm.page',
  'http://localhost:3000',
  'http://localhost:5500'
];

app.use(cors({
  origin: function(origin, callback) {
    if (!origin) return callback(null, true);
    const isAllowed = allowedDomains.includes(origin) || origin.includes('localhost');
    if (isAllowed) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true
}));

app.use(express.json());

const API_SECRET = process.env.API_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
const SESSION_SECRET = process.env.SESSION_SECRET;
const STEAM_API_KEY = process.env.STEAM_API_KEY;
const STEAM_CALLBACK_URL = process.env.STEAM_CALLBACK_URL;
const STEAM_REALM = process.env.STEAM_REALM;
const FRONTEND_URL = process.env.FRONTEND_URL;
const PORT = process.env.PORT || 3000;

console.log('=== CONFIGURATION ===');
console.log('FRONTEND_URL:', FRONTEND_URL);
console.log('STEAM_API_KEY:', STEAM_API_KEY ? '✓ Present' : '✗ Missing');
console.log('DATABASE_URL:', DATABASE_URL ? DATABASE_URL.substring(0, 50) + '...' : '✗ Missing');
console.log('====================');

// Create a pool that won't crash on connection error
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  keepAlive: true,
  connectionTimeoutMillis: 10000,
  max: 20
});

pool.on('error', (err) => {
  console.error('❌ Database pool error:', err.message);
});

// Simple function to test DB without crashing
let dbConnected = false;
async function checkDB() {
  try {
    const client = await pool.connect();
    await client.query('SELECT 1');
    client.release();
    dbConnected = true;
    console.log('✅ Database connected');
  } catch (err) {
    dbConnected = false;
    console.error('❌ Database connection failed:', err.message);
    console.error('   Make sure DATABASE_URL uses port 6543 (IPv4 pooler) from Supabase');
  }
}

async function getUserFromToken(token) {
  if (!dbConnected) return null;
  try {
    const result = await pool.query(
      `SELECT steam_id FROM web_sessions 
       WHERE token = $1 AND created_at > NOW() - INTERVAL '7 days'`,
      [token]
    );
    return result.rows[0]?.steam_id;
  } catch (err) {
    console.error('getUserFromToken error:', err.message);
    return null;
  }
}

async function updateBalance(steamId, amount, reason, gameServer = null) {
  if (!dbConnected) throw new Error('Database not connected');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query(
      'SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE',
      [steamId]
    );
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steamId]);
      player.rows.push({ balance: 0 });
    }
    const newBalance = (player.rows[0]?.balance || 0) + amount;
    if (newBalance < 0) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason, game_server) VALUES ($1, $2, $3, $4)',
      [steamId, amount, reason, gameServer]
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

// Steam Auth
app.use(session({
  secret: SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { secure: false, maxAge: 7 * 24 * 60 * 60 * 1000 }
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
  console.log('✓ Steam profile received:', { steamId, name: profile.displayName });
  return done(null, { 
    steamId: steamId,
    username: profile.displayName,
    avatar: profile._json.avatarfull
  });
}));

app.get('/auth/steam', passport.authenticate('steam'));

app.get('/auth/steam/callback', 
  passport.authenticate('steam', { failureRedirect: `${FRONTEND_URL || '/'}?error=auth_failed` }),
  async (req, res) => {
    if (!dbConnected) {
      return res.redirect(`${FRONTEND_URL || '/'}?error=database_not_connected`);
    }
    try {
      const { steamId, username } = req.user;
      const token = crypto.randomBytes(48).toString('hex');
      
      await pool.query(
        'INSERT INTO players (steam_id, username) VALUES ($1, $2) ON CONFLICT (steam_id) DO UPDATE SET username = EXCLUDED.username',
        [steamId, username]
      );
      await pool.query(
        'INSERT INTO web_sessions (token, steam_id, created_at) VALUES ($1, $2, NOW()) ON CONFLICT (steam_id) DO UPDATE SET token = $1, created_at = NOW()',
        [token, steamId]
      );
      
      res.redirect(`${FRONTEND_URL}?token=${token}`);
    } catch (error) {
      console.error('Steam callback error:', error.message);
      res.redirect(`${FRONTEND_URL || '/'}?error=login_failed`);
    }
  }
);

app.get('/api/me', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const token = req.headers.authorization?.split(' ')[1] || req.query.token;
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    const player = await pool.query(
      'SELECT username, balance, is_admin FROM players WHERE steam_id = $1',
      [steamId]
    );
    
    res.json({
      steamId: steamId,
      username: player.rows[0]?.username || 'Steam User',
      balance: parseFloat(player.rows[0]?.balance || 0),
      isAdmin: !!player.rows[0]?.is_admin
    });
  } catch (err) {
    console.error('/api/me error:', err.message);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/logout', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  res.json({ success: true });
});

app.get('/api/public/leaderboard', async (req, res) => {
  if (!dbConnected) {
    return res.json([]);
  }
  try {
    const result = await pool.query(`
      SELECT steam_id, username, balance, b1_count
      FROM players
      WHERE hide_from_leaderboard = false
      ORDER BY balance DESC 
      LIMIT 100
    `);
    res.json(result.rows.map(row => ({
      steam_id: row.steam_id,
      username: row.username || 'Anonymous',
      balance: parseFloat(row.balance),
      b1_count: row.b1_count || 0
    })));
  } catch (error) {
    console.error('Leaderboard error:', error.message);
    res.status(500).json({ error: 'Database error: ' + error.message });
  }
});

app.get('/api/public/global-stats', async (req, res) => {
  if (!dbConnected) {
    return res.json({ total_coins: 0, total_b1: 0 });
  }
  try {
    const result = await pool.query(`
      SELECT 
        COALESCE(SUM(balance), 0) as total_coins,
        COALESCE(SUM(b1_count), 0) as total_b1
      FROM players
      WHERE hide_from_leaderboard = false
    `);
    res.json({
      total_coins: parseFloat(result.rows[0].total_coins),
      total_b1: parseInt(result.rows[0].total_b1)
    });
  } catch (error) {
    console.error('Global stats error:', error.message);
    res.status(500).json({ error: 'Database error: ' + error.message });
  }
});

app.get('/api/public/b1count/:steamId', async (req, res) => {
  const steamId = req.params.steamId;
  if (!steamId) return res.status(400).json({ error: 'Missing steamId' });

  try {
    let cachedCount = 0;
    if (dbConnected) {
      const cachedResult = await pool.query(
        'SELECT b1_count FROM players WHERE steam_id = $1',
        [steamId]
      );
      cachedCount = cachedResult.rows[0]?.b1_count || 0;
    }
    
    if (!STEAM_API_KEY) {
      return res.json({ count: cachedCount, steamId: steamId, cached: true });
    }
    
    const apiUrl = `https://api.steampowered.com/IEconService/GetInventory/v1/?key=${STEAM_API_KEY}&steamid=${steamId}&appid=753&contextid=6&l=english&count=5000`;
    const response = await fetch(apiUrl);
    
    if (!response.ok) {
      return res.json({ count: cachedCount, steamId: steamId, cached: true });
    }
    
    const data = await response.json();
    let count = 0;
    
    if (data.result && data.result.success && data.result.assets) {
      count = data.result.assets.filter(asset => asset.market_hash_name === ':B1:').length;
    }
    
    if (dbConnected) {
      await pool.query(`
        UPDATE players 
        SET b1_count = $1, b1_last_synced = NOW()
        WHERE steam_id = $2
      `, [count, steamId]);
    }
    
    res.json({ count: count, steamId: steamId, cached: false });
    
  } catch (err) {
    console.error(`Error fetching B1 count:`, err.message);
    res.status(500).json({ error: 'Failed to fetch inventory', count: 0 });
  }
});

app.post('/api/game/send', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });
  
  const senderSteamId = await getUserFromToken(token);
  if (!senderSteamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { recipientSteamId, amount } = req.body;
  if (!recipientSteamId || !amount || amount <= 0) {
    return res.status(400).json({ error: 'Invalid recipient or amount' });
  }
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const sender = await client.query(
      'SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE',
      [senderSteamId]
    );
    if (sender.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [senderSteamId]);
      sender.rows.push({ balance: 0 });
    }
    
    const senderNewBalance = sender.rows[0].balance - amount;
    if (senderNewBalance < 0) throw new Error('Insufficient balance');
    
    await client.query(
      'UPDATE players SET balance = $1 WHERE steam_id = $2',
      [senderNewBalance, senderSteamId]
    );
    
    const recipient = await client.query(
      'SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE',
      [recipientSteamId]
    );
    
    let recipientNewBalance;
    if (recipient.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [recipientSteamId]);
      recipientNewBalance = amount;
    } else {
      recipientNewBalance = recipient.rows[0].balance + amount;
    }
    
    await client.query(
      'UPDATE players SET balance = $1 WHERE steam_id = $2',
      [recipientNewBalance, recipientSteamId]
    );
    
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
      [senderSteamId, -amount, 'user_transfer']
    );
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
      [recipientSteamId, amount, 'user_transfer']
    );
    
    await client.query('COMMIT');
    res.json({ success: true, new_balance: senderNewBalance });
    
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Send error:', err.message);
    if (err.message === 'Insufficient balance') {
      return res.status(400).json({ error: 'Insufficient balance' });
    }
    res.status(500).json({ error: 'Failed to send coins: ' + err.message });
  } finally {
    client.release();
  }
});

app.get('/health', async (req, res) => {
  let dbStatus = dbConnected ? 'connected' : 'disconnected';
  res.json({ 
    status: 'ok', 
    db: dbStatus,
    timestamp: new Date().toISOString() 
  });
});

app.get('/', (req, res) => {
  res.json({ 
    message: 'CrabCoin API Server',
    version: '2.0.0',
    status: 'running',
    db: dbConnected ? 'connected' : 'disconnected',
    endpoints: {
      auth: '/auth/steam',
      health: '/health',
      leaderboard: '/api/public/leaderboard',
      globalStats: '/api/public/global-stats',
      b1count: '/api/public/b1count/:steamId',
      me: '/api/me',
      send: '/api/game/send'
    }
  });
});

async function initializeDatabase() {
  if (!dbConnected) return;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS players (
        steam_id TEXT PRIMARY KEY,
        username TEXT,
        balance NUMERIC(12,2) NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        b1_count INT NOT NULL DEFAULT 0,
        b1_last_synced TIMESTAMPTZ,
        is_admin BOOLEAN NOT NULL DEFAULT FALSE,
        hide_from_leaderboard BOOLEAN NOT NULL DEFAULT FALSE
      );
      
      CREATE TABLE IF NOT EXISTS web_sessions (
        token TEXT PRIMARY KEY,
        steam_id TEXT NOT NULL UNIQUE REFERENCES players(steam_id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      
      CREATE TABLE IF NOT EXISTS transactions (
        id BIGSERIAL PRIMARY KEY,
        steam_id TEXT NOT NULL REFERENCES players(steam_id) ON DELETE CASCADE,
        amount NUMERIC(12,2) NOT NULL,
        reason TEXT,
        game_server TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      
      CREATE INDEX IF NOT EXISTS idx_players_balance ON players(balance DESC);
      CREATE INDEX IF NOT EXISTS idx_players_b1_count ON players(b1_count DESC);
      CREATE INDEX IF NOT EXISTS idx_web_sessions_token ON web_sessions(token);
      CREATE INDEX IF NOT EXISTS idx_transactions_steam_id ON transactions(steam_id);
    `);
    console.log('✅ Database tables verified');
  } catch (err) {
    console.error('❌ Database initialization error:', err.message);
  }
}

async function start() {
  await checkDB();
  await initializeDatabase();
  
  app.listen(PORT, () => {
    console.log(`✓ Server running on port ${PORT}`);
    console.log(`✓ Frontend URL: ${FRONTEND_URL}`);
    console.log(`✓ Database: ${dbConnected ? 'Connected' : 'Disconnected'}`);
    console.log(`✓ Health check: http://localhost:${PORT}/health`);
  });
}

start().catch(console.error);
