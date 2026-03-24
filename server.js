const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');

const app = express();

// ============================================================
// CORS CONFIGURATION
// ============================================================
const allowedDomains = [
  'https://illicit.page',
  'https://www.illicit.page',
  'https://crab.quest',
  'https://www.crab.quest',
  'https://resupply.locker',
  'https://vandambash.com',
  'https://vandamebash.com',
  'https://mmm.page',
  'http://localhost:3000',
  'http://localhost:5500'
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

// ============================================================
// ENVIRONMENT VARIABLES
// ============================================================
const API_SECRET = process.env.API_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
const SESSION_SECRET = process.env.SESSION_SECRET;
const STEAM_API_KEY = process.env.STEAM_API_KEY;
const STEAM_CALLBACK_URL = process.env.STEAM_CALLBACK_URL;
const STEAM_REALM = process.env.STEAM_REALM;
const FRONTEND_URL = process.env.FRONTEND_URL;

// Check required variables
if (!STEAM_API_KEY) {
  console.error('❌ STEAM_API_KEY is required!');
}
if (!STEAM_CALLBACK_URL) {
  console.error('❌ STEAM_CALLBACK_URL is required!');
}
if (!STEAM_REALM) {
  console.error('❌ STEAM_REALM is required!');
}

console.log('✅ Environment check:');
console.log('  STEAM_API_KEY:', STEAM_API_KEY ? '✓ Set' : '✗ Missing');
console.log('  STEAM_CALLBACK_URL:', STEAM_CALLBACK_URL || '✗ Missing');
console.log('  STEAM_REALM:', STEAM_REALM || '✗ Missing');

// ============================================================
// SESSION CONFIGURATION - MUST BE BEFORE PASSPORT
// ============================================================
app.use(session({
  secret: SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { 
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

// ============================================================
// PASSPORT INITIALIZATION - MUST BE AFTER SESSION
// ============================================================
app.use(passport.initialize());
app.use(passport.session());

// Passport serialization
passport.serializeUser((user, done) => {
  done(null, user);
});

passport.deserializeUser((obj, done) => {
  done(null, obj);
});

// ============================================================
// STEAM STRATEGY - THIS IS THE KEY PART
// ============================================================
passport.use(new SteamStrategy({
  returnURL: STEAM_CALLBACK_URL,
  realm: STEAM_REALM,
  apiKey: STEAM_API_KEY
}, (identifier, profile, done) => {
  const steamId = identifier.split('/').pop();
  console.log('Steam login successful:', steamId, profile.displayName);
  return done(null, { 
    steamId: steamId,
    username: profile.displayName,
    avatar: profile._json.avatarfull
  });
}));

// ============================================================
// DATABASE CONNECTION
// ============================================================
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

pool.connect((err, client, release) => {
  if (err) {
    console.error('❌ Database connection failed:', err.stack);
  } else {
    console.log('✅ Connected to Supabase database');
    release();
  }
});

// ============================================================
// AUTHENTICATION ROUTES - THESE MUST EXIST
// ============================================================

// Route to start Steam login
app.get('/auth/steam', 
  passport.authenticate('steam'),
  (req, res) => {
    // This function won't be called because passport.authenticate redirects
  }
);

// Callback route after Steam login
app.get('/auth/steam/callback', 
  passport.authenticate('steam', { failureRedirect: '/' }),
  async (req, res) => {
    try {
      console.log('Steam callback received:', req.user);
      
      const { steamId, username, avatar } = req.user;
      const token = crypto.randomBytes(48).toString('hex');
      
      // Save or update player in database
      await pool.query(`
        INSERT INTO players (steam_id, username)
        VALUES ($1, $2)
        ON CONFLICT (steam_id) DO UPDATE
        SET username = EXCLUDED.username
      `, [steamId, username]);
      
      // Save web session token
      await pool.query(`
        INSERT INTO web_sessions (steam_id, token, created_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (steam_id) DO UPDATE
        SET token = $2, created_at = NOW()
      `, [steamId, token]);
      
      // Redirect back to your frontend with the token
      const redirectUrl = FRONTEND_URL ? `${FRONTEND_URL}?token=${token}` : `/?token=${token}`;
      console.log('Redirecting to:', redirectUrl);
      res.redirect(redirectUrl);
      
    } catch (error) {
      console.error('Steam callback error:', error);
      res.redirect(FRONTEND_URL || '/?error=login_failed');
    }
  }
);

// Get current user info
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
    
    res.json({
      success: true,
      steamId: steamId,
      username: player.rows[0]?.username || 'Steam User',
      balance: parseFloat(player.rows[0]?.balance || 0),
      isAdmin: false
    });
    
  } catch (error) {
    console.error('API me error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

// Logout
app.post('/api/logout', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) {
    await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  }
  res.json({ success: true });
});

// ============================================================
// PUBLIC API ENDPOINTS
// ============================================================

function isWebsiteRequest(req) {
  const origin = req.headers.origin;
  return origin && allowedDomains.includes(origin);
}

app.get('/api/public/leaderboard', async (req, res) => {
  if (!isWebsiteRequest(req)) {
    return res.status(403).json({ error: 'Access denied' });
  }
  
  try {
    const result = await pool.query(`
      SELECT p.steam_id, p.username, p.balance 
      FROM players p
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

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Root route - helpful for debugging
app.get('/', (req, res) => {
  res.json({ 
    message: 'CrabCoin API Server',
    status: 'running',
    endpoints: {
      auth: '/auth/steam',
      health: '/health',
      leaderboard: '/api/public/leaderboard',
      me: '/api/me'
    }
  });
});

// ============================================================
// START SERVER
// ============================================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n========================================`);
  console.log(`🦀 CrabCoin API Server Running`);
  console.log(`========================================`);
  console.log(`Port: ${PORT}`);
  console.log(`Steam Auth URL: ${STEAM_REALM}/auth/steam`);
  console.log(`========================================\n`);
});
