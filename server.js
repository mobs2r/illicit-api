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
];

app.use(cors({
  origin: function(origin, callback) {
    if (!origin) return callback(null, true);
    const isAllowed = allowedDomains.includes(origin) || origin.includes('localhost') || origin.includes('127.0.0.1');
    if (isAllowed) {
      callback(null, true);
    } else {
      console.log(`CORS blocked: ${origin}`);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'Accept']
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

// ============================================================
// Session & Passport Configuration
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
// Database Connection (Supabase IPv4 Pooler - Port 6543)
// SSL disabled to fix self-signed certificate error
// ============================================================
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: false,  // Disable SSL verification for Supabase pooler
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
  const origin = req.headers.origin;
  return origin && allowedDomains.includes(origin);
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
      await client.query(
        'INSERT INTO players (steam_id) VALUES ($1)',
        [steamId]
      );
    }
    const newBalance = (player.rows[0]?.balance || 0) + amount;
    if (newBalance < 0) throw new Error('Insufficient balance');
    await client.query(
      'UPDATE players SET balance = $1 WHERE steam_id = $2',
      [newBalance, steamId]
    );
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

async function getUserFromToken(token) {
  const session = await pool.query(
    `SELECT steam_id FROM web_sessions 
     WHERE token = $1 AND created_at > NOW() - INTERVAL '7 days'`,
    [token]
  );
  return session.rows[0]?.steam_id;
}

// ============================================================
// Steam Auth Routes
// ============================================================
app.get('/auth/steam', passport.authenticate('steam'));

app.get('/auth/steam/callback', 
  passport.authenticate('steam', { 
    failureRedirect: `${FRONTEND_URL || '/'}?error=auth_failed`,
    failureFlash: false
  }),
  async (req, res) => {
    console.log('=== STEAM CALLBACK SUCCESS ===');
    
    if (!req.user) {
      console.error('❌ No user object in request!');
      return res.redirect(`${FRONTEND_URL || '/'}?error=no_user_data`);
    }
    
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
    }
  }
);

// ============================================================
// API Routes
// ============================================================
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
});

app.post('/api/logout', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  res.json({ success: true });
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
});

