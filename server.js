const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');

const app = express();

// CORS - Allow your frontend
app.use(cors({
  origin: ['https://illicit.page', 'https://www.illicit.page', 'https://crab.quest', 'http://localhost:3000', 'http://localhost:5500'],
  credentials: true
}));

app.use(express.json());

// Environment variables
const {
  DATABASE_URL,
  STEAM_API_KEY,
  STEAM_CALLBACK_URL,
  STEAM_REALM,
  FRONTEND_URL = 'https://illicit.page',
  SESSION_SECRET,
  PORT = 3000
} = process.env;

console.log('=== CONFIGURATION ===');
console.log('FRONTEND_URL:', FRONTEND_URL);
console.log('STEAM_API_KEY:', STEAM_API_KEY ? '✓ Present' : '✗ Missing');
console.log('DATABASE_URL:', DATABASE_URL ? '✓ Set' : '✗ Missing');
console.log('====================');

// Database connection
let dbConnected = false;
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
  console.error('Database error:', err.message);
});

// Test connection
pool.connect((err, client, release) => {
  if (err) {
    console.error('❌ Database connection failed:', err.message);
    console.error('   Please check your DATABASE_URL in Railway variables');
  } else {
    dbConnected = true;
    console.log('✅ Database connected successfully');
    release();
  }
});

// Session setup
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
  return done(null, { steamId, username: profile.displayName });
}));

// Helper functions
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

// Auth routes
app.get('/auth/steam', passport.authenticate('steam'));

app.get('/auth/steam/callback',
  passport.authenticate('steam', { failureRedirect: `${FRONTEND_URL}/?error=auth_failed` }),
  async (req, res) => {
    if (!dbConnected) {
      return res.redirect(`${FRONTEND_URL}/?error=database_not_connected`);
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
      res.redirect(`${FRONTEND_URL}/?error=login_failed`);
    }
  }
);

// API routes
app.get('/api/me', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1] || req.query.token;
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    const player = await pool.query('SELECT username, balance FROM players WHERE steam_id = $1', [steamId]);
    res.json({
      steamId: steamId,
      username: player.rows[0]?.username || 'Steam User',
      balance: parseFloat(player.rows[0]?.balance || 0)
    });
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/logout', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token && dbConnected) await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  res.json({ success: true });
});

app.get('/api/public/leaderboard', async (req, res) => {
  if (!dbConnected) return res.json([]);
  try {
    const result = await pool.query(`
      SELECT steam_id, username, balance, b1_count
      FROM players
      WHERE hide_from_leaderboard = false
      ORDER BY balance DESC LIMIT 100
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/public/global-stats', async (req, res) => {
  if (!dbConnected) return res.json({ total_coins: 0, total_b1: 0 });
  try {
    const result = await pool.query(`
      SELECT COALESCE(SUM(balance), 0) as total_coins, COALESCE(SUM(b1_count), 0) as total_b1
      FROM players WHERE hide_from_leaderboard = false
    `);
    res.json({ total_coins: parseFloat(result.rows[0].total_coins), total_b1: parseInt(result.rows[0].total_b1) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/public/b1count/:steamId', async (req, res) => {
  const steamId = req.params.steamId;
  if (!dbConnected) return res.json({ count: 0, steamId: steamId });
  try {
    const result = await pool.query('SELECT b1_count FROM players WHERE steam_id = $1', [steamId]);
    res.json({ count: result.rows[0]?.b1_count || 0, steamId: steamId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/game/send', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const senderSteamId = await getUserFromToken(token);
  if (!senderSteamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { recipientSteamId, amount } = req.body;
  if (!recipientSteamId || !amount || amount <= 0) {
    return res.status(400).json({ error: 'Invalid recipient or amount' });
  }
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const sender = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [senderSteamId]);
    if (sender.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [senderSteamId]);
      sender.rows.push({ balance: 0 });
    }
    
    const senderNewBalance = sender.rows[0].balance - amount;
    if (senderNewBalance < 0) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [senderNewBalance, senderSteamId]);
    
    const recipient = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [recipientSteamId]);
    let recipientNewBalance;
    if (recipient.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [recipientSteamId]);
      recipientNewBalance = amount;
    } else {
      recipientNewBalance = recipient.rows[0].balance + amount;
    }
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [recipientNewBalance, recipientSteamId]);
    
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [senderSteamId, -amount, 'user_transfer']);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [recipientSteamId, amount, 'user_transfer']);
    
    await client.query('COMMIT');
    res.json({ success: true, new_balance: senderNewBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: 'Insufficient balance' });
    res.status(500).json({ error: 'Failed to send coins' });
  } finally {
    client.release();
  }
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', db: dbConnected ? 'connected' : 'disconnected', timestamp: new Date().toISOString() });
});

app.get('/', (req, res) => {
  res.json({ message: 'CrabCoin API Server', db: dbConnected ? 'connected' : 'disconnected' });
});

app.listen(PORT, () => {
  console.log(`✓ Server running on port ${PORT}`);
  console.log(`✓ Frontend: ${FRONTEND_URL}`);
  console.log(`✓ Database: ${dbConnected ? 'Connected' : 'Disconnected'}`);
});
