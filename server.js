const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');
const http = require('http');
const WebSocket = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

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
console.log('STEAM_CALLBACK_URL:', STEAM_CALLBACK_URL);
console.log('====================');

let dbConnected = false;
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000,
  max: 10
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
  cookie: { 
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    sameSite: 'lax'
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
  const avatar = profile.photos?.[0]?.value || null;
  return done(null, { steamId, username: profile.displayName, avatar });
}));

// ============ RATE LIMITING ============
const rateLimits = new Map();

function rateLimit(key, windowMs = 1000, maxRequests = 5) {
  const now = Date.now();
  const record = rateLimits.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > record.resetAt) {
    record.count = 1;
    record.resetAt = now + windowMs;
  } else {
    record.count++;
  }
  rateLimits.set(key, record);
  return record.count <= maxRequests;
}

// Cleanup expired rate limit entries periodically
setInterval(() => {
  const now = Date.now();
  for (const [key, record] of rateLimits) {
    if (now > record.resetAt) {
      rateLimits.delete(key);
    }
  }
}, 60000);

// ============ HELPER FUNCTIONS ============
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

async function getB1ClassId() {
  try {
    const result = await pool.query('SELECT value FROM app_config WHERE key = $1', ['b1_classid']);
    if (result.rows.length > 0) {
      return result.rows[0].value;
    }
    console.log('B1 classid not found in app_config, using fallback: 515054177');
    return '515054177';
  } catch (err) {
    console.error('Error fetching B1 classid from DB:', err.message);
    return '515054177';
  }
}

async function fetchUserInventory(steamId, startAssetId = null) {
  const appId = '245070';
  const contextId = '1';
  const url = `https://steamcommunity.com/inventory/${steamId}/${appId}/${contextId}/` + (startAssetId ? `?start_assetid=${startAssetId}` : '');
  
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return await res.json();
}

async function getAllEmotesFromInventory(steamId, retryCount = 0) {
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 1000;
  
  const B1_CLASSID = await getB1ClassId();
  const emotesMap = new Map();
  let startAssetId = null;
  let more = true;
  
  console.log(`Fetching all emotes for ${steamId}`);
  
  while (more) {
    try {
      const data = await fetchUserInventory(steamId, startAssetId);
      
      if (!data.assets || !data.assets.length) {
        break;
      }
      
      const descriptionsMap = new Map();
      if (data.descriptions) {
        for (const desc of data.descriptions) {
          descriptionsMap.set(desc.classid, desc);
        }
      }
      
      for (const asset of data.assets) {
        const classId = asset.classid;
        const desc = descriptionsMap.get(classId);
        
        if (desc && desc.type === 'Steam Emoticon') {
          const emoteName = desc.name || desc.market_hash_name || `emote_${classId}`;
          const cleanName = emoteName.replace(/[^a-zA-Z0-9]/g, '_');
          const amount = parseInt(asset.amount) || 1;
          
          if (emotesMap.has(cleanName)) {
            emotesMap.set(cleanName, emotesMap.get(cleanName) + amount);
          } else {
            emotesMap.set(cleanName, amount);
          }
        }
      }
      
      more = data.more === 1;
      if (more) startAssetId = data.last_assetid;
      else startAssetId = null;
      
    } catch (err) {
      console.error(`Error fetching inventory page for ${steamId}:`, err.message);
      if (retryCount < MAX_RETRIES) {
        console.log(`Retrying (${retryCount+1}/${MAX_RETRIES})...`);
        await new Promise(r => setTimeout(r, RETRY_DELAY));
        return getAllEmotesFromInventory(steamId, retryCount + 1);
      }
      break;
    }
  }
  
  console.log(`Found ${emotesMap.size} unique emotes for ${steamId}`);
  return emotesMap;
}

