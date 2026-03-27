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

pool.connect(async (err, client, release) => {
  if (err) {
    console.error('❌ Database connection failed:', err.message);
  } else {
    dbConnected = true;
    console.log('✅ Database connected successfully');
    // Ensure avatar column exists
    try {
      await client.query(`ALTER TABLE players ADD COLUMN IF NOT EXISTS avatar TEXT`);
    } catch(e) { console.log('Avatar column check:', e.message); }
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
  // The profile object contains the avatar URLs
  const avatar = profile._json.avatarfull || profile._json.avatar || '';
  return done(null, { steamId, username: profile.displayName, avatar });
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
// ROBUST B1 COUNTING – USING STEAM WEB API (with fallback)
// =========================================================================
async function countB1Emote(steamId, retryCount = 0) {
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 1000;

  // All possible inventory contexts (appid / contextid)
  const contexts = [
    { appId: '753', contextId: '6' },    // main Steam inventory
    { appId: '753', contextId: '1' },    // gifts/coupons
    { appId: '753', contextId: '3' },    // older events
    { appId: '753', contextId: '4' },    // another common
    { appId: '753', contextId: '5' },
    { appId: '245070', contextId: '1' }  // Summer Getaway event
  ];

  // Possible market hash names (the exact string in the inventory)
  const possibleNames = [':B1:', '245070-:B1:', '753-:B1:', 'B1'];

  let totalCount = 0;

  // Helper to fetch all pages for a given context
  async function fetchAllAssets(appId, contextId) {
    let allAssets = [];
    let allDescriptions = [];
    let startAssetId = null;
    let more = true;

    while (more) {
      let url;
      // Use Web API if key exists, otherwise fallback to community
      if (STEAM_API_KEY) {
        url = `https://api.steampowered.com/IEconService/GetInventory/v1/?key=${STEAM_API_KEY}&steamid=${steamId}&appid=${appId}&contextid=${contextId}&count=5000`;
        if (startAssetId) url += `&start_assetid=${startAssetId}`;
      } else {
        url = `https://steamcommunity.com/inventory/${steamId}/${appId}/${contextId}/`;
        if (startAssetId) url += `?start_assetid=${startAssetId}`;
      }

      // Log sanitized URL (hide API key)
      const logUrl = STEAM_API_KEY ? url.replace(STEAM_API_KEY, '***KEY***') : url;
      console.log(`Fetching: ${logUrl}`);
      const res = await fetch(url);
      if (!res.ok) {
        let errorText = '';
        try { errorText = await res.text(); } catch(e) {}
        console.log(`  -> HTTP ${res.status}. Response: ${errorText.slice(0, 200)}`);
        break;
      }

      const data = await res.json();
      if (!data.assets || !data.descriptions) {
        console.log(`  -> No assets/descriptions – skipping context`);
        break;
      }

      allAssets.push(...data.assets);
      allDescriptions.push(...data.descriptions);

      // Determine if there are more items
      more = data.more === 1;
      if (more) startAssetId = data.last_assetid;
      else startAssetId = null;
    }

    return { assets: allAssets, descriptions: allDescriptions };
  }

  for (const ctx of contexts) {
    try {
      const { assets, descriptions } = await fetchAllAssets(ctx.appId, ctx.contextId);
      if (assets.length === 0) continue;

      // Find description matching any possible name (case‑insensitive)
      let targetDesc = null;
      for (const name of possibleNames) {
        targetDesc = descriptions.find(desc =>
          desc.market_hash_name && desc.market_hash_name.toLowerCase().includes(name.toLowerCase())
        );
        if (targetDesc) break;
      }

      if (!targetDesc) {
        const sampleNames = descriptions.slice(0, 5).map(d => d.market_hash_name).join(', ');
        console.log(`  -> No matching description in ${ctx.appId}/${ctx.contextId}. Sample names: ${sampleNames}`);
        continue;
      }

      const targetClassId = targetDesc.classid;
      let ctxCount = 0;
      for (const asset of assets) {
        if (asset.classid === targetClassId) {
          const amount = parseInt(asset.amount) || 1;
          ctxCount += amount;
        }
      }

      console.log(`  -> Found ${ctxCount} B1 items in ${ctx.appId}/${ctx.contextId} (classid ${targetClassId})`);
      totalCount += ctxCount;
    } catch (err) {
      console.error(`Error processing ${ctx.appId}/${ctx.contextId}:`, err.message);
    }
  }

  // If totalCount is 0 and we haven't retried too many times, try again after a delay
  if (totalCount === 0 && retryCount < MAX_RETRIES) {
    console.log(`Retrying B1 count for ${steamId} (attempt ${retryCount + 1}/${MAX_RETRIES})`);
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY));
    return countB1Emote(steamId, retryCount + 1);
  }

  return totalCount;
}

// =========================================================================
// Refresh B1 count for a user (used after login)
// =========================================================================
async function refreshB1Count(steamId) {
  if (!dbConnected) return;
  try {
    const count = await countB1Emote(steamId);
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
      const { steamId, username, avatar } = req.user;
      const token = crypto.randomBytes(48).toString('hex');

      await pool.query(
        `INSERT INTO players (steam_id, username, avatar) VALUES ($1, $2, $3) 
         ON CONFLICT (steam_id) DO UPDATE SET username = EXCLUDED.username, avatar = EXCLUDED.avatar`,
        [steamId, username, avatar]
      );
      await pool.query(
        'INSERT INTO web_sessions (token, steam_id, created_at) VALUES ($1, $2, NOW()) ON CONFLICT (steam_id) DO UPDATE SET token = $1, created_at = NOW()',
        [token, steamId]
      );

      // Fire-and-forget B1 refresh
      refreshB1Count(steamId);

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
    const player = await pool.query('SELECT username, balance, avatar FROM players WHERE steam_id = $1', [steamId]);
    res.json({
      steamId: steamId,
      username: player.rows[0]?.username || 'Steam User',
      balance: parseFloat(player.rows[0]?.balance) || 0,
      avatar: player.rows[0]?.avatar || ''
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
// DEBUG ENDPOINT – to inspect inventory (protected by API key)
// =========================================================================
app.get('/api/debug/inventory/:steamId/:appId/:contextId', requireApiKey, async (req, res) => {
  const { steamId, appId, contextId } = req.params;
  if (!STEAM_API_KEY) return res.status(400).json({ error: 'No Steam API key set' });
  try {
    const url = `https://api.steampowered.com/IEconService/GetInventory/v1/?key=${STEAM_API_KEY}&steamid=${steamId}&appid=${appId}&contextid=${contextId}&count=5000`;
    const response = await fetch(url);
    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// GAME ENDPOINTS (Send Coins, Daily Spin) – unchanged
// =========================================================================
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
    
    const senderNewBalance = parseFloat(sender.rows[0].balance) - amount;
    if (senderNewBalance < 0) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [senderNewBalance, senderSteamId]);
    
    const recipient = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [recipientSteamId]);
    let recipientNewBalance;
    if (recipient.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [recipientSteamId]);
      recipientNewBalance = amount;
    } else {
      recipientNewBalance = parseFloat(recipient.rows[0].balance) + amount;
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

// Daily Spin endpoints
app.get('/api/game/daily-spin', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1] || req.query.token;
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    const spinRecord = await pool.query(
      'SELECT last_spin FROM daily_spins WHERE steam_id = $1',
      [steamId]
    );
    
    const now = new Date();
    const lastSpin = spinRecord.rows[0]?.last_spin ? new Date(spinRecord.rows[0].last_spin) : null;
    const canSpin = !lastSpin || (now - lastSpin) >= 24 * 60 * 60 * 1000;
    
    res.json({ canSpin: canSpin, lastSpin: lastSpin });
  } catch (err) {
    console.error('Daily spin check error:', err);
    res.status(500).json({ error: 'Failed to check spin status' });
  }
});

app.post('/api/game/daily-spin', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const spinRecord = await client.query(
      'SELECT last_spin, spin_count, total_won FROM daily_spins WHERE steam_id = $1 FOR UPDATE',
      [steamId]
    );
    
    const now = new Date();
    const lastSpin = spinRecord.rows[0]?.last_spin ? new Date(spinRecord.rows[0].last_spin) : null;
    const canSpin = !lastSpin || (now - lastSpin) >= 24 * 60 * 60 * 1000;
    
    if (!canSpin) {
      const nextSpin = new Date(lastSpin.getTime() + 24 * 60 * 60 * 1000);
      return res.status(429).json({ 
        error: 'Already spun today', 
        nextSpin: nextSpin.toISOString(),
        canSpin: false
      });
    }
    
    const minReward = 10;
    const maxReward = 500;
    const reward = Math.floor(Math.random() * (maxReward - minReward + 1) + minReward);
    const isJackpot = Math.random() < 0.01;
    const finalReward = isJackpot ? reward * 5 : reward;
    
    const player = await client.query(
      'SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE',
      [steamId]
    );
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steamId]);
      player.rows.push({ balance: 0 });
    }
    
    const newBalance = parseFloat(player.rows[0].balance) + finalReward;
    await client.query(
      'UPDATE players SET balance = $1 WHERE steam_id = $2',
      [newBalance, steamId]
    );
    
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
      [steamId, finalReward, 'daily_spin']
    );
    
    const newSpinCount = (spinRecord.rows[0]?.spin_count || 0) + 1;
    const newTotalWon = (spinRecord.rows[0]?.total_won || 0) + finalReward;
    
    await client.query(`
      INSERT INTO daily_spins (steam_id, last_spin, spin_count, total_won)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (steam_id) DO UPDATE SET
        last_spin = EXCLUDED.last_spin,
        spin_count = EXCLUDED.spin_count,
        total_won = EXCLUDED.total_won
    `, [steamId, now, newSpinCount, newTotalWon]);
    
    await client.query('COMMIT');
    
    res.json({ 
      success: true, 
      reward: finalReward,
      isJackpot: isJackpot,
      newBalance: newBalance,
      message: isJackpot ? `JACKPOT! You won ${finalReward} coins!` : `You won ${finalReward} coins!`
    });
    
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Daily spin error:', err);
    res.status(500).json({ error: 'Failed to process spin' });
  } finally {
    client.release();
  }
});

// =========================================================================
// PRIVATE ADMIN ENDPOINTS
// =========================================================================
function requireApiKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== API_SECRET) return res.status(401).json({ error: 'Invalid API key' });
  next();
}

app.post('/api/private/add', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const { steam_id, amount, reason } = req.body;
  if (!steam_id || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid parameters' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steam_id]);
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steam_id]);
      player.rows.push({ balance: 0 });
    }
    const newBalance = parseFloat(player.rows[0].balance) + amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steam_id, amount, reason || 'admin_add']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to add balance' });
  } finally {
    client.release();
  }
});

app.post('/api/private/deduct', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const { steam_id, amount, reason } = req.body;
  if (!steam_id || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid parameters' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steam_id]);
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steam_id]);
      player.rows.push({ balance: 0 });
    }
    const newBalance = parseFloat(player.rows[0].balance) - amount;
    if (newBalance < 0) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steam_id, -amount, reason || 'admin_deduct']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: 'Insufficient balance' });
    res.status(500).json({ error: 'Failed to deduct balance' });
  } finally {
    client.release();
  }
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
