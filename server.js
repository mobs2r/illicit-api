const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');

const app = express();

// ============================================================
// CORS Configuration
// ============================================================
// ---------- CORS ----------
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
  'http://localhost:5500',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5500'
  'http://localhost:5500'
];

app.use(cors({
  origin: function(origin, callback) {
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    const isAllowed = allowedDomains.includes(origin) || origin.includes('localhost') || origin.includes('127.0.0.1');
    if (isAllowed) {
      callback(null, true);
    } else {
      console.log(`CORS blocked: ${origin}`);
      callback(new Error('Not allowed by CORS'));
    }
    const allowed = allowedDomains.includes(origin) || origin.includes('localhost');
    allowed ? callback(null, true) : callback(new Error('CORS denied'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'Accept']
  credentials: true
}));

app.use(express.json());

// ============================================================
// Environment Variables
// ============================================================
const API_SECRET = process.env.API_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
const SESSION_SECRET = process.env.SESSION_SECRET;
const STEAM_API_KEY = process.env.STEAM_API_KEY;
const STEAM_CALLBACK_URL = process.env.STEAM_CALLBACK_URL;
const STEAM_REALM = process.env.STEAM_REALM;
const FRONTEND_URL = process.env.FRONTEND_URL;

console.log('=== CONFIGURATION ===');
console.log('FRONTEND_URL:', FRONTEND_URL);
console.log('STEAM_CALLBACK_URL:', STEAM_CALLBACK_URL);
console.log('STEAM_REALM:', STEAM_REALM);
console.log('STEAM_API_KEY:', STEAM_API_KEY ? '✓ Present' : '✗ Missing');
console.log('====================');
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

// ============================================================
// Session & Passport Configuration
// ============================================================
// ---------- Session & Passport ----------
app.use(session({
  secret: SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { 
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
  cookie: { secure: process.env.NODE_ENV === 'production', maxAge: 7*24*60*60*1000 }
}));

app.use(passport.initialize());
app.use(passport.session());

@@ -87,71 +64,75 @@
  apiKey: STEAM_API_KEY
}, (identifier, profile, done) => {
  const steamId = identifier.split('/').pop();
  console.log('✓ Steam profile received:', { steamId, name: profile.displayName });
  return done(null, { 
    steamId: steamId,
    username: profile.displayName,
    avatar: profile._json.avatarfull
  });
  done(null, { steamId, username: profile.displayName, avatar: profile._json.avatarfull });
}));

// ============================================================
// Database Connection (Supabase IPv4 Pooler - Port 6543)
// ============================================================
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: false,
  keepAlive: true,
  connectionTimeoutMillis: 10000,
  max: 20,
  idleTimeoutMillis: 30000
});

pool.on('error', (err) => {
  console.error('❌ Unexpected database error:', err);
});

pool.connect((err, client, release) => {
  if (err) {
    console.error('❌ Database connection failed:', err.message);
    console.error('   Check that DATABASE_URL uses port 6543 (IPv4 pooler)');
  } else {
    console.log('✅ Connected to Supabase database via IPv4 pooler');
    release();
  }
});