async function countB1Emote(steamId, retryCount = 0) {
  const B1_CLASSID = await getB1ClassId();
  const appId = '245070';
  const contextId = '1';
  
  let totalCount = 0;
  let startAssetId = null;
  let more = true;
  const seenAssets = new Set();
  
  console.log(`Counting B1 emotes for ${steamId} using classid ${B1_CLASSID} in app ${appId}/context ${contextId}`);
  
  while (more) {
    const url = `https://steamcommunity.com/inventory/${steamId}/${appId}/${contextId}/` + (startAssetId ? `?start_assetid=${startAssetId}` : '');
    
    console.log(`Fetching: ${url}`);
    
    try {
      const res = await fetch(url);
      
      if (!res.ok) {
        console.log(`  -> HTTP ${res.status} – skipping`);
        if (retryCount < 3) {
          console.log(`Retrying (${retryCount+1}/3)...`);
          await new Promise(r => setTimeout(r, 1000));
          return countB1Emote(steamId, retryCount + 1);
        }
        return 0;
      }
      
      const data = await res.json();
      if (!data.assets || !data.assets.length) {
        console.log(`  -> No assets found`);
        break;
      }
      
      let pageCount = 0;
      for (const asset of data.assets) {
        const assetKey = `${asset.classid}_${asset.instanceid || asset.assetid}`;
        if (asset.classid === B1_CLASSID && !seenAssets.has(assetKey)) {
          seenAssets.add(assetKey);
          const amount = parseInt(asset.amount) || 1;
          pageCount += amount;
          console.log(`  -> Found B1 with amount ${amount} (assetid: ${asset.assetid})`);
        }
      }
      
      console.log(`  -> Found ${pageCount} B1 items on this page`);
      totalCount += pageCount;
      
      more = data.more === 1;
      if (more) startAssetId = data.last_assetid;
      else startAssetId = null;
    } catch (err) {
      console.error(`Error fetching inventory:`, err.message);
      if (retryCount < 3) {
        await new Promise(r => setTimeout(r, 1000));
        return countB1Emote(steamId, retryCount + 1);
      }
      break;
    }
  }
  
  console.log(`Total B1 count for ${steamId}: ${totalCount}`);
  return totalCount;
}

async function refreshAllEmotes(steamId) {
  if (!dbConnected) return null;
  try {
    const emotesMap = await getAllEmotesFromInventory(steamId);
    const b1Count = emotesMap.get('B1') || 0;
    
    await pool.query(
      'UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2',
      [b1Count, steamId]
    );
    
    const existingEmotes = await pool.query(
      'SELECT emote_name FROM player_emotes WHERE steam_id = $1',
      [steamId]
    );
    
    const existingEmoteNames = new Set(existingEmotes.rows.map(r => r.emote_name));
    
    for (const [emoteName, count] of emotesMap.entries()) {
      if (existingEmoteNames.has(emoteName)) {
        await pool.query(
          'UPDATE player_emotes SET count = $1, updated_at = NOW() WHERE steam_id = $2 AND emote_name = $3',
          [count, steamId, emoteName]
        );
      } else {
        await pool.query(
          'INSERT INTO player_emotes (steam_id, emote_name, count) VALUES ($1, $2, $3)',
          [steamId, emoteName, count]
        );
      }
    }
    
    console.log(`Refreshed all emotes for ${steamId}: ${emotesMap.size} unique emotes, B1: ${b1Count}`);
    return { emotesMap, b1Count };
  } catch (err) {
    console.error(`Failed to refresh emotes for ${steamId}:`, err.message);
    return null;
  }
}

async function refreshB1Count(steamId) {
  if (!dbConnected) return;
  try {
    const count = await countB1Emote(steamId);
    await pool.query(
      'UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2',
      [count, steamId]
    );
    console.log(`Refreshed B1 count for ${steamId}: ${count}`);
    return count;
  } catch (err) {
    console.error(`Failed to refresh B1 count for ${steamId}:`, err.message);
    return 0;
  }
}