app.get('/api/public/balance/:steamId', async (req, res) => {
  if (!isWebsiteRequest(req)) return res.status(403).json({ error: 'Access denied' });
  try {
    const steamId = req.params.steamId;
    const result = await pool.query(
      'SELECT balance, username FROM players WHERE steam_id = $1',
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

app.get('/api/public/inventory/:steamId', async (req, res) => {
  if (!isWebsiteRequest(req)) return res.status(403).json({ error: 'Access denied' });
  try {
    const steamId = req.params.steamId;
    const result = await pool.query(
      'SELECT item_name, quantity, game_server, metadata FROM inventory WHERE steam_id = $1',
      [steamId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Inventory fetch error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

// ============================================================
// B1 Leaderboard Support (NEW)
// ============================================================

// Resolve a vanity URL to SteamID
app.get('/api/public/resolveVanity', async (req, res) => {
  if (!isWebsiteRequest(req)) return res.status(403).json({ error: 'Access denied' });
  
  const vanity = req.query.vanity;
  if (!vanity) return res.status(400).json({ error: 'Missing vanity parameter' });

  try {
    const steamRes = await fetch(`https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=${STEAM_API_KEY}&vanityurl=${encodeURIComponent(vanity)}`);
    const data = await steamRes.json();
    if (data.response.success === 1) {
      res.json({ steamid: data.response.steamid });
    } else {
      res.status(404).json({ error: 'Vanity not found' });
    }
  } catch (err) {
    console.error('Error resolving vanity:', err);
    res.status(500).json({ error: 'Failed to resolve vanity' });
  }
});

// Get inventory and count :B1: emotes for a given SteamID
app.get('/api/public/b1count/:steamId', async (req, res) => {
  if (!isWebsiteRequest(req)) return res.status(403).json({ error: 'Access denied' });
  
  const steamId = req.params.steamId;
  if (!steamId) return res.status(400).json({ error: 'Missing steamId' });

  try {
    // Fetch inventory for the game ID 245070 (Summer Getaway 2013)
    const inventoryUrl = `https://steamcommunity.com/inventory/${steamId}/245070/1/?l=english&count=5000`;
    const invRes = await fetch(inventoryUrl);
    if (!invRes.ok) {
      if (invRes.status === 429) {
        return res.status(429).json({ error: 'Rate limited by Steam' });
      }
      return res.status(404).json({ error: 'Inventory not found or private' });
    }
    const invData = await invRes.json();

    let count = 0;
    if (invData.success && invData.assets) {
      // B1 emote has market_hash_name ":B1:"
      const b1Assets = invData.assets.filter(asset => asset.market_hash_name === ':B1:');
      count = b1Assets.length;
    }
    res.json({ count });
  } catch (err) {
    console.error(`Error fetching B1 count for ${steamId}:`, err);
    res.status(500).json({ error: 'Failed to fetch inventory' });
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
    );
    res.json({
      steam_id: steamId,
      balance: parseFloat(result.rows[0].balance),
      username: result.rows[0].username
    });
  } catch (error) {
    console.error('Private balance error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/private/add', requireApiKey, async (req, res) => {
  const { steam_id, amount, reason, game_server, username } = req.body;
  if (!steam_id || !amount || amount <= 0) {
    return res.status(400).json({ error: 'Invalid parameters' });
  }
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
    res.status(500).json({ error: 'Failed to add balance' });
  }
});

app.post('/api/private/deduct', requireApiKey, async (req, res) => {
  const { steam_id, amount, reason, game_server } = req.body;
  if (!steam_id || !amount || amount <= 0) {
    return res.status(400).json({ error: 'Invalid parameters' });
  }
  try {
    const newBalance = await updateBalance(steam_id, -amount, reason || 'private_deduct', game_server);
    res.json({ success: true, new_balance: newBalance });
  } catch (error) {
    console.error('Deduct error:', error);
    if (error.message === 'Insufficient balance') {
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

app.get('/api/private/inventory/:steamId', requireApiKey, async (req, res) => {
  try {
    const steamId = req.params.steamId;
    const result = await pool.query(
      'SELECT item_name, quantity, game_server, metadata FROM inventory WHERE steam_id = $1',
      [steamId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Private inventory error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/private/inventory/add', requireApiKey, async (req, res) => {
  const { steam_id, item_name, quantity, game_server, metadata } = req.body;
  if (!steam_id || !item_name || !quantity || quantity <= 0) {
    return res.status(400).json({ error: 'Invalid parameters' });
  }
  try {
    await pool.query(`
      INSERT INTO inventory (steam_id, item_name, quantity, game_server, metadata, updated_at)
      VALUES ($1, $2, $3, $4, $5, NOW())
      ON CONFLICT (steam_id, item_name, game_server)
      DO UPDATE SET quantity = inventory.quantity + EXCLUDED.quantity, updated_at = NOW()
    `, [steam_id, item_name, quantity, game_server || null, metadata || null]);
    res.json({ success: true });
  } catch (error) {
    console.error('Inventory add error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/private/inventory/remove', requireApiKey, async (req, res) => {
  const { steam_id, item_name, quantity, game_server } = req.body;
  if (!steam_id || !item_name || !quantity || quantity <= 0) {
    return res.status(400).json({ error: 'Invalid parameters' });
  }
  try {
    const result = await pool.query(`
      UPDATE inventory
      SET quantity = quantity - $1, updated_at = NOW()
      WHERE steam_id = $2 AND item_name = $3 AND (game_server = $4 OR (game_server IS NULL AND $4 IS NULL))
      RETURNING quantity
    `, [quantity, steam_id, item_name, game_server || null]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Item not found' });
    }
    if (result.rows[0].quantity < 0) {
      await pool.query(`
        UPDATE inventory
        SET quantity = quantity + $1
        WHERE steam_id = $2 AND item_name = $3 AND (game_server = $4 OR (game_server IS NULL AND $4 IS NULL))
      `, [quantity, steam_id, item_name, game_server || null]);
      return res.status(400).json({ error: 'Insufficient quantity' });
    }
    await pool.query(`
      DELETE FROM inventory WHERE steam_id = $1 AND item_name = $2 AND (game_server = $3 OR (game_server IS NULL AND $3 IS NULL)) AND quantity = 0
    `, [steam_id, item_name, game_server || null]);
    res.json({ success: true });
  } catch (error) {
    console.error('Inventory remove error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/game/deduct', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid or expired token' });
  const { amount, reason } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });
  try {
    const newBalance = await updateBalance(steamId, -amount, reason || 'game_deduct', 'web');
    res.json({ success: true, new_balance: newBalance });
  } catch (error) {
    if (error.message === 'Insufficient balance') {
      return res.status(400).json({ error: 'Insufficient balance' });
    }
    res.status(500).json({ error: 'Failed to deduct balance' });
  }
});

app.post('/api/game/add', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid or expired token' });
  const { amount, reason } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });
  try {
    const newBalance = await updateBalance(steamId, amount, reason || 'game_add', 'web');
    res.json({ success: true, new_balance: newBalance });
  } catch (error) {
    res.status(500).json({ error: 'Failed to add balance' });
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

app.get('/', (req, res) => {
  res.json({ 
    message: 'CrabCoin API Server',
    status: 'running',
    endpoints: {
      auth: '/auth/steam',
      health: '/health',
      leaderboard: '/api/public/leaderboard',
      me: '/api/me',
      test: '/test',
      b1: {
        resolveVanity: '/api/public/resolveVanity?vanity=username',
        b1count: '/api/public/b1count/:steamId'
      }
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