// ============================================================
// Helper Functions
// ============================================================
function isWebsiteRequest(req) {
// ---------- Helper functions ----------
function isWebRequest(req) {
  const origin = req.headers.origin;
  return origin && allowedDomains.includes(origin);
}

async function updateBalance(steamId, amount, reason, gameServer = null) {
// Update balance with B1 multiplier for rewards (positive amounts only)
async function addWithMultiplier(steamId, baseAmount, reason, gameServer = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query(
      'SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE',
    const user = await client.query(
      'SELECT balance, b1_count FROM players WHERE steam_id = $1 FOR UPDATE',
      [steamId]
    );
    if (player.rows.length === 0) {
    if (user.rows.length === 0) {
      await client.query(
        'INSERT INTO players (steam_id) VALUES ($1)',
        [steamId]
      );
      user.rows.push({ balance: 0, b1_count: 0 });
    }
    const newBalance = (player.rows[0]?.balance || 0) + amount;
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
      [steamId, amount, reason, gameServer]
      [steamId, -amount, reason, gameServer]
    );
    await client.query('COMMIT');
    return newBalance;
@@ -164,102 +145,56 @@
}

async function getUserFromToken(token) {
  const session = await pool.query(
    `SELECT steam_id FROM web_sessions 
     WHERE token = $1 AND created_at > NOW() - INTERVAL '7 days'`,
  const res = await pool.query(
    'SELECT steam_id FROM web_sessions WHERE token = $1 AND created_at > NOW() - INTERVAL \'7 days\'',
    [token]
  );
  return session.rows[0]?.steam_id;
  return res.rows[0]?.steam_id;
}

// ============================================================
// Steam Auth Routes
// ============================================================
// ---------- Steam Auth ----------
app.get('/auth/steam', passport.authenticate('steam'));

app.get('/auth/steam/callback', 
  passport.authenticate('steam', { 
    failureRedirect: `${FRONTEND_URL || '/'}?error=auth_failed`,
    failureFlash: false
  }),
app.get('/auth/steam/callback',
  passport.authenticate('steam', { failureRedirect: `${FRONTEND_URL}/?error=auth_failed` }),
  async (req, res) => {
    console.log('=== STEAM CALLBACK SUCCESS ===');
    
    if (!req.user) {
      console.error('❌ No user object in request!');
      return res.redirect(`${FRONTEND_URL || '/'}?error=no_user_data`);
    }
    
    const { steamId, username } = req.user;
    const token = crypto.randomBytes(48).toString('hex');
    try {
      const { steamId, username, avatar } = req.user;
      console.log(`✓ Processing user: ${username} (${steamId})`);
      
      const token = crypto.randomBytes(48).toString('hex');
      console.log(`✓ Generated token: ${token.substring(0, 20)}...`);
      
      await pool.query(`
        INSERT INTO players (steam_id, username)
        VALUES ($1, $2)
        ON CONFLICT (steam_id) DO UPDATE
        SET username = EXCLUDED.username
      `, [steamId, username]);
      console.log('✓ Player record saved');
      
      await pool.query(`
        INSERT INTO web_sessions (steam_id, token, created_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (steam_id) DO UPDATE
        SET token = $2, created_at = NOW()
      `, [steamId, token]);
      console.log('✓ Session token saved');
      
      const redirectUrl = FRONTEND_URL ? `${FRONTEND_URL}?token=${token}` : `/?token=${token}`;
      console.log(`✓ Redirecting to: ${redirectUrl}`);
      res.redirect(redirectUrl);
      
    } catch (error) {
      console.error('❌ Steam callback error:', error);
      res.redirect(`${FRONTEND_URL || '/'}?error=login_failed&details=${encodeURIComponent(error.message)}`);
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

// ============================================================
// Public API Routes
// ============================================================
// ---------- Public API ----------
app.get('/api/me', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1] || req.query.token;
  if (!token) return res.status(401).json({ error: 'No token provided' });
  
  try {
    const session = await pool.query(
      `SELECT steam_id FROM web_sessions 
       WHERE token = $1 AND created_at > NOW() - INTERVAL '7 days'`,
      [token]
    );
    if (session.rows.length === 0) return res.status(401).json({ error: 'Invalid or expired token' });
    
    const steamId = session.rows[0].steam_id;
    const player = await pool.query(
      'SELECT username, balance FROM players WHERE steam_id = $1',
      [steamId]
    );
    const adminCheck = await pool.query(
      'SELECT 1 FROM admins WHERE steam_id = $1',
      [steamId]
    );
    
    res.json({
      success: true,
      steamId: steamId,
      username: player.rows[0]?.username || 'Steam User',
      balance: parseFloat(player.rows[0]?.balance || 0),
      isAdmin: adminCheck.rows.length > 0
    });
  } catch (error) {
    console.error('API me error:', error);
    res.status(500).json({ error: 'Database error' });
  }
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
@@ -269,507 +204,149 @@
});

app.get('/api/public/leaderboard', async (req, res) => {
  if (!isWebsiteRequest(req)) return res.status(403).json({ error: 'Access denied' });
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

app.get('/api/public/balance/:steamId', async (req, res) => {
  if (!isWebsiteRequest(req)) return res.status(403).json({ error: 'Access denied' });
app.get('/api/public/b1count/:steamId', async (req, res) => {
  if (!isWebRequest(req)) return res.status(403).json({ error: 'Access denied' });
  const steamId = req.params.steamId;
  try {
    const steamId = req.params.steamId;
    const result = await pool.query(
      'SELECT balance, username FROM players WHERE steam_id = $1',
    // First, check cached value
    let player = await pool.query(
      'SELECT b1_count, b1_last_synced FROM players WHERE steam_id = $1',
      [steamId]
    );
    if (result.rows.length === 0) return res.json({ balance: 0, username: null });
    res.json({
      balance: parseFloat(result.rows[0].balance),
      username: result.rows[0].username
    });
  } catch (error) {
    console.error('Balance fetch error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

// ============================================================
// B1 Leaderboard Support
// ============================================================
    const now = new Date();
    const cacheOk = player.rows[0]?.b1_last_synced &&
      (now - player.rows[0].b1_last_synced) < 24 * 60 * 60 * 1000; // 1 day cache

// Get B1 count for a Steam ID (fetches from Steam inventory)
app.get('/api/public/b1count/:steamId', async (req, res) => {
  if (!isWebsiteRequest(req)) return res.status(403).json({ error: 'Access denied' });
  
  const steamId = req.params.steamId;
  if (!steamId) return res.status(400).json({ error: 'Missing steamId' });
    if (cacheOk) {
      return res.json({ count: player.rows[0].b1_count });
    }

  try {
    console.log(`Fetching B1 count for Steam ID: ${steamId}`);
    
    // Fetch inventory for the Summer Getaway 2013 event (app ID: 245070)
    const inventoryUrl = `https://steamcommunity.com/inventory/${steamId}/245070/1/?l=english&count=5000`;
    
    const invRes = await fetch(inventoryUrl);
    
    // Fetch fresh inventory from Steam
    const invRes = await fetch(`https://steamcommunity.com/inventory/${steamId}/245070/1/?l=english&count=5000`);
    if (!invRes.ok) {
      console.log(`Failed to fetch inventory for ${steamId}: HTTP ${invRes.status}`);
      if (invRes.status === 429) {
        return res.status(429).json({ error: 'Rate limited by Steam. Please try again later.', count: 0 });
      }
      if (invRes.status === 403) {
        return res.status(403).json({ error: 'Inventory is private. User must have public inventory.', count: 0 });
      }
      return res.json({ count: 0, error: 'Inventory not accessible' });
      return res.json({ count: player.rows[0]?.b1_count || 0, error: 'Inventory unavailable' });
    }
    
    const invData = await invRes.json();
    
    let count = 0;
    
    if (invData.success && invData.assets && Array.isArray(invData.assets)) {
      // Count :B1: emotes (market_hash_name exactly ":B1:")
    if (invData.success && invData.assets) {
      count = invData.assets.filter(asset => asset.market_hash_name === ':B1:').length;
      console.log(`Found ${count} B1 emotes for ${steamId}`);
    } else {
      console.log(`No assets found or inventory invalid for ${steamId}`);
    }
    
    // Update the database with the latest count
    try {
      await pool.query(`
        UPDATE b1_collectors 
        SET b1_count = $1, last_synced = NOW(), updated_at = NOW()
        WHERE steam_id = $2
      `, [count, steamId]);
      
      // If no rows updated, insert new collector
      const updateResult = await pool.query(
        'SELECT * FROM b1_collectors WHERE steam_id = $1',
        [steamId]
      );
      
      if (updateResult.rows.length === 0) {
        // Get username from players table
        const playerResult = await pool.query(
          'SELECT username FROM players WHERE steam_id = $1',
          [steamId]
        );
        const username = playerResult.rows[0]?.username || 'Unknown';
        
        await pool.query(`
          INSERT INTO b1_collectors (steam_id, username, b1_count, last_synced)
          VALUES ($1, $2, $3, NOW())
        `, [steamId, username, count]);
        console.log(`Inserted new collector: ${steamId} with ${count} B1s`);
      }
    } catch (dbErr) {
      console.error('Failed to update b1_collectors table:', dbErr);
    }
    
    res.json({ 
      count: count,
      steamId: steamId,
      success: true
    });
    
  } catch (err) {
    console.error(`Error fetching B1 count for ${steamId}:`, err);
    res.status(500).json({ error: 'Failed to fetch inventory', count: 0 });
  }
});

// Get all B1 collectors with their current counts
app.get('/api/public/b1leaderboard', async (req, res) => {
  if (!isWebsiteRequest(req)) return res.status(403).json({ error: 'Access denied' });
  
  try {
    const result = await pool.query(`
      SELECT 
        bc.steam_id,
        bc.username,
        bc.b1_count,
        bc.vanity_url,
        bc.last_synced,
        COALESCE(p.balance, 0) as balance
      FROM b1_collectors bc
      LEFT JOIN players p ON bc.steam_id = p.steam_id
      ORDER BY bc.b1_count DESC
    `);
    
    res.json(result.rows);
  } catch (error) {
    console.error('B1 leaderboard error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

// ============================================================
// Private Admin Routes (require API key)
// ============================================================
function requireApiKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== API_SECRET) {
    return res.status(401).json({ error: 'Invalid or missing API key' });
  }
  next();
}

app.get('/api/private/balance/:steamId', requireApiKey, async (req, res) => {
  try {
    const steamId = req.params.steamId;
    await pool.query(
      'INSERT INTO players (steam_id) VALUES ($1) ON CONFLICT DO NOTHING',
      [steamId]
    );
    const result = await pool.query(
      'SELECT balance, username FROM players WHERE steam_id = $1',
      [steamId]
      'UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2',
      [count, steamId]
    );
    res.json({
      steam_id: steamId,
      balance: parseFloat(result.rows[0].balance),
      username: result.rows[0].username
    });
  } catch (error) {
    console.error('Private balance error:', error);
    res.status(500).json({ error: 'Database error' });
    res.json({ count });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch B1 count...' });
  }
});

app.post('/api/private/add', requireApiKey, async (req, res) => {
  const { steam_id, amount, reason, game_server, username } = req.body;
  if (!steam_id || !amount || amount <= 0) {
    return res.status(400).json({ error: 'Invalid parameters' });
  }
// ---------- Game Routes (with token) ----------
app.post('/api/game/add', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  const { amount, reason } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });
  try {
    if (username) {
      await pool.query(
        'INSERT INTO players (steam_id, username) VALUES ($1, $2) ON CONFLICT (steam_id) DO UPDATE SET username = EXCLUDED.username',
        [steam_id, username]
      );
    }
    const newBalance = await updateBalance(steam_id, amount, reason || 'private_add', game_server);
    res.json({ success: true, new_balance: newBalance });
  } catch (error) {
    console.error('Add error:', error);
    const result = await addWithMultiplier(steamId, amount, reason || 'game_reward', 'web');
    res.json({ success: true, new_balance: result.newBalance, multiplier: result.multiplier });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to add balance' });
  }
});

app.post('/api/private/deduct', requireApiKey, async (req, res) => {
  const { steam_id, amount, reason, game_server } = req.body;
  if (!steam_id || !amount || amount <= 0) {
    return res.status(400).json({ error: 'Invalid parameters' });
  }
app.post('/api/game/deduct', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  const { amount, reason } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });
  try {
    const newBalance = await updateBalance(steam_id, -amount, reason || 'private_deduct', game_server);
    const newBalance = await deductBalance(steamId, amount, reason || 'game_deduct', 'web');
    res.json({ success: true, new_balance: newBalance });
  } catch (error) {
    console.error('Deduct error:', error);
    if (error.message === 'Insufficient balance') {
  } catch (err) {
    if (err.message === 'Insufficient balance') {
      return res.status(400).json({ error: 'Insufficient balance' });
    }
    res.status(500).json({ error: 'Failed to deduct balance' });
  }
});

app.post('/api/private/hide-player', requireApiKey, async (req, res) => {
  const { steam_id, reason } = req.body;
  if (!steam_id) return res.status(400).json({ error: 'Steam ID required' });
  try {
    await pool.query(
      'INSERT INTO hidden_players (steam_id, reason) VALUES ($1, $2) ON CONFLICT (steam_id) DO UPDATE SET reason = EXCLUDED.reason, hidden_at = NOW()',
      [steam_id, reason || null]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Hide player error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/private/unhide-player', requireApiKey, async (req, res) => {
  const { steam_id } = req.body;
  if (!steam_id) return res.status(400).json({ error: 'Steam ID required' });
  try {
    await pool.query('DELETE FROM hidden_players WHERE steam_id = $1', [steam_id]);
    res.json({ success: true });
  } catch (error) {
    console.error('Unhide player error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

// ============================================================
// User Settings Routes (NEW)
// ============================================================

// Save user privacy settings
app.post('/api/private/settings', requireApiKey, async (req, res) => {
  const { steam_id, hide_from_leaderboard, public_profile, avatar_source, gravatar_email, cbox_linked, cbox_username, cbox_user_id } = req.body;
  
  if (!steam_id) {
    return res.status(400).json({ error: 'Steam ID required' });
  }
  
  try {
    await pool.query(`
      INSERT INTO user_settings (
        steam_id, 
        hide_from_leaderboard, 
        public_profile, 
        avatar_source, 
        gravatar_email,
        cbox_linked,
        cbox_username,
        cbox_user_id,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
      ON CONFLICT (steam_id) DO UPDATE SET
        hide_from_leaderboard = EXCLUDED.hide_from_leaderboard,
        public_profile = EXCLUDED.public_profile,
        avatar_source = EXCLUDED.avatar_source,
        gravatar_email = EXCLUDED.gravatar_email,
        cbox_linked = EXCLUDED.cbox_linked,
        cbox_username = EXCLUDED.cbox_username,
        cbox_user_id = EXCLUDED.cbox_user_id,
        updated_at = NOW()
    `, [steam_id, hide_from_leaderboard || false, public_profile !== false, avatar_source || 'steam', gravatar_email || null, 
        cbox_linked || false, cbox_username || null, cbox_user_id || null]);
    
    // Handle hiding from leaderboard
    if (hide_from_leaderboard) {
      await pool.query(`
        INSERT INTO hidden_players (steam_id, reason) 
        VALUES ($1, 'User preference')
        ON CONFLICT (steam_id) DO NOTHING
      `, [steam_id]);
    } else {
      await pool.query(`
        DELETE FROM hidden_players WHERE steam_id = $1
      `, [steam_id]);
    }
    
    // Handle cbox account linking
    if (cbox_linked && cbox_username && cbox_user_id) {
      await pool.query(`
        INSERT INTO cbox_accounts (steam_id, cbox_username, cbox_user_id, verified)
        VALUES ($1, $2, $3, true)
        ON CONFLICT (steam_id) DO UPDATE SET
          cbox_username = EXCLUDED.cbox_username,
          cbox_user_id = EXCLUDED.cbox_user_id,
          verified = true,
          linked_at = NOW()
      `, [steam_id, cbox_username, cbox_user_id]);
    } else if (!cbox_linked) {
      await pool.query(`
        DELETE FROM cbox_accounts WHERE steam_id = $1
      `, [steam_id]);
    }
    
    res.json({ success: true });
  } catch (error) {
    console.error('Save settings error:', error);
    res.status(500).json({ error: 'Failed to save settings' });
  }
});

// Get user settings
app.get('/api/private/settings/:steamId', requireApiKey, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        us.*,
        COALESCE(ca.cbox_username, us.cbox_username) as cbox_username,
        COALESCE(ca.cbox_user_id, us.cbox_user_id) as cbox_user_id,
        COALESCE(ca.verified, false) as cbox_verified
      FROM user_settings us
      LEFT JOIN cbox_accounts ca ON us.steam_id = ca.steam_id
      WHERE us.steam_id = $1
    `, [req.params.steamId]);
    
    if (result.rows.length === 0) {
      // Return default settings if none exist
      res.json({
        steam_id: req.params.steamId,
        avatar_source: 'steam',
        gravatar_email: null,
        hide_from_leaderboard: false,
        public_profile: true,
        cbox_linked: false,
        cbox_username: null,
        cbox_user_id: null
      });
    } else {
      res.json(result.rows[0]);
    }
  } catch (error) {
    console.error('Get settings error:', error);
    res.status(500).json({ error: 'Failed to get settings' });
  }
});

// Get user's cbox account info
app.get('/api/private/cbox/:steamId', requireApiKey, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT cbox_username, cbox_user_id, verified, linked_at
      FROM cbox_accounts
      WHERE steam_id = $1
    `, [req.params.steamId]);
    
    if (result.rows.length === 0) {
      res.json({ linked: false });
    } else {
      res.json({ linked: true, ...result.rows[0] });
    }
  } catch (error) {
    console.error('Get cbox error:', error);
    res.status(500).json({ error: 'Failed to get cbox info' });
  }
});

// ============================================================
// Admin Endpoint for B1 Bulk Update
// ============================================================
// ---------- Admin Routes (API key) ----------
function requireApiKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== process.env.API_SECRET) return res.status(401).json({ error: 'Invalid API key' });
  next();
}

// Admin endpoint to manually trigger B1 count updates for all collectors
app.post('/api/private/update-all-b1', requireApiKey, async (req, res) => {
app.post('/api/private/add', requireApiKey, async (req, res) => {
  const { steam_id, amount, reason, game_server } = req.body;
  if (!steam_id || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid' });
  try {
    const collectors = await pool.query('SELECT steam_id FROM b1_collectors');
    const results = [];
    
    for (const collector of collectors.rows) {
      try {
        const inventoryUrl = `https://steamcommunity.com/inventory/${collector.steam_id}/245070/1/?l=english&count=5000`;
        const invRes = await fetch(inventoryUrl);
        
        if (invRes.ok) {
          const invData = await invRes.json();
          let count = 0;
          
          if (invData.success && invData.assets) {
            count = invData.assets.filter(asset => asset.market_hash_name === ':B1:').length;
          }
          
          await pool.query(`
            UPDATE b1_collectors 
            SET b1_count = $1, last_synced = NOW(), updated_at = NOW()
            WHERE steam_id = $2
          `, [count, collector.steam_id]);
          
          results.push({ steam_id: collector.steam_id, b1_count: count, success: true });
        } else {
          results.push({ steam_id: collector.steam_id, error: `HTTP ${invRes.status}`, success: false });
        }
        
        // Delay to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 500));
        
      } catch (err) {
        results.push({ steam_id: collector.steam_id, error: err.message, success: false });
      }
    }
    
    res.json({ total: results.length, results, timestamp: new Date().toISOString() });
    const result = await addWithMultiplier(steam_id, amount, reason || 'admin_add', game_server);
    res.json({ success: true, new_balance: result.newBalance, multiplier: result.multiplier });
  } catch (err) {
    console.error('Bulk update error:', err);
    res.status(500).json({ error: 'Bulk update failed' });
    res.status(500).json({ error: 'Failed' });
  }
});

// ============================================================
// Game Routes (with token authentication)
// ============================================================
app.post('/api/game/deduct', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid or expired token' });
  const { amount, reason } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });
app.post('/api/private/deduct', requireApiKey, async (req, res) => {
  const { steam_id, amount, reason, game_server } = req.body;
  if (!steam_id || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid' });
  try {
    const newBalance = await updateBalance(steamId, -amount, reason || 'game_deduct', 'web');
    const newBalance = await deductBalance(steam_id, amount, reason || 'admin_deduct', game_server);
    res.json({ success: true, new_balance: newBalance });
  } catch (error) {
    if (error.message === 'Insufficient balance') {
      return res.status(400).json({ error: 'Insufficient balance' });
    }
    res.status(500).json({ error: 'Failed to deduct balance' });
  } catch (err) {
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: 'Insufficient balance' });
    res.status(500).json({ error: 'Failed' });
  }
});

app.post('/api/game/add', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid or expired token' });
  const { amount, reason } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });
app.post('/api/private/update-b1', requireApiKey, async (req, res) => {
  const { steam_id } = req.body;
  if (!steam_id) return res.status(400).json({ error: 'Missing steam_id' });
  try {
    const newBalance = await updateBalance(steamId, amount, reason || 'game_add', 'web');
    res.json({ success: true, new_balance: newBalance });
  } catch (error) {
    res.status(500).json({ error: 'Failed to add balance' });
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

// ============================================================
// Test & Health Routes
// ============================================================
app.get('/test', (req, res) => {
  res.json({ 
    status: 'ok', 
    timestamp: new Date().toISOString(),
    frontend_url: FRONTEND_URL,
    steam_callback_url: STEAM_CALLBACK_URL,
    steam_realm: STEAM_REALM
  });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});
// ---------- Health & Test ----------
app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/', (req, res) => res.json({ message: 'CrabCoin API' }));

app.get('/', (req, res) => {
  res.json({ 
    message: 'CrabCoin API Server',
    status: 'running',
    endpoints: {
      auth: '/auth/steam',
      health: '/health',
      leaderboard: '/api/public/leaderboard',
      b1leaderboard: '/api/public/b1leaderboard',
      b1count: '/api/public/b1count/:steamId',
      me: '/api/me',
      settings: '/api/private/settings/:steamId',
      test: '/test'
    }
  });
});

// ============================================================
// Start Server
// ============================================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`✓ CrabCoin API Server running on port ${PORT}`);
});
app.listen(PORT, () => console.log(`Server on port ${PORT}`));