// ============ AUTH ENDPOINTS ============
app.get('/auth/steam', passport.authenticate('steam'));

app.get('/auth/steam/callback',
  passport.authenticate('steam', { failureRedirect: `${FRONTEND_URL}/?error=auth_failed` }),
  async (req, res) => {
    if (!dbConnected) {
      console.error('Database not connected during auth callback');
      return res.redirect(`${FRONTEND_URL}/?error=database_not_connected`);
    }
    try {
      const { steamId, username, avatar } = req.user;
      const token = crypto.randomBytes(48).toString('hex');

      console.log(`User authenticated: ${steamId} (${username})`);

      await pool.query(
        `INSERT INTO players (steam_id, username, avatar) 
         VALUES ($1, $2, $3) 
         ON CONFLICT (steam_id) DO UPDATE 
         SET username = EXCLUDED.username, avatar = EXCLUDED.avatar`,
        [steamId, username, avatar]
      );
      
      await pool.query(
        `INSERT INTO web_sessions (token, steam_id, created_at) 
         VALUES ($1, $2, NOW()) 
         ON CONFLICT (steam_id) DO UPDATE 
         SET token = $1, created_at = NOW()`,
        [token, steamId]
      );

      refreshAllEmotes(steamId);
      
      const redirectUrl = `${FRONTEND_URL}/?token=${token}`;
      console.log(`Redirecting to: ${redirectUrl}`);
      res.redirect(redirectUrl);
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
    const player = await pool.query('SELECT username, balance, avatar, is_admin FROM players WHERE steam_id = $1', [steamId]);
    res.json({
      steamId: steamId,
      username: player.rows[0]?.username || 'Steam User',
      balance: parseFloat(player.rows[0]?.balance) || 0,
      avatar: player.rows[0]?.avatar || null,
      isAdmin: player.rows[0]?.is_admin || false
    });
  } catch (err) {
    console.error('Error fetching user:', err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/logout', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token && dbConnected) await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  res.json({ success: true });
});

// ============ PUBLIC ENDPOINTS ============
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

app.get('/api/public/b1count/:steamId', async (req, res) => {
  const steamId = req.params.steamId;
  if (!steamId) return res.status(400).json({ error: 'Missing steamId' });

  const forceRefresh = req.query.refresh === 'true';

  try {
    console.log(`Fetching B1 count for Steam ID: ${steamId} (force refresh: ${forceRefresh})`);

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

    const count = await countB1Emote(steamId);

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
    if (dbConnected) {
      const cached = await pool.query('SELECT b1_count FROM players WHERE steam_id = $1', [steamId]);
      return res.json({ count: parseInt(cached.rows[0]?.b1_count) || 0, steamId: steamId, cached: true });
    }
    res.status(200).json({ count: 0, steamId: steamId, error: err.message });
  }
});

app.get('/api/public/player-emotes/:steamId', async (req, res) => {
  const steamId = req.params.steamId;
  if (!steamId) return res.status(400).json({ error: 'Missing steamId' });

  const forceRefresh = req.query.refresh === 'true';

  try {
    if (!forceRefresh && dbConnected) {
      const cachedResult = await pool.query(
        'SELECT b1_last_synced FROM players WHERE steam_id = $1',
        [steamId]
      );
      const now = new Date();
      const cacheAge = cachedResult.rows[0]?.b1_last_synced
        ? now - new Date(cachedResult.rows[0].b1_last_synced)
        : Infinity;
      
      if (cachedResult.rows.length > 0 && cacheAge < 24 * 60 * 60 * 1000) {
        const emotesResult = await pool.query(
          'SELECT emote_name, count FROM player_emotes WHERE steam_id = $1 ORDER BY count DESC',
          [steamId]
        );
        
        if (emotesResult.rows.length > 0) {
          return res.json({
            steamId: steamId,
            emotes: emotesResult.rows,
            cached: true
          });
        }
      }
    }

    const emotesMap = await getAllEmotesFromInventory(steamId);
    const emotesArray = Array.from(emotesMap.entries()).map(([name, count]) => ({
      emote_name: name,
      count: count
    }));
    
    emotesArray.sort((a, b) => b.count - a.count);

    if (dbConnected) {
      await pool.query('DELETE FROM player_emotes WHERE steam_id = $1', [steamId]);
      
      for (const emote of emotesArray) {
        await pool.query(
          'INSERT INTO player_emotes (steam_id, emote_name, count) VALUES ($1, $2, $3)',
          [steamId, emote.emote_name, emote.count]
        );
      }
      
      const b1Count = emotesMap.get('B1') || 0;
      await pool.query(
        'UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2',
        [b1Count, steamId]
      );
    }

    res.json({
      steamId: steamId,
      emotes: emotesArray,
      cached: false
    });
  } catch (err) {
    console.error(`Error fetching emotes for ${steamId}:`, err.message);
    if (dbConnected) {
      const emotesResult = await pool.query(
        'SELECT emote_name, count FROM player_emotes WHERE steam_id = $1 ORDER BY count DESC',
        [steamId]
      );
      if (emotesResult.rows.length > 0) {
        return res.json({
          steamId: steamId,
          emotes: emotesResult.rows,
          cached: true,
          error: err.message
        });
      }
    }
    res.status(500).json({ error: err.message, steamId: steamId, emotes: [] });
  }
});

app.get('/api/public/top-emotes', async (req, res) => {
  if (!dbConnected) return res.json([]);
  const limit = parseInt(req.query.limit) || 20;
  
  try {
    const result = await pool.query(`
      SELECT emote_name, SUM(count) as total_count, COUNT(DISTINCT steam_id) as owners
      FROM player_emotes
      GROUP BY emote_name
      ORDER BY total_count DESC
      LIMIT $1
    `, [limit]);
    
    res.json(result.rows);
  } catch (err) {
    console.error('Top emotes error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ============ PACHINKO ENDPOINTS ============
app.post('/api/game/deduct-coins', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  // Rate limit: 10 requests per second per user
  if (!rateLimit(`deduct:${token}`, 1000, 10)) {
    return res.status(429).json({ error: 'Too many requests' });
  }
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { amount, reason } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    if (currentBalance < amount) throw new Error('Insufficient balance');
    const newBalance = currentBalance - amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, -amount, reason || 'game_bet']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message === 'Insufficient balance') return res.status(400).json({ error: 'Insufficient balance' });
    console.error('Deduct coins error:', err);
    res.status(500).json({ error: 'Failed to deduct coins' });
  } finally {
    client.release();
  }
});

app.post('/api/game/pachinko-score', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { score } = req.body;
  if (!score || score <= 0) return res.status(400).json({ error: 'Invalid score' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
    const newBalance = currentBalance + score;
    
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query(
      'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
      [steamId, score, 'pachinko_win']
    );
    await client.query(
      'INSERT INTO pachinko_scores (steam_id, score) VALUES ($1, $2)',
      [steamId, score]
    );
    
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance, score: score });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Pachinko score error:', err);
    res.status(500).json({ error: 'Failed to add score' });
  } finally {
    client.release();
  }
});

