const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');

const app = express();

app.use(cors({
  origin: ['https://illicit.page', 'https://www.illicit.page', 'https://crab.quest', 'https://mmm.page', 'http://localhost:3000', 'http://localhost:5500'],
  credentials: true
}));

app.use(express.json());

const {
  DATABASE_URL,
  STEAM_API_KEY,
  STEAM_CALLBACK_URL,
  STEAM_REALM,
  FRONTEND_URL = 'https://illicit.page',
  API_SECRET,
  SESSION_SECRET,
  PORT = 3000
} = process.env;

console.log('=== CONFIGURATION ===');
console.log('FRONTEND_URL:', FRONTEND_URL);
console.log('STEAM_API_KEY:', STEAM_API_KEY ? '✓ Present' : '✗ Missing');
console.log('DATABASE_URL:', DATABASE_URL ? '✓ Set' : '✗ Missing');
console.log('====================');

let dbConnected = false;
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => console.error('Database error:', err.message));

pool.connect((err, client, release) => {
  if (err) {
    console.error('❌ Database connection failed:', err.message);
  } else {
    dbConnected = true;
    console.log('✅ Database connected successfully');
    release();
  }
});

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

// =========================================================================
// NEW ROBUST B1 COUNTING FUNCTION
// =========================================================================
async function countB1Emote(steamId, bypassCache = false) {
  // Possible inventory contexts (appid / contextid)
  const contexts = [
    { appId: '753', contextId: '6' },     // main Steam inventory
    { appId: '753', contextId: '1' },     // older event inventory
    { appId: '753', contextId: '3' },     // another common context
    { appId: '245070', contextId: '1' }   // Summer Getaway event
  ];

  // Possible market hash names (the exact string in the inventory)
  const possibleNames = [':B1:', '245070-:B1:', '753-:B1:', 'B1'];

  let totalCount = 0;

  for (const ctx of contexts) {
    const url = `https://steamcommunity.com/inventory/${steamId}/${ctx.appId}/${ctx.contextId}/`;
    console.log(`Checking ${url}`);
    try {
      const res = await fetch(url);
      if (!res.ok) {
        console.log(`  -> HTTP ${res.status} – skipping`);
        continue;
      }

      const data = await res.json();
      if (!data.assets || !data.descriptions) {
        console.log(`  -> No assets/descriptions, skipping`);
        continue;
      }

      // 1) Try to find a description matching any of the possible names
      let targetDesc = null;
      for (const name of possibleNames) {
        targetDesc = data.descriptions.find(desc => desc.market_hash_name === name);
        if (targetDesc) break;
      }

      if (!targetDesc) {
        console.log(`  -> No description with name ${possibleNames.join(' or ')}`);
        continue;
      }

      const targetClassId = targetDesc.classid;
      const targetInstanceId = targetDesc.instanceid;

      // 2) Sum amounts of all assets with matching classid (ignore instanceid if needed)
      let ctxCount = 0;
      for (const asset of data.assets) {
        if (asset.classid === targetClassId) {
          // Use amount, default 1 if missing
          const amount = parseInt(asset.amount) || 1;
          ctxCount += amount;
        }
      }

      console.log(`  -> Found ${ctxCount} B1 items in ${ctx.appId}/${ctx.contextId} (classid ${targetClassId})`);
      totalCount += ctxCount;
    } catch (err) {
      console.error(`Error fetching ${ctx.appId}/${ctx.contextId}:`, err.message);
    }
  }

  return totalCount;
}

// =========================================================================
// Refresh B1 count for a user
// =========================================================================
async function refreshB1Count(steamId) {
  if (!dbConnected) return;
  try {
    const count = await countB1Emote(steamId, true); // bypass cache
    await pool.query(
      'UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2',
      [count, steamId]
    );
    console.log(`Refreshed B1 count for ${steamId}: ${count}`);
  } catch (err) {
    console.error(`Failed to refresh B1 count for ${steamId}:`, err.message);
  }
}

// =========================================================================
// AUTH ROUTES
// =========================================================================
app.get('/auth/steam', passport.authenticate('steam'));

