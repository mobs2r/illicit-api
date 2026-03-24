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
  'https://www.crab.quest',
  'https://resupply.locker',
  'https://vandambash.com',
  'https://vandamebash.com',
  'https://mmm.page'
];

app.use(cors({
  origin: function(origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedDomains.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      console.log(`Blocked request from: ${origin}`);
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

if (!API_SECRET || !DATABASE_URL) {
  console.error('FATAL: Missing required environment variables');
  process.exit(1);
}

if (!STEAM_API_KEY) {
  console.warn('WARNING: STEAM_API_KEY is not set — Steam authentication routes will be unavailable');
}

console.log('Environment variables loaded');

app.use(session({
  secret: SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { 
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

app.use(passport.initialize());
app.use(passport.session());

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

pool.connect((err, client, release) => {
  if (err) {
    console.error('Database connection failed:', err.stack);
  } else {
    console.log('✅ Connected to Supabase database');
    release();
  }
});

function isGameServerRequest(req) {
  const key = req.headers['x-api-key'];
  return key && key === API_SECRET;
}

function isWebsiteRequest(req) {
  const origin = req.headers.origin;
  return origin && allowedDomains.includes(origin);
}

async function isAdmin(steamId) {
  const result = await pool.query(
    'SELECT id FROM admins WHERE steam_id = $1',
    [steamId]
  );
  return result.rows.length > 0;
}

app.get('/api/public/balance/:steamId', async (req, res) => {
  if (!isWebsiteRequest(req)) {
    return res.status(403).json({ error: 'Access denied' });
  }
  
  try {
    const steamId = req.params.steamId;
    const result = await pool.query(
      'SELECT balance, username FROM players WHERE steam_id = $1',
      [steamId]
    );
    
    if (result.rows.length === 0) {
      return res.json({ balance: 0, username: null });
    }
    
    res.json({
      balance: parseFloat(result.rows[0].balance),
      username: result.rows[0].username
    });
  } catch (error) {
    console.error('Balance fetch error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.get('/api/public/leaderboard', async (req, res) => {
  if (!isWebsiteRequest(req)) {
    return res.status(403).json({ error: 'Access denied' });
  }
  
  try {
    const result = await pool.query(`
      SELECT p.steam_id, p.username, p.balance 
      FROM players p
      LEFT JOIN hidden_players h ON p.steam_id = h.steam_id
      WHERE h.steam_id IS NULL
      ORDER BY p.balance DESC 
      LIMIT 100
    `);
    
    res.json(result.rows.map(row => ({
      steam_id: row.steam_id,
      username: row.username || 'Anonymous',
      balance: parseFloat(row.balance)
    })));
  } catch (error) {
    console.error('Leaderboard error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.get('/api/public/search/:query', async (req, res) => {
  if (!isWebsiteRequest(req)) {
    return res.status(403).json({ error: 'Access denied' });
  }
  
  try {
    const query = `%${req.params.query}%`;
    const result = await pool.query(`
      SELECT p.steam_id, p.username, p.balance 
      FROM players p
      LEFT JOIN hidden_players h ON p.steam_id = h.steam_id
      WHERE (p.username ILIKE $1 OR p.steam_id ILIKE $1)
      AND h.steam_id IS NULL
      ORDER BY p.balance DESC 
      LIMIT 20
    `, [query]);
    
    res.json(result.rows.map(row => ({
      steam_id: row.steam_id,
      username: row.username || 'Anonymous',
      balance: parseFloat(row.balance)
    })));
  } catch (error) {
    console.error('Search error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.get('/api/private/balance/:steamId', async (req, res) => {
  if (!isGameServerRequest(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  
  try {
    let result = await pool.query(
      'SELECT balance FROM players WHERE steam_id = $1',
      [req.params.steamId]
    );
    
    if (result.rows.length === 0) {
      await pool.query(
        'INSERT INTO players (steam_id, balance) VALUES ($1, 0)',
        [req.params.steamId]
      );
      result = await pool.query(
        'SELECT balance FROM players WHERE steam_id = $1',
        [req.params.steamId]
      );
    }
    
    res.json({ 
      success: true, 
      balance: parseFloat(result.rows[0].balance) 
    });
  } catch (error) {
    console.error('Private balance error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/private/deduct', async (req, res) => {
  if (!isGameServerRequest(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  
  const { steam_id, amount, reason, game_server, username } = req.body;
  
  if (!steam_id || !amount || amount <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid request' });
  }
  
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    const playerExists = await client.query(
      'SELECT steam_id FROM players WHERE steam_id = $1',
      [steam_id]
    );
    
    if (playerExists.rows.length === 0) {
      await client.query(
        'INSERT INTO players (steam_id, username, balance) VALUES ($1, $2, 0)',
        [steam_id, username || null]
      );
    } else if (username) {
      await client.query(
        'UPDATE players SET username = $1 WHERE steam_id = $2',
        [username, steam_id]
      );
    }
    
    const balanceResult = await client.query(
      'SELECT balance FROM players WHERE steam_id = $1',
      [steam_id]
    );
    
    const currentBalance = parseFloat(balanceResult.rows[0].balance);
    
    if (currentBalance < amount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ 
        success: false, 
        error: 'Insufficient funds',
        balance: currentBalance
      });
    }
    
    const update = await client.query(
      'UPDATE players SET balance = balance - $1 WHERE steam_id = $2 RETURNING balance',
      [amount, steam_id]
    );
    
    await client.query(
      `INSERT INTO transactions (steam_id, amount, reason, game_server) 
       VALUES ($1, $2, $3, $4)`,
      [steam_id, -amount, reason, game_server]
    );
    
    await client.query('COMMIT');
    
    res.json({ 
      success: true, 
      new_balance: parseFloat(update.rows[0].balance)
    });
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Deduct error:', error);
    res.status(500).json({ success: false, error: 'Transaction failed' });
  } finally {
    client.release();
  }
});

app.post('/api/private/add', async (req, res) => {
  if (!isGameServerRequest(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  
  const { steam_id, amount, reason, game_server, username } = req.body;
  
  if (!steam_id || !amount || amount <= 0) {
    return res.status(400).json({ success: false, error: 'Invalid request' });
  }
  
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    const playerExists = await client.query(
      'SELECT steam_id FROM players WHERE steam_id = $1',
      [steam_id]
    );
    
    if (playerExists.rows.length === 0) {
      await client.query(
        'INSERT INTO players (steam_id, username, balance) VALUES ($1, $2, 0)',
        [steam_id, username || null]
      );
    } else if (username) {
      await client.query(
        'UPDATE players SET username = $1 WHERE steam_id = $2',
        [username, steam_id]
      );
    }
    
    const update = await client.query(
      'UPDATE players SET balance = balance + $1 WHERE steam_id = $2 RETURNING balance',
      [amount, steam_id]
    );
    
    await client.query(
      `INSERT INTO transactions (steam_id, amount, reason, game_server) 
       VALUES ($1, $2, $3, $4)`,
      [steam_id, amount, reason, game_server]
    );
    
    await client.query('COMMIT');
    
    res.json({ 
      success: true, 
      new_balance: parseFloat(update.rows[0].balance)
    });
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Add error:', error);
    res.status(500).json({ success: false, error: 'Transaction failed' });
  } finally {
    client.release();
  }
});

app.post('/api/private/hide-player', async (req, res) => {
  if (!isGameServerRequest(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  
  const { steam_id, reason } = req.body;
  
  if (!steam_id) {
    return res.status(400).json({ success: false, error: 'steam_id required' });
  }
  
  try {
    await pool.query(
      `INSERT INTO hidden_players (steam_id, reason)
       VALUES ($1, $2)
       ON CONFLICT (steam_id) DO UPDATE
       SET reason = EXCLUDED.reason, hidden_at = NOW()`,
      [steam_id, reason || null]
    );
    
    res.json({ success: true, message: 'Player hidden from leaderboard' });
  } catch (error) {
    console.error('Hide player error:', error);
    res.status(500).json({ success: false, error: 'Database error' });
  }
});

app.post('/api/private/unhide-player', async (req, res) => {
  if (!isGameServerRequest(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  
  const { steam_id } = req.body;
  
  if (!steam_id) {
    return res.status(400).json({ success: false, error: 'steam_id required' });
  }
  
  try {
    await pool.query(
      'DELETE FROM hidden_players WHERE steam_id = $1',
      [steam_id]
    );
    
    res.json({ success: true, message: 'Player unhidden' });
  } catch (error) {
    console.error('Unhide player error:', error);
    res.status(500).json({ success: false, error: 'Database error' });
  }
});

app.post('/api/public/link-cbox', async (req, res) => {
  if (!isWebsiteRequest(req)) {
    return res.status(403).json({ error: 'Access denied' });
  }
  
  const token = req.headers.authorization?.split(' ')[1] || req.query.token;
  const { cbox_username, cbox_user_id } = req.body;
  
  if (!token || !cbox_username || !cbox_user_id) {
    return res.status(400).json({ error: 'Missing required fields' });
  }
  
  try {
    const session = await pool.query(
      `SELECT steam_id FROM web_sessions 
       WHERE token = $1 AND created_at > NOW() - INTERVAL '7 days'`,
      [token]
    );
    
    if (session.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    
    const steamId = session.rows[0].steam_id;
    
    await pool.query(
      `INSERT INTO cbox_accounts (steam_id, cbox_username, cbox_user_id, verified)
       VALUES ($1, $2, $3, TRUE)
       ON CONFLICT (steam_id) DO UPDATE
       SET cbox_username = EXCLUDED.cbox_username, 
           cbox_user_id = EXCLUDED.cbox_user_id,
           linked_at = NOW()`,
      [steamId, cbox_username, cbox_user_id]
    );
    
    res.json({ success: true, message: 'cbox.ws account linked' });
  } catch (error) {
    console.error('Link cbox error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.get('/api/public/cbox-account/:steamId', async (req, res) => {
  if (!isWebsiteRequest(req)) {
    return res.status(403).json({ error: 'Access denied' });
  }
  
  try {
    const result = await pool.query(
      'SELECT cbox_username, cbox_user_id, linked_at FROM cbox_accounts WHERE steam_id = $1',
      [req.params.steamId]
    );
    
    if (result.rows.length === 0) {
      return res.json({ linked: false });
    }
    
    res.json({
      linked: true,
      cbox_username: result.rows[0].cbox_username,
      cbox_user_id: result.rows[0].cbox_user_id,
      linked_at: result.rows[0].linked_at
    });
  } catch (error) {
    console.error('Get cbox account error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

if (STEAM_API_KEY) {
  passport.use(new SteamStrategy({
    returnURL: STEAM_CALLBACK_URL,
    realm: STEAM_REALM,
    apiKey: STEAM_API_KEY
  }, (identifier, profile, done) => {
    const steamId = identifier.split('/').pop();
    return done(null, { 
      steamId: steamId,
      username: profile.displayName,
      avatar: profile._json.avatarfull
    });
  }));

  app.get('/auth/steam', passport.authenticate('steam'));

  app.get('/auth/steam/callback', 
    passport.authenticate('steam', { failureRedirect: '/' }),
    async (req, res) => {
      try {
        const { steamId, username } = req.user;
        const token = crypto.randomBytes(48).toString('hex');
        
        await pool.query(`
          INSERT INTO players (steam_id, username)
          VALUES ($1, $2)
          ON CONFLICT (steam_id) DO UPDATE
          SET username = EXCLUDED.username
        `, [steamId, username]);
        
        await pool.query(`
          INSERT INTO web_sessions (steam_id, token, created_at)
          VALUES ($1, $2, NOW())
          ON CONFLICT (steam_id) DO UPDATE
          SET token = $2, created_at = NOW()
        `, [steamId, token]);
        
        res.redirect(`${FRONTEND_URL}?token=${token}`);
        
      } catch (error) {
      console.error('Steam callback error:', error);
      res.redirect('/?error=login_failed');
    }
  }
  );
} else {
  app.get('/auth/steam', (req, res) => {
    res.status(503).json({ error: 'Steam authentication is not configured' });
  });
  app.get('/auth/steam/callback', (req, res) => {
    res.status(503).json({ error: 'Steam authentication is not configured' });
  });
}

app.get('/api/me', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1] || req.query.token;
  
  if (!token) {
    return res.status(401).json({ error: 'No token provided' });
  }
  
  try {
    const session = await pool.query(
      `SELECT steam_id FROM web_sessions 
       WHERE token = $1 AND created_at > NOW() - INTERVAL '7 days'`,
      [token]
    );
    
    if (session.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    
    const steamId = session.rows[0].steam_id;
    const player = await pool.query(
      'SELECT username, balance FROM players WHERE steam_id = $1',
      [steamId]
    );
    
    const admin = await isAdmin(steamId);
    
    res.json({
      success: true,
      steamId: steamId,
      username: player.rows[0]?.username || 'Steam User',
      balance: parseFloat(player.rows[0]?.balance || 0),
      isAdmin: admin
    });
    
  } catch (error) {
    console.error('API me error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/logout', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) {
    await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  }
  res.json({ success: true });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n========================================`);
  console.log(`🦀 CrabCoin API Server Running`);
  console.log(`========================================`);
  console.log(`Port: ${PORT}`);
  console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(`========================================\n`);
});