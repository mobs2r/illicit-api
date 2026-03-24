// =============================================================================
// CrabCoin API — server.js
// Currency backend for Crab Quest (crab.quest).
// Exposes public endpoints for the website, private endpoints for game servers,
// and optional Steam OpenID authentication.
// =============================================================================

const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');

const app = express();

// =============================================================================
// CORS
// Only allow requests from known frontend domains. Requests without an Origin
// header (e.g. server-to-server curl calls) are permitted so that game servers
// can reach the /api/private/* routes without a browser context.
// =============================================================================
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
    // Allow requests with no origin (e.g. curl, server-side calls)
    if (!origin) return callback(null, true);
    if (allowedDomains.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      console.log(`Blocked request from: ${origin}`);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true // Required for session cookies during Steam auth flow
}));

app.use(express.json());

// =============================================================================
// ENVIRONMENT VARIABLES
// DATABASE_URL and API_SECRET are required for the app to function.
// STEAM_API_KEY is optional — if absent, Steam auth routes return 503 instead
// of crashing the process, so the rest of the API remains fully available.
// =============================================================================
const API_SECRET         = process.env.API_SECRET;
const DATABASE_URL       = process.env.DATABASE_URL;
const SESSION_SECRET     = process.env.SESSION_SECRET;
const STEAM_API_KEY      = process.env.STEAM_API_KEY;
const STEAM_CALLBACK_URL = process.env.STEAM_CALLBACK_URL;
const STEAM_REALM        = process.env.STEAM_REALM;
const FRONTEND_URL       = process.env.FRONTEND_URL;

// Hard-fail on truly required variables — the app cannot function without them
if (!API_SECRET || !DATABASE_URL) {
  console.error('FATAL: Missing required environment variables (API_SECRET, DATABASE_URL)');
  process.exit(1);
}

// Soft-warn on optional Steam variables — app continues without them
if (!STEAM_API_KEY) {
  console.warn('WARNING: STEAM_API_KEY is not set — Steam authentication routes will be unavailable');
}

console.log('Environment variables loaded');

// =============================================================================
// SESSION & PASSPORT
// Sessions are used only during the Steam OpenID redirect flow. The session
// secret falls back to a random value if SESSION_SECRET is not set, which
// means sessions won't survive a process restart — fine for stateless deploys
// where tokens are stored in the database instead.
// =============================================================================
app.use(session({
  secret: SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production', // HTTPS-only in production
    maxAge: 7 * 24 * 60 * 60 * 1000               // 7-day session lifetime
  }
}));

app.use(passport.initialize());
app.use(passport.session());

// Store the full user object in the session (no DB lookup on deserialize)
passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

// =============================================================================
// DATABASE
// Uses a connection pool against a PostgreSQL-compatible database (Supabase).
// SSL is enabled with rejectUnauthorized: false to support self-signed certs
// common in managed database providers.
// =============================================================================
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// Verify connectivity at startup — logs a clear error if the DB is unreachable
pool.connect((err, client, release) => {
  if (err) {
    console.error('Database connection failed:', err.stack);
  } else {
    console.log('✅ Connected to Supabase database');
    release();
  }
});

// =============================================================================
// AUTHENTICATION HELPERS
// isGameServerRequest — validates the X-Api-Key header against API_SECRET.
//   Used by all /api/private/* routes.
// isWebsiteRequest    — checks that the request Origin is in allowedDomains.
//   Used by all /api/public/* routes to prevent third-party scraping.
// isAdmin             — async DB lookup to check if a Steam ID is in admins.
// =============================================================================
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

// =============================================================================
// PUBLIC ENDPOINTS — accessible from allowed website origins only
// These endpoints are read-only and do not require authentication beyond the
// Origin check. They are safe to call from client-side JavaScript.
// =============================================================================

// GET /api/public/balance/:steamId
// Returns the CrabCoin balance and display name for a given Steam ID.
// Returns { balance: 0, username: null } for unknown players rather than 404.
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

// GET /api/public/leaderboard
// Returns the top 100 players by balance, excluding anyone in hidden_players.
// The LEFT JOIN + IS NULL pattern efficiently filters hidden entries.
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

// GET /api/public/search/:query
// Case-insensitive search across username and steam_id. Hidden players are
// excluded. Returns up to 20 results ordered by balance descending.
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

// POST /api/public/link-cbox
// Links a cbox.ws chat account to the authenticated player's Steam account.
// Requires a valid session token (from Steam login) in the Authorization header
// or ?token query param, plus cbox_username and cbox_user_id in the body.
// Uses upsert so re-linking updates the existing record.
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
    // Validate the session token and check it hasn't expired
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

// GET /api/public/cbox-account/:steamId
// Returns the linked cbox.ws account for a given Steam ID, or { linked: false }
// if no account has been linked yet.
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

// =============================================================================
// PRIVATE ENDPOINTS — accessible from game servers only (X-Api-Key header)
// These endpoints mutate player balances and must never be called from the
// browser. Authentication is via the API_SECRET shared secret.
// =============================================================================