// ============ GAME ENDPOINTS ============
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
    console.error('Send error:', err);
    res.status(500).json({ error: 'Failed to send coins' });
  } finally {
    client.release();
  }
});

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
  
  // Rate limit: 1 spin per 2 seconds per user (prevents spam)
  if (!rateLimit(`spin:${token}`, 2000, 1)) {
    return res.status(429).json({ error: 'Too many requests' });
  }
  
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

// ============ DEBT CLICKER ENDPOINT ============
app.post('/api/game/clicker-claim', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { earned } = req.body;
  if (!earned || earned <= 0) return res.status(400).json({ error: 'Invalid amount' });
  
  // Rate limit: once per hour per user
  if (!rateLimit(`clicker:${steamId}`, 3600000, 1)) {
    return res.status(429).json({ error: 'Clicker already used recently. Try again later.' });
  }
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    if (player.rows.length === 0) {
      await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steamId]);
      player.rows.push({ balance: 0 });
    }
    
    const newBalance = parseFloat(player.rows[0].balance) + earned;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [steamId, earned, 'debt_clicker']);
    
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance, earned: earned });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Clicker claim error:', err);
    res.status(500).json({ error: 'Failed to claim earnings' });
  } finally {
    client.release();
  }
});

// ============ INVENTORY ENDPOINTS ============
app.get('/api/inventory', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    const result = await pool.query(`
      SELECT ui.id, ui.item_id, ui.quantity, ui.equipped, ui.acquired_at,
             i.name, i.type, i.rarity, i.description, i.image_url, i.color_data, i.game_class, i.properties
      FROM user_inventory ui
      JOIN items i ON ui.item_id = i.id
      WHERE ui.steam_id = $1
      ORDER BY i.rarity_order, i.name
    `, [steamId]);
    
    res.json({ inventory: result.rows });
  } catch (err) {
    console.error('Inventory fetch error:', err);
    res.status(500).json({ error: 'Failed to fetch inventory' });
  }
});