app.get('/auth/steam/callback',
  passport.authenticate('steam', { failureRedirect: `${FRONTEND_URL}/?error=auth_failed` }),
  async (req, res) => {
    if (!dbConnected) return res.redirect(`${FRONTEND_URL}/?error=database_not_connected`);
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

      refreshB1Count(steamId); // fire-and-forget

      res.redirect(`${FRONTEND_URL}?token=${token}`);
    } catch (error) {
      console.error('Steam callback error:', error.message);
      res.redirect(`${FRONTEND_URL}/?error=login_failed`);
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
    const player = await pool.query('SELECT username, balance FROM players WHERE steam_id = $1', [steamId]);
    res.json({
      steamId: steamId,
      username: player.rows[0]?.username || 'Steam User',
      balance: parseFloat(player.rows[0]?.balance) || 0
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

// =========================================================================
// PUBLIC ENDPOINTS
// =========================================================================
app.get('/api/public/leaderboard', async (req, res) => {
  if (!dbConnected) return res.json([]);
  try {
    const result = await pool.query(`
      SELECT steam_id, username, balance, b1_count
      FROM players
      WHERE hide_from_leaderboard = false
      ORDER BY balance DESC LIMIT 100
    `);
    const formattedRows = result.rows.map(row => ({
      steam_id: row.steam_id,
      username: row.username || 'Anonymous',
      balance: parseFloat(row.balance) || 0,
      b1_count: parseInt(row.b1_count) || 0
    }));
    res.json(formattedRows);
  } catch (err) {
    console.error('Leaderboard error:', err.message);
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
    res.json({
      total_coins: parseFloat(result.rows[0].total_coins) || 0,
      total_b1: parseInt(result.rows[0].total_b1) || 0
    });
  } catch (err) {
    console.error('Global stats error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// B1 COUNT ENDPOINT (with cache)
// =========================================================================
app.get('/api/public/b1count/:steamId', async (req, res) => {
  const steamId = req.params.steamId;
  if (!steamId) return res.status(400).json({ error: 'Missing steamId' });

  const forceRefresh = req.query.refresh === 'true';

  try {
    console.log(`Fetching B1 count for Steam ID: ${steamId} (force refresh: ${forceRefresh})`);

    // Check cache first (unless forced)
    if (!forceRefresh && dbConnected) {
      const cachedResult = await pool.query(
        'SELECT b1_count, b1_last_synced FROM players WHERE steam_id = $1',
        [steamId]
      );
      const now = new Date();
      const cacheAge = cachedResult.rows[0]?.b1_last_synced
        ? now - new Date(cachedResult.rows[0].b1_last_synced)
        : Infinity;
      if (cachedResult.rows.length > 0 && cacheAge < 24 * 60 * 60 * 1000) {
        console.log(`Using cached B1 count for ${steamId}: ${cachedResult.rows[0].b1_count}`);
        return res.json({
          count: parseInt(cachedResult.rows[0].b1_count) || 0,
          steamId: steamId,
          cached: true
        });
      }
    }

    // Count fresh from Steam
    const count = await countB1Emote(steamId);

    // Update database
    if (dbConnected) {
      await pool.query(`
        UPDATE players
        SET b1_count = $1, b1_last_synced = NOW()
        WHERE steam_id = $2
      `, [count, steamId]);
    }

    res.json({ count: count, steamId: steamId, cached: false });
  } catch (err) {
    console.error(`Error fetching B1 count for ${steamId}:`, err.message);
    // Return cached count or 0
    if (dbConnected) {
      const cached = await pool.query('SELECT b1_count FROM players WHERE steam_id = $1', [steamId]);
      return res.json({ count: parseInt(cached.rows[0]?.b1_count) || 0, steamId: steamId, cached: true });
    }
    res.status(200).json({ count: 0, steamId: steamId, error: err.message });
  }
});

// =========================================================================
// GAME ENDPOINTS (unchanged)
// =========================================================================
app.post('/api/game/send', async (req, res) => {
  // ... keep your existing send logic ...
  // (I'm omitting it here for brevity, but include it from your original server.js)
});

app.get('/api/game/daily-spin', async (req, res) => {
  // ... keep your existing spin check logic ...
});

app.post('/api/game/daily-spin', async (req, res) => {
  // ... keep your existing spin logic ...
});

// =========================================================================
// PRIVATE ADMIN ENDPOINTS (unchanged)
// =========================================================================
function requireApiKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== API_SECRET) return res.status(401).json({ error: 'Invalid API key' });
  next();
}

app.post('/api/private/add', requireApiKey, async (req, res) => {
  // ... keep your existing add logic ...
});

app.post('/api/private/deduct', requireApiKey, async (req, res) => {
  // ... keep your existing deduct logic ...
});

// =========================================================================
// HEALTH AND ROOT
// =========================================================================
app.get('/health', (req, res) => {
  res.json({ status: 'ok', db: dbConnected ? 'connected' : 'disconnected' });
});

app.get('/', (req, res) => {
  res.json({ message: 'CrabCoin API Server', db: dbConnected ? 'connected' : 'disconnected' });
});

app.listen(PORT, () => {
  console.log(`✓ Server running on port ${PORT}`);
  console.log(`✓ Frontend: ${FRONTEND_URL}`);
  console.log(`✓ Database: ${dbConnected ? 'Connected' : 'Disconnected'}`);
});