// GET /api/private/balance/:steamId
// Returns the player's balance. Auto-creates a zero-balance record if the
// player has never been seen before (first time a player joins the server).
app.get('/api/private/balance/:steamId', async (req, res) => {
  if (!isGameServerRequest(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    let result = await pool.query(
      'SELECT balance FROM players WHERE steam_id = $1',
      [req.params.steamId]
    );

    // Auto-register new players with a zero balance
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

// POST /api/private/deduct
// Deducts `amount` CrabCoins from a player's balance atomically.
// Body: { steam_id, amount, reason, game_server, username }
// Returns 400 with current balance if the player has insufficient funds.
// The entire operation runs inside a transaction to prevent race conditions.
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

    // Upsert the player record, keeping the username fresh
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

    // Check balance before deducting to return a helpful error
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

    // Record the transaction with a negative amount to indicate a deduction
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

// POST /api/private/add
// Adds `amount` CrabCoins to a player's balance atomically.
// Body: { steam_id, amount, reason, game_server, username }
// Auto-creates the player record if they don't exist yet.
// The entire operation runs inside a transaction for consistency.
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

    // Upsert the player record, keeping the username fresh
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

    // Record the transaction with a positive amount to indicate a credit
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

// POST /api/private/hide-player
// Adds a player to the hidden_players table, removing them from the public
// leaderboard and search results. Idempotent — re-hiding updates the reason.
// Body: { steam_id, reason? }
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

// POST /api/private/unhide-player
// Removes a player from the hidden_players table, making them visible again
// on the leaderboard and in search results.
// Body: { steam_id }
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

// =============================================================================
// STEAM AUTHENTICATION
// Uses passport-steam (OpenID 2.0). The strategy and routes are only registered
// when STEAM_API_KEY is present. Without it, both routes return 503 so callers
// get a clear error rather than a 500 crash.
// Flow: GET /auth/steam → Steam login page → GET /auth/steam/callback
//       → upsert player + create session token → redirect to FRONTEND_URL
// =============================================================================
if (STEAM_API_KEY) {
  passport.use(new SteamStrategy({
    returnURL: STEAM_CALLBACK_URL,
    realm: STEAM_REALM,
    apiKey: STEAM_API_KEY
  }, (identifier, profile, done) => {
    // Extract the numeric Steam ID from the OpenID identifier URL
    const steamId = identifier.split('/').pop();
    return done(null, {
      steamId: steamId,
      username: profile.displayName,
      avatar: profile._json.avatarfull
    });
  }));

  // Redirect the user to Steam's login page
  app.get('/auth/steam', passport.authenticate('steam'));

  // Steam redirects back here after login
  app.get('/auth/steam/callback',
    passport.authenticate('steam', { failureRedirect: '/' }),
    async (req, res) => {
      try {
        const { steamId, username } = req.user;

        // Generate a secure random token to use as a session identifier
        const token = crypto.randomBytes(48).toString('hex');

        // Upsert the player record so the username stays current
        await pool.query(`
          INSERT INTO players (steam_id, username)
          VALUES ($1, $2)
          ON CONFLICT (steam_id) DO UPDATE
          SET username = EXCLUDED.username
        `, [steamId, username]);

        // Upsert the web session — one active token per Steam account
        await pool.query(`
          INSERT INTO web_sessions (steam_id, token, created_at)
          VALUES ($1, $2, NOW())
          ON CONFLICT (steam_id) DO UPDATE
          SET token = $2, created_at = NOW()
        `, [steamId, token]);

        // Send the token to the frontend via query string
        res.redirect(`${FRONTEND_URL}?token=${token}`);

      } catch (error) {
        console.error('Steam callback error:', error);
        res.redirect('/?error=login_failed');
      }
    }
  );
} else {
  // Graceful degradation — return 503 instead of crashing
  app.get('/auth/steam', (req, res) => {
    res.status(503).json({ error: 'Steam authentication is not configured' });
  });
  app.get('/auth/steam/callback', (req, res) => {
    res.status(503).json({ error: 'Steam authentication is not configured' });
  });
}

// =============================================================================
// SESSION ENDPOINTS — token-based, used by the website frontend
// =============================================================================

// GET /api/me
// Returns the authenticated player's profile. Accepts the session token via
// Authorization: Bearer <token> header or ?token query param.
// Also returns isAdmin so the frontend can show admin UI conditionally.
app.get('/api/me', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1] || req.query.token;

  if (!token) {
    return res.status(401).json({ error: 'No token provided' });
  }

  try {
    // Look up the session and verify it hasn't expired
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

// POST /api/logout
// Invalidates the session token by deleting it from web_sessions.
// Accepts the token via Authorization: Bearer <token> header.
app.post('/api/logout', async (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) {
    await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  }
  res.json({ success: true });
});

// =============================================================================
// HEALTH CHECK
// Used by Railway and uptime monitors to verify the process is alive.
// Does not check database connectivity — use /api/private/balance for that.
// =============================================================================
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// =============================================================================
// START SERVER
// =============================================================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n========================================`);
  console.log(`🦀 CrabCoin API Server Running`);
  console.log(`========================================`);
  console.log(`Port: ${PORT}`);
  console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(`Steam auth: ${STEAM_API_KEY ? 'enabled' : 'disabled (STEAM_API_KEY not set)'}`);
  console.log(`========================================\n`);
});