app.post('/api/inventory/equip', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { itemId } = req.body;
  if (!itemId) return res.status(400).json({ error: 'Missing item ID' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    // Verify user owns the item
    const ownsItem = await client.query(
      'SELECT item_id FROM user_inventory WHERE steam_id = $1 AND item_id = $2',
      [steamId, itemId]
    );
    if (ownsItem.rows.length === 0) {
      throw new Error('Item not found in inventory');
    }
    
    // Get item type
    const itemType = await client.query(
      'SELECT type FROM items WHERE id = $1',
      [itemId]
    );
    
    // Unequip all items of same type
    await client.query(
      `UPDATE user_inventory SET equipped = false 
       WHERE steam_id = $1 AND item_id IN (
         SELECT id FROM items WHERE type = $2
       )`,
      [steamId, itemType.rows[0].type]
    );
    
    // Equip new item
    await client.query(
      'UPDATE user_inventory SET equipped = true WHERE steam_id = $1 AND item_id = $2',
      [steamId, itemId]
    );
    
    await client.query('COMMIT');
    res.json({ success: true, equipped: itemId });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Equip error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/inventory/use', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  const { itemId } = req.body;
  if (!itemId) return res.status(400).json({ error: 'Missing item ID' });
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    // Get item details
    const item = await client.query(
      `SELECT i.*, ui.quantity 
       FROM user_inventory ui 
       JOIN items i ON ui.item_id = i.id 
       WHERE ui.steam_id = $1 AND ui.item_id = $2`,
      [steamId, itemId]
    );
    
    if (item.rows.length === 0) {
      throw new Error('Item not found');
    }
    
    if (item.rows[0].quantity < 1) {
      throw new Error('No items left');
    }
    
    const itemData = item.rows[0];
    
    // Handle consumable effects
    if (itemData.type === 'consumable') {
      const props = itemData.properties || {};
      
      await client.query(
        `INSERT INTO active_effects (steam_id, effect_type, multiplier, remaining_uses, expires_at)
         VALUES ($1, $2, $3, $4, NOW() + INTERVAL '1 hour')
         ON CONFLICT (steam_id, effect_type) DO UPDATE SET
           multiplier = EXCLUDED.multiplier,
           remaining_uses = active_effects.remaining_uses + EXCLUDED.remaining_uses,
           expires_at = GREATEST(active_effects.expires_at, EXCLUDED.expires_at)`,
        [steamId, 'coin_boost', props.multiplier || 2.0, props.duration || 10]
      );
    }
    
    // Decrease quantity
    await client.query(
      'UPDATE user_inventory SET quantity = quantity - 1 WHERE steam_id = $1 AND item_id = $2',
      [steamId, itemId]
    );
    
    // Remove if quantity is 0
    await client.query(
      'DELETE FROM user_inventory WHERE steam_id = $1 AND item_id = $2 AND quantity <= 0',
      [steamId, itemId]
    );
    
    await client.query('COMMIT');
    res.json({ success: true, used: itemId });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Use item error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.get('/api/inventory/effects', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Invalid token' });
  
  try {
    // Clean up expired effects
    await pool.query('DELETE FROM active_effects WHERE expires_at < NOW()');
    
    const result = await pool.query(
      'SELECT effect_type, multiplier, remaining_uses, expires_at FROM active_effects WHERE steam_id = $1',
      [steamId]
    );
    
    res.json({ effects: result.rows });
  } catch (err) {
    console.error('Fetch effects error:', err);
    res.status(500).json({ error: 'Failed to fetch effects' });
  }
});

// ============ WEBSOCKET TOURNAMENT SYSTEM ============
const tournaments = new Map(); // roomId -> { players: Map, scores: Map, startTime, endTime, prizePool }
const userConnections = new Map(); // steamId -> ws

wss.on('connection', (ws) => {
  ws.on('message', async (message) => {
    try {
      const data = JSON.parse(message);
      
      if (data.type === 'auth') {
        // Authenticate WebSocket connection
        const steamId = await getUserFromToken(data.token);
        if (steamId) {
          ws.steamId = steamId;
          userConnections.set(steamId, ws);
          ws.send(JSON.stringify({ type: 'auth_success', steamId }));
        } else {
          ws.send(JSON.stringify({ type: 'auth_error', error: 'Invalid token' }));
        }
      }
      
      else if (data.type === 'join_tournament' && ws.steamId) {
        let roomId = data.roomId || 'global';
        
        if (!tournaments.has(roomId)) {
          tournaments.set(roomId, {
            players: new Map(),
            scores: new Map(),
            startTime: Date.now(),
            endTime: Date.now() + 300000, // 5 minutes
            prizePool: 0
          });
        }
        
        const room = tournaments.get(roomId);
        
        if (!room.players.has(ws.steamId)) {
          // Deduct entry fee (100 coins)
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [ws.steamId]);
            const currentBalance = parseFloat(player.rows[0]?.balance) || 0;
            
            if (currentBalance < 100) {
              ws.send(JSON.stringify({ type: 'tournament_error', error: 'Insufficient balance' }));
              return;
            }
            
            await client.query('UPDATE players SET balance = balance - 100 WHERE steam_id = $1', [ws.steamId]);
            await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [ws.steamId, -100, 'tournament_entry']);
            await client.query('COMMIT');
            
            room.prizePool += 100;
            room.players.set(ws.steamId, ws);
            room.scores.set(ws.steamId, 0);
            
            broadcastTournament(roomId);
            ws.send(JSON.stringify({ type: 'tournament_joined', roomId, prizePool: room.prizePool }));
          } catch (err) {
            await client.query('ROLLBACK');
            ws.send(JSON.stringify({ type: 'tournament_error', error: 'Failed to join tournament' }));
          } finally {
            client.release();
          }
        }
      }
      
      else if (data.type === 'leave_tournament' && ws.steamId) {
        const roomId = data.roomId || 'global';
        const room = tournaments.get(roomId);
        if (room) {
          room.players.delete(ws.steamId);
          room.scores.delete(ws.steamId);
          broadcastTournament(roomId);
        }
      }
      
      else if (data.type === 'submit_score' && ws.steamId) {
        for (const [roomId, room] of tournaments) {
          if (room.players.has(ws.steamId)) {
            const currentScore = room.scores.get(ws.steamId) || 0;
            room.scores.set(ws.steamId, currentScore + (data.score || 0));
            broadcastTournament(roomId);
            break;
          }
        }
      }
      
      else if (data.type === 'get_tournaments') {
        const tournamentList = Array.from(tournaments.entries()).map(([roomId, room]) => ({
          roomId,
          playerCount: room.players.size,
          prizePool: room.prizePool,
          timeLeft: Math.max(0, room.endTime - Date.now())
        }));
        ws.send(JSON.stringify({ type: 'tournament_list', tournaments: tournamentList }));
      }
      
    } catch (e) {
      console.error('WebSocket message error:', e);
    }
  });
  
  ws.on('close', () => {
    if (ws.steamId) {
      userConnections.delete(ws.steamId);
      
      // Remove player from all tournaments
      for (const [roomId, room] of tournaments) {
        if (room.players.has(ws.steamId)) {
          room.players.delete(ws.steamId);
          room.scores.delete(ws.steamId);
          broadcastTournament(roomId);
        }
      }
    }
  });
});

