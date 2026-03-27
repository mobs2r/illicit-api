const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');

const app = express();

// ============================================================
// ENVIRONMENT VARIABLES
// ============================================================
const {
  API_SECRET,
  DATABASE_URL,
  SESSION_SECRET,
  STEAM_API_KEY,
  STEAM_CALLBACK_URL,
  STEAM_REALM,
  FRONTEND_URL,
  PORT = 3000
} = process.env;

console.log('=== CONFIGURATION ===');
console.log('FRONTEND_URL:', FRONTEND_URL);
console.log('STEAM_API_KEY:', STEAM_API_KEY ? '✓ Present' : '✗ Missing');
console.log('DATABASE_URL:', DATABASE_URL ? '✓ Set' : '✗ Missing');
console.log('====================');

// ============================================================
// CORS - Allow all origins for now (will restrict later)
// ============================================================
app.use(cors({
  origin: true,  // Allow all origins for debugging
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'Accept']
}));

app.use(express.json());

// ============================================================
// Session Configuration
// ============================================================
app.use(session({
  secret: SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { 
    secure: false,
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
  console.log('✓ Steam profile received:', { steamId, name: profile.displayName });
  return done(null, { 
    steamId: steamId,
    username: profile.displayName,
    avatar: profile._json.avatarfull
  });
}));

// ============================================================
// Database Connection - WITH PROPER ERROR HANDLING
// ============================================================
if (!DATABASE_URL) {
  console.error('❌ DATABASE_URL environment variable is not set!');
  process.exit(1);
}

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

// Test database connection
async function testDatabaseConnection() {
  try {
    const client = await pool.connect();
    console.log('✅ Database connected successfully');
    client.release();
    return true;
  } catch (err) {
    console.error('❌ Database connection failed:', err.message);
    console.error('   Please check your DATABASE_URL environment variable');
    console.error('   Format: postgresql://username:password@host:6543/database');
    return false;
  }
}

// ============================================================
// Helper Functions
// ============================================================
async function getUserFromToken(token) {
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

// ============================================================
// Create Tables if They Don't Exist
// ============================================================
async function initializeDatabase() {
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

// ============================================================
// Steam Auth Routes
// ============================================================
app.get('/auth/steam', passport.authenticate('steam'));

app.get('/auth/steam/callback', 
  passport.authenticate('steam', { failureRedirect: `${FRONTEND_URL || '/'}?error=auth_failed` }),
  async (req, res) => {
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

// ============================================================
// User API
// ============================================================
app.get('/api/me', async (req, res) => {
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

// ============================================================
// Public API
// ============================================================
app.get('/api/public/leaderboard', async (req, res) => {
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
    res.status(500).json({ error: 'Database error' });
  }
});

app.get('/api/public/b1count/:steamId', async (req, res) => {
  const steamId = req.params.steamId;
  if (!steamId) return res.status(400).json({ error: 'Missing steamId' });

  try {
    const cachedResult = await pool.query(
      'SELECT b1_count FROM players WHERE steam_id = $1',
      [steamId]
    );
    
    const cachedCount = cachedResult.rows[0]?.b1_count || 0;
    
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
    
    await pool.query(`
      UPDATE players 
      SET b1_count = $1, b1_last_synced = NOW()
      WHERE steam_id = $2
    `, [count, steamId]);
    
    res.json({ count: count, steamId: steamId, cached: false });
    
  } catch (err) {
    console.error(`Error fetching B1 count:`, err.message);
    res.status(500).json({ error: 'Failed to fetch inventory', count: 0 });
  }
});

// ============================================================
// Game Routes
// ============================================================
app.post('/api/game/send', async (req, res) => {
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

// ============================================================
// Health & Info
// ============================================================
app.get('/health', async (req, res) => {
  let dbStatus = 'unknown';
  try {
    await pool.query('SELECT 1');
    dbStatus = 'connected';
  } catch (err) {
    dbStatus = 'disconnected: ' + err.message;
  }
  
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

// ============================================================
// Start Server
// ============================================================
async function start() {
  const dbOk = await testDatabaseConnection();
  if (dbOk) {
    await initializeDatabase();
  } else {
    console.error('❌ Cannot start server without database connection');
    process.exit(1);
  }
  
  app.listen(PORT, () => {
    console.log(`✓ Server running on port ${PORT}`);
    console.log(`✓ Frontend URL: ${FRONTEND_URL}`);
    console.log(`✓ Health check: http://localhost:${PORT}/health`);
  });
}

start().catch(console.error);