function broadcastTournament(roomId) {
  const room = tournaments.get(roomId);
  if (!room) return;
  
  const leaderboard = Array.from(room.scores.entries())
    .map(([steamId, score]) => ({ steamId, score }))
    .sort((a, b) => b.score - a.score);
  
  const message = JSON.stringify({
    type: 'tournament_update',
    roomId,
    leaderboard,
    prizePool: room.prizePool,
    timeLeft: Math.max(0, room.endTime - Date.now()),
    playerCount: room.players.size
  });
  
  room.players.forEach((ws) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  });
}

// Tournament end check - runs every 10 seconds
setInterval(async () => {
  const now = Date.now();
  
  for (const [roomId, room] of tournaments) {
    if (now >= room.endTime && room.players.size > 0) {
      const leaderboard = Array.from(room.scores.entries())
        .map(([steamId, score]) => ({ steamId, score }))
        .sort((a, b) => b.score - a.score);
      
      const winners = [];
      const client = await pool.connect();
      
      try {
        await client.query('BEGIN');
        
        // Create tournament record
        const tournamentResult = await client.query(
          `INSERT INTO tournaments (name, prize_pool, started_at, ended_at)
           VALUES ($1, $2, to_timestamp($3), NOW())
           RETURNING id`,
          [roomId, room.prizePool, Math.floor(room.startTime / 1000)]
        );
        const tournamentId = tournamentResult.rows[0].id;
        
        // Prize distribution: 50%, 30%, 20%
        const prizes = [
          { rank: 1, percentage: 0.5 },
          { rank: 2, percentage: 0.3 },
          { rank: 3, percentage: 0.2 }
        ];
        
        for (let i = 0; i < Math.min(3, leaderboard.length); i++) {
          const winner = leaderboard[i];
          const prize = Math.floor(room.prizePool * prizes[i].percentage);
          
          await client.query(
            'UPDATE players SET balance = balance + $1 WHERE steam_id = $2',
            [prize, winner.steamId]
          );
          
          await client.query(
            'INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)',
            [winner.steamId, prize, 'tournament_win']
          );
          
          await client.query(
            `INSERT INTO tournament_participants (tournament_id, steam_id, score, rank, prize_earned)
             VALUES ($1, $2, $3, $4, $5)`,
            [tournamentId, winner.steamId, winner.score, i + 1, prize]
          );
          
          winners.push({
            steamId: winner.steamId,
            score: winner.score,
            rank: i + 1,
            prize
          });
        }
        
        // Record other participants
        for (let i = 3; i < leaderboard.length; i++) {
          const participant = leaderboard[i];
          await client.query(
            `INSERT INTO tournament_participants (tournament_id, steam_id, score, rank, prize_earned)
             VALUES ($1, $2, $3, $4, 0)`,
            [tournamentId, participant.steamId, participant.score, i + 1]
          );
        }
        
        await client.query('COMMIT');
        
        // Notify all players
        const endMessage = JSON.stringify({
          type: 'tournament_end',
          roomId,
          winners,
          prizePool: room.prizePool
        });
        
        room.players.forEach((ws) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(endMessage);
          }
        });
        
        console.log(`Tournament ${roomId} ended. Prize pool: ${room.prizePool}. Winners: ${winners.length}`);
        
      } catch (err) {
        await client.query('ROLLBACK');
        console.error('Tournament end error:', err);
      } finally {
        client.release();
      }
      
      tournaments.delete(roomId);
    }
  }
}, 10000);

// ============ PRIVATE ADMIN ENDPOINTS ============
function requireApiKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== API_SECRET) return res.status(401).json({ error: 'Invalid API key' });
  next();
}

app.post('/api/private/refresh-emotes', requireApiKey, async (req, res) => {
  const { steam_id } = req.body;
  if (!steam_id) return res.status(400).json({ error: 'Missing steam_id' });
  
  try {
    const result = await refreshAllEmotes(steam_id);
    if (result) {
      res.json({ 
        success: true, 
        steam_id: steam_id,
        b1_count: result.b1Count,
        total_emotes: result.emotesMap.size
      });
    } else {
      res.status(500).json({ error: 'Failed to refresh emotes' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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

app.post('/api/private/set-b1', requireApiKey, async (req, res) => {
  const { steam_id, count } = req.body;
  if (!steam_id || typeof count !== 'number') return res.status(400).json({ error: 'Invalid parameters' });
  await pool.query('UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2', [count, steam_id]);
  res.json({ success: true });
});

app.post('/api/private/set-b1-classid', requireApiKey, async (req, res) => {
  const { classid } = req.body;
  if (!classid) return res.status(400).json({ error: 'Missing classid' });
  
  try {
    await pool.query(
      `INSERT INTO app_config (key, value, description) 
       VALUES ('b1_classid', $1, 'ClassID for the :B1: Steam emote from Summer Getaway badge')
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [classid]
    );
    res.json({ success: true, classid });
  } catch (err) {
    console.error('Failed to update B1 classid:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/private/add-shop-item', requireApiKey, async (req, res) => {
  const { name, type, price, description, image_url, color_data, rarity } = req.body;
  if (!name || !type || !price) return res.status(400).json({ error: 'Missing required fields' });
  
  try {
    const result = await pool.query(
      `INSERT INTO shop_items (name, type, price, description, image_url, color_data, rarity)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [name, type, price, description || null, image_url || null, color_data || null, rarity || 'Common']
    );
    res.json({ success: true, item: result.rows[0] });
  } catch (err) {
    console.error('Failed to add shop item:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/private/add-inventory-item', requireApiKey, async (req, res) => {
  const { steam_id, item_id, quantity } = req.body;
  if (!steam_id || !item_id) return res.status(400).json({ error: 'Missing required fields' });
  
  try {
    await pool.query(
      `INSERT INTO user_inventory (steam_id, item_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (steam_id, item_id) DO UPDATE SET quantity = user_inventory.quantity + $3`,
      [steam_id, item_id, quantity || 1]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Failed to add inventory item:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============ HEALTH CHECK ============
app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    db: dbConnected ? 'connected' : 'disconnected',
    tournaments: tournaments.size,
    websocket_clients: wss.clients.size
  });
});

app.get('/', (req, res) => {
  res.json({ message: 'CrabCoin API Server', db: dbConnected ? 'connected' : 'disconnected' });
});

// ============ START SERVER ============
server.listen(PORT, () => {
  console.log(`✓ Server running on port ${PORT}`);
  console.log(`✓ Frontend: ${FRONTEND_URL}`);
  console.log(`✓ Database: ${dbConnected ? 'Connected' : 'Disconnected'}`);
  console.log(`✓ Steam Callback URL: ${STEAM_CALLBACK_URL}`);
  console.log(`✓ WebSocket server running on port ${PORT}`);
});
