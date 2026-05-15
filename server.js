const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

const {
  DATABASE_URL,
  STEAM_API_KEY,
  STEAM_CALLBACK_URL,
  STEAM_REALM,
  FRONTEND_URL = 'https://illicit.page',
  API_SECRET,
  SESSION_SECRET,
  NODE_ENV = 'production'
} = process.env;

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  connectionTimeoutMillis: 10000,
  max: 20
});

let dbConnected = false;
pool.connect((err, client, release) => {
  if (err) console.error('❌ DB connection failed:', err.message);
  else { dbConnected = true; console.log('✅ Database connected'); release(); }
});
pool.on('error', (err) => console.error('DB error:', err.message));

app.set('trust proxy', 1);
app.use(cors({ origin: FRONTEND_URL, credentials: true }));
app.use(express.json({ limit: '64kb' }));
app.use(session({
  store: new pgSession({ pool, tableName: 'session', createTableIfMissing: true }),
  secret: SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { secure: NODE_ENV === 'production', httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000, sameSite: 'lax' }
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
  done(null, { steamId, username: profile.displayName, avatar });
}));

const isValidSteamId = (id) => /^\d{17}$/.test(String(id));
const getBearerToken = (req) => req.headers.authorization?.split(' ')[1] || req.query.token;

async function getUserFromToken(token) {
  if (!token || !dbConnected) return null;
  const res = await pool.query('SELECT steam_id FROM web_sessions WHERE token = $1 AND created_at > NOW() - INTERVAL \'7 days\'', [token]);
  return res.rows[0]?.steam_id || null;
}

async function getB1ClassId() {
  try {
    const res = await pool.query('SELECT value FROM app_config WHERE key = $1', ['b1_classid']);
    return res.rows[0]?.value || '515054177';
  } catch { return '515054177'; }
}

async function fetchUserInventory(steamId, startAssetId = null) {
  const url = `https://steamcommunity.com/inventory/${steamId}/245070/1/` + (startAssetId ? `?start_assetid=${startAssetId}` : '');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function getAllEmotesFromInventory(steamId, retry = 0) {
  const B1_CLASSID = await getB1ClassId();
  const emotesMap = new Map();
  let startAssetId = null, more = true;
  while (more) {
    try {
      const data = await fetchUserInventory(steamId, startAssetId);
      if (!data.assets?.length) break;
      const descriptions = new Map(data.descriptions?.map(d => [d.classid, d]) || []);
      for (const asset of data.assets) {
        const desc = descriptions.get(asset.classid);
        if (desc && desc.type === 'Steam Emoticon') {
          const name = (desc.name || desc.market_hash_name || `emote_${asset.classid}`).replace(/[^a-zA-Z0-9]/g, '_');
          const amount = parseInt(asset.amount) || 1;
          emotesMap.set(name, (emotesMap.get(name) || 0) + amount);
        }
      }
      more = data.more === 1;
      if (more) startAssetId = data.last_assetid;
    } catch (err) {
      if (retry < 3) { await new Promise(r => setTimeout(r, 1000)); return getAllEmotesFromInventory(steamId, retry + 1); }
      break;
    }
  }
  return emotesMap;
}

async function countB1Emote(steamId, retry = 0) {
  const B1_CLASSID = await getB1ClassId();
  let total = 0, startAssetId = null, more = true;
  const seen = new Set();
  while (more) {
    try {
      const data = await fetchUserInventory(steamId, startAssetId);
      if (!data.assets?.length) break;
      for (const asset of data.assets) {
        const key = `${asset.classid}_${asset.instanceid || asset.assetid}`;
        if (asset.classid === B1_CLASSID && !seen.has(key)) {
          seen.add(key);
          total += parseInt(asset.amount) || 1;
        }
      }
      more = data.more === 1;
      if (more) startAssetId = data.last_assetid;
    } catch (err) {
      if (retry < 3) { await new Promise(r => setTimeout(r, 1000)); return countB1Emote(steamId, retry + 1); }
      break;
    }
  }
  return total;
}

async function refreshAllEmotes(steamId) {
  if (!dbConnected) return null;
  try {
    const emotesMap = await getAllEmotesFromInventory(steamId);
    const b1Count = emotesMap.get('B1') || 0;
    await pool.query('UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2', [b1Count, steamId]);
    await pool.query('DELETE FROM player_emotes WHERE steam_id = $1', [steamId]);
    for (const [name, count] of emotesMap) {
      await pool.query('INSERT INTO player_emotes (steam_id, emote_name, count) VALUES ($1, $2, $3)', [steamId, name, count]);
    }
    return { emotesMap, b1Count };
  } catch { return null; }
}

app.get('/auth/steam', passport.authenticate('steam'));
app.get('/auth/steam/callback', passport.authenticate('steam', { failureRedirect: `${FRONTEND_URL}/?error=auth_failed` }), async (req, res) => {
  if (!dbConnected) return res.redirect(`${FRONTEND_URL}/?error=database_not_connected`);
  try {
    const { steamId, username, avatar } = req.user;
    const token = crypto.randomBytes(48).toString('hex');
    await pool.query(`INSERT INTO players (steam_id, username, avatar) VALUES ($1,$2,$3) ON CONFLICT (steam_id) DO UPDATE SET username=$2, avatar=$3`, [steamId, username, avatar]);
    await pool.query(`INSERT INTO web_sessions (token, steam_id) VALUES ($1,$2) ON CONFLICT (steam_id) DO UPDATE SET token=$1, created_at=NOW()`, [token, steamId]);
    refreshAllEmotes(steamId);
    res.redirect(`${FRONTEND_URL}/?token=${token}`);
  } catch { res.redirect(`${FRONTEND_URL}/?error=login_failed`); }
});

app.get('/api/me', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const player = await pool.query('SELECT username, balance, avatar, is_admin FROM players WHERE steam_id = $1', [steamId]);
  res.json({
    steamId,
    username: player.rows[0]?.username || 'Steam User',
    balance: parseFloat(player.rows[0]?.balance) || 0,
    avatar: player.rows[0]?.avatar || null,
    isAdmin: player.rows[0]?.is_admin || false
  });
});

app.post('/api/logout', async (req, res) => {
  const token = getBearerToken(req);
  if (token && dbConnected) await pool.query('DELETE FROM web_sessions WHERE token = $1', [token]);
  res.json({ success: true });
});

app.post('/api/game/deduct-coins', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const { amount, reason } = req.body;
  if (!amount || amount <= 0 || amount > 1000000) return res.status(400).json({ error: 'Invalid amount' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const balance = parseFloat(player.rows[0]?.balance) || 0;
    if (balance < amount) throw new Error('Insufficient balance');
    const newBalance = balance - amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1,$2,$3)', [steamId, -amount, reason || 'game_bet']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: err.message });
  } finally { client.release(); }
});

app.post('/api/game/pachinko-score', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  let { score } = req.body;
  if (!score || score <= 0) return res.status(400).json({ error: 'Invalid score' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const effect = await client.query('SELECT multiplier, remaining_uses FROM active_effects WHERE steam_id = $1 AND effect_type = $2 AND expires_at > NOW() AND remaining_uses > 0', [steamId, 'coin_boost']);
    let multiplier = 1.0;
    if (effect.rows.length) {
      multiplier = parseFloat(effect.rows[0].multiplier);
      await client.query('UPDATE active_effects SET remaining_uses = remaining_uses - 1 WHERE steam_id = $1 AND effect_type = $2', [steamId, 'coin_boost']);
    }
    const boosted = Math.floor(score * multiplier);
    await client.query('UPDATE players SET balance = balance + $1 WHERE steam_id = $2', [boosted, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1,$2,$3)', [steamId, boosted, 'pachinko_win']);
    await client.query('INSERT INTO pachinko_scores (steam_id, score) VALUES ($1,$2)', [steamId, boosted]);
    const newBal = await client.query('SELECT balance FROM players WHERE steam_id = $1', [steamId]);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: parseFloat(newBal.rows[0].balance), score: boosted });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

app.post('/api/game/send', async (req, res) => {
  const token = getBearerToken(req);
  const sender = await getUserFromToken(token);
  if (!sender) return res.status(401).json({ error: 'Unauthorized' });
  const { recipientSteamId, amount } = req.body;
  if (!isValidSteamId(recipientSteamId) || amount <= 0) return res.status(400).json({ error: 'Invalid recipient or amount' });
  if (sender === recipientSteamId) return res.status(400).json({ error: 'Cannot send to yourself' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const senderRow = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [sender]);
    let senderBal = parseFloat(senderRow.rows[0]?.balance) || 0;
    if (senderBal < amount) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = balance - $1 WHERE steam_id = $2', [amount, sender]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1,$2,$3)', [sender, -amount, 'user_transfer']);
    await client.query(`INSERT INTO players (steam_id) VALUES ($1) ON CONFLICT (steam_id) DO NOTHING`, [recipientSteamId]);
    await client.query('UPDATE players SET balance = balance + $1 WHERE steam_id = $2', [amount, recipientSteamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1,$2,$3)', [recipientSteamId, amount, 'user_transfer']);
    const newSenderBal = await client.query('SELECT balance FROM players WHERE steam_id = $1', [sender]);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: parseFloat(newSenderBal.rows[0].balance) });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: err.message });
  } finally { client.release(); }
});

app.get('/api/game/daily-spin', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const spin = await pool.query('SELECT last_spin FROM daily_spins WHERE steam_id = $1', [steamId]);
  const lastSpin = spin.rows[0]?.last_spin ? new Date(spin.rows[0].last_spin) : null;
  const canSpin = !lastSpin || (Date.now() - lastSpin.getTime()) >= 24 * 60 * 60 * 1000;
  res.json({ canSpin, lastSpin });
});

app.post('/api/game/daily-spin', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const spin = await client.query('SELECT last_spin, spin_count, total_won FROM daily_spins WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const lastSpin = spin.rows[0]?.last_spin ? new Date(spin.rows[0].last_spin) : null;
    if (lastSpin && (Date.now() - lastSpin.getTime()) < 24 * 60 * 60 * 1000) {
      return res.status(429).json({ error: 'Already spun today' });
    }
    const reward = Math.floor(Math.random() * (500 - 10 + 1) + 10);
    const isJackpot = Math.random() < 0.01;
    const finalReward = isJackpot ? reward * 5 : reward;
    await client.query('UPDATE players SET balance = balance + $1 WHERE steam_id = $2', [finalReward, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1,$2,$3)', [steamId, finalReward, 'daily_spin']);
    const newCount = (spin.rows[0]?.spin_count || 0) + 1;
    const newTotal = (spin.rows[0]?.total_won || 0) + finalReward;
    await client.query(`INSERT INTO daily_spins (steam_id, last_spin, spin_count, total_won) VALUES ($1, NOW(), $2, $3) ON CONFLICT (steam_id) DO UPDATE SET last_spin = NOW(), spin_count = $2, total_won = $3`, [steamId, newCount, newTotal]);
    const newBal = await client.query('SELECT balance FROM players WHERE steam_id = $1', [steamId]);
    await client.query('COMMIT');
    res.json({ success: true, reward: finalReward, isJackpot, newBalance: parseFloat(newBal.rows[0].balance) });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

app.post('/api/game/clicker-claim', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const { earned } = req.body;
  if (!earned || earned <= 0) return res.status(400).json({ error: 'Invalid amount' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const effect = await client.query('SELECT multiplier FROM active_effects WHERE steam_id = $1 AND effect_type = $2 AND expires_at > NOW() AND remaining_uses > 0', [steamId, 'coin_boost']);
    let multiplier = 1.0;
    if (effect.rows.length) {
      multiplier = parseFloat(effect.rows[0].multiplier);
      await client.query('UPDATE active_effects SET remaining_uses = remaining_uses - 1 WHERE steam_id = $1 AND effect_type = $2', [steamId, 'coin_boost']);
    }
    const boosted = Math.floor(earned * multiplier);
    await client.query('UPDATE players SET balance = balance + $1 WHERE steam_id = $2', [boosted, steamId]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1,$2,$3)', [steamId, boosted, 'debt_clicker']);
    const newBal = await client.query('SELECT balance FROM players WHERE steam_id = $1', [steamId]);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: parseFloat(newBal.rows[0].balance), earned: boosted });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

app.get('/api/inventory', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const inv = await pool.query(`
    SELECT ui.id, ui.item_id, ui.quantity, ui.equipped, ui.acquired_at,
           i.name, i.type, i.rarity, i.description, i.image_url, i.color_data, i.game_class, i.properties
    FROM user_inventory ui JOIN items i ON ui.item_id = i.id
    WHERE ui.steam_id = $1 ORDER BY i.rarity_order, i.name
  `, [steamId]);
  res.json({ inventory: inv.rows });
});

app.post('/api/inventory/equip', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const { itemId } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const itemType = await client.query('SELECT type FROM items WHERE id = $1', [itemId]);
    if (!itemType.rows.length) throw new Error('Item not found');
    await client.query(`UPDATE user_inventory SET equipped = false WHERE steam_id = $1 AND item_id IN (SELECT id FROM items WHERE type = $2)`, [steamId, itemType.rows[0].type]);
    await client.query(`UPDATE user_inventory SET equipped = true WHERE steam_id = $1 AND item_id = $2`, [steamId, itemId]);
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

app.post('/api/inventory/use', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const { itemId } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const item = await client.query(`SELECT i.*, ui.quantity FROM user_inventory ui JOIN items i ON ui.item_id = i.id WHERE ui.steam_id = $1 AND ui.item_id = $2`, [steamId, itemId]);
    if (!item.rows.length || item.rows[0].quantity < 1) throw new Error('Item not available');
    if (item.rows[0].type === 'consumable') {
      const props = item.rows[0].properties || {};
      await client.query(`INSERT INTO active_effects (steam_id, effect_type, multiplier, remaining_uses, expires_at) VALUES ($1, 'coin_boost', $2, $3, NOW() + INTERVAL '1 hour') ON CONFLICT (steam_id, effect_type) DO UPDATE SET multiplier = EXCLUDED.multiplier, remaining_uses = active_effects.remaining_uses + EXCLUDED.remaining_uses, expires_at = GREATEST(active_effects.expires_at, EXCLUDED.expires_at)`, [steamId, props.multiplier || 2.0, props.duration || 10]);
    }
    await client.query(`UPDATE user_inventory SET quantity = quantity - 1 WHERE steam_id = $1 AND item_id = $2`, [steamId, itemId]);
    await client.query(`DELETE FROM user_inventory WHERE steam_id = $1 AND item_id = $2 AND quantity <= 0`, [steamId, itemId]);
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

app.get('/api/inventory/effects', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  await pool.query('DELETE FROM active_effects WHERE expires_at < NOW()');
  const effects = await pool.query('SELECT effect_type, multiplier, remaining_uses, expires_at FROM active_effects WHERE steam_id = $1', [steamId]);
  res.json({ effects: effects.rows });
});

app.get('/api/shop/items', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const items = await pool.query('SELECT * FROM shop_items WHERE available = true ORDER BY price');
  res.json(items.rows);
});

app.post('/api/shop/buy', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const { shop_item_id } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const shopItem = await client.query('SELECT * FROM shop_items WHERE id = $1 AND available = true FOR UPDATE', [shop_item_id]);
    if (!shopItem.rows.length) throw new Error('Item not found');
    const { price, item_id, name } = shopItem.rows[0];
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    const balance = parseFloat(player.rows[0]?.balance) || 0;
    if (balance < price) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = balance - $1 WHERE steam_id = $2', [price, steamId]);
    await client.query(`INSERT INTO user_inventory (steam_id, item_id, quantity) VALUES ($1, $2, 1) ON CONFLICT (steam_id, item_id) DO UPDATE SET quantity = user_inventory.quantity + 1`, [steamId, item_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1,$2,$3)', [steamId, -price, `purchased_${name}`]);
    const newBal = await client.query('SELECT balance FROM players WHERE steam_id = $1', [steamId]);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: parseFloat(newBal.rows[0].balance) });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: err.message });
  } finally { client.release(); }
});

app.get('/api/public/leaderboard', async (req, res) => {
  if (!dbConnected) return res.json([]);
  const limit = Math.min(parseInt(req.query.limit) || 100, 250);
  const rows = await pool.query(`SELECT steam_id, username, balance, b1_count FROM players WHERE hide_from_leaderboard = false ORDER BY balance DESC LIMIT $1`, [limit]);
  res.json(rows.rows);
});

app.get('/api/public/global-stats', async (req, res) => {
  if (!dbConnected) return res.json({ total_coins: 0, total_b1: 0 });
  const stats = await pool.query(`SELECT COALESCE(SUM(balance),0) as total_coins, COALESCE(SUM(b1_count),0) as total_b1 FROM players WHERE hide_from_leaderboard = false`);
  res.json({ total_coins: parseFloat(stats.rows[0].total_coins), total_b1: parseInt(stats.rows[0].total_b1) });
});

app.get('/api/public/b1count/:steamId', async (req, res) => {
  const { steamId } = req.params;
  if (!isValidSteamId(steamId)) return res.status(400).json({ error: 'Invalid steamId' });
  const forceRefresh = req.query.refresh === 'true';
  if (!forceRefresh && dbConnected) {
    const cached = await pool.query('SELECT b1_count, b1_last_synced FROM players WHERE steam_id = $1', [steamId]);
    const cacheAge = cached.rows[0]?.b1_last_synced ? Date.now() - new Date(cached.rows[0].b1_last_synced).getTime() : Infinity;
    if (cached.rows.length && cacheAge < 24 * 60 * 60 * 1000) {
      return res.json({ count: parseInt(cached.rows[0].b1_count) || 0, steamId, cached: true });
    }
  }
  const count = await countB1Emote(steamId);
  if (dbConnected) await pool.query('UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2', [count, steamId]);
  res.json({ count, steamId, cached: false });
});

app.get('/api/public/player-emotes/:steamId', async (req, res) => {
  const { steamId } = req.params;
  if (!isValidSteamId(steamId)) return res.status(400).json({ error: 'Invalid steamId' });
  const forceRefresh = req.query.refresh === 'true';
  if (!forceRefresh && dbConnected) {
    const cached = await pool.query('SELECT b1_last_synced FROM players WHERE steam_id = $1', [steamId]);
    const cacheAge = cached.rows[0]?.b1_last_synced ? Date.now() - new Date(cached.rows[0].b1_last_synced).getTime() : Infinity;
    if (cacheAge < 24 * 60 * 60 * 1000) {
      const emotes = await pool.query('SELECT emote_name, count FROM player_emotes WHERE steam_id = $1 ORDER BY count DESC', [steamId]);
      if (emotes.rows.length) return res.json({ steamId, emotes: emotes.rows, cached: true });
    }
  }
  const emotesMap = await getAllEmotesFromInventory(steamId);
  const emotesArray = Array.from(emotesMap.entries()).map(([name, count]) => ({ emote_name: name, count }));
  emotesArray.sort((a,b) => b.count - a.count);
  if (dbConnected) {
    await pool.query('DELETE FROM player_emotes WHERE steam_id = $1', [steamId]);
    for (const e of emotesArray) await pool.query('INSERT INTO player_emotes (steam_id, emote_name, count) VALUES ($1,$2,$3)', [steamId, e.emote_name, e.count]);
    const b1Count = emotesMap.get('B1') || 0;
    await pool.query('UPDATE players SET b1_count = $1, b1_last_synced = NOW() WHERE steam_id = $2', [b1Count, steamId]);
  }
  res.json({ steamId, emotes: emotesArray, cached: false });
});

app.get('/api/public/top-emotes', async (req, res) => {
  if (!dbConnected) return res.json([]);
  const limit = Math.min(parseInt(req.query.limit) || 20, 100);
  const rows = await pool.query(`SELECT emote_name, SUM(count) as total_count, COUNT(DISTINCT steam_id) as owners FROM player_emotes GROUP BY emote_name ORDER BY total_count DESC LIMIT $1`, [limit]);
  res.json(rows.rows);
});

app.get('/api/lottery/current', async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const draw = await pool.query(`SELECT * FROM lottery_draws WHERE draw_date > NOW() ORDER BY draw_date LIMIT 1`);
  if (!draw.rows.length) return res.json({ draw: null, tickets_remaining: 1000, ticket_price: 50, jackpot: 50000 });
  const ticketsSold = await pool.query('SELECT COUNT(*) FROM lottery_tickets WHERE draw_id = $1', [draw.rows[0].id]);
  const remaining = 1000 - parseInt(ticketsSold.rows[0].count);
  res.json({ draw: draw.rows[0], tickets_remaining: remaining, ticket_price: draw.rows[0].ticket_price, jackpot: draw.rows[0].jackpot });
});

app.post('/api/lottery/buy', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const { draw_id, numbers } = req.body;
  if (!draw_id || !numbers?.length) return res.status(400).json({ error: 'Invalid ticket' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const draw = await client.query('SELECT ticket_price FROM lottery_draws WHERE id = $1 AND draw_date > NOW() FOR UPDATE', [draw_id]);
    if (!draw.rows.length) throw new Error('Draw ended');
    const price = draw.rows[0].ticket_price;
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steamId]);
    if ((player.rows[0]?.balance || 0) < price) throw new Error('Insufficient balance');
    await client.query('UPDATE players SET balance = balance - $1 WHERE steam_id = $2', [price, steamId]);
    await client.query('INSERT INTO lottery_tickets (draw_id, steam_id, numbers) VALUES ($1,$2,$3)', [draw_id, steamId, JSON.stringify(numbers)]);
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: err.message });
  } finally { client.release(); }
});

function requireApiKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== API_SECRET) return res.status(401).json({ error: 'Invalid API key' });
  next();
}

app.post('/api/private/refresh-emotes', requireApiKey, async (req, res) => {
  const { steam_id } = req.body;
  if (!steam_id) return res.status(400).json({ error: 'Missing steam_id' });
  const result = await refreshAllEmotes(steam_id);
  if (result) res.json({ success: true, steam_id, b1_count: result.b1Count, total_emotes: result.emotesMap.size });
  else res.status(500).json({ error: 'Failed to refresh emotes' });
});

app.post('/api/private/add', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const { steam_id, amount, reason } = req.body;
  if (!steam_id || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid parameters' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steam_id]);
    if (!player.rows.length) await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steam_id]);
    const newBalance = (parseFloat(player.rows[0]?.balance) || 0) + amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1,$2,$3)', [steam_id, amount, reason || 'admin_add']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to add balance' });
  } finally { client.release(); }
});

app.post('/api/private/deduct', requireApiKey, async (req, res) => {
  if (!dbConnected) return res.status(503).json({ error: 'Database not connected' });
  const { steam_id, amount, reason } = req.body;
  if (!steam_id || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid parameters' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const player = await client.query('SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE', [steam_id]);
    if (!player.rows.length) await client.query('INSERT INTO players (steam_id) VALUES ($1)', [steam_id]);
    const current = parseFloat(player.rows[0]?.balance) || 0;
    if (current < amount) throw new Error('Insufficient balance');
    const newBalance = current - amount;
    await client.query('UPDATE players SET balance = $1 WHERE steam_id = $2', [newBalance, steam_id]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1,$2,$3)', [steam_id, -amount, reason || 'admin_deduct']);
    await client.query('COMMIT');
    res.json({ success: true, new_balance: newBalance });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: err.message });
  } finally { client.release(); }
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
  await pool.query(`INSERT INTO app_config (key, value, description) VALUES ('b1_classid', $1, 'ClassID for :B1: emote') ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`, [classid]);
  res.json({ success: true, classid });
});

app.post('/api/private/add-shop-item', requireApiKey, async (req, res) => {
  const { name, type, price, description, image_url, color_data, rarity, item_id } = req.body;
  if (!name || !type || !price) return res.status(400).json({ error: 'Missing required fields' });
  const result = await pool.query(`INSERT INTO shop_items (name, type, price, description, image_url, color_data, rarity, item_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [name, type, price, description || null, image_url || null, color_data || null, rarity || 'Common', item_id || null]);
  res.json({ success: true, item: result.rows[0] });
});

app.post('/api/private/create-item', requireApiKey, async (req, res) => {
  const { name, type, rarity, description, image_url, color_data, game_class, properties } = req.body;
  if (!name || !type) return res.status(400).json({ error: 'Missing required fields' });
  const result = await pool.query(`INSERT INTO items (name, type, rarity, description, image_url, color_data, game_class, properties) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [name, type, rarity || 'Common', description || null, image_url || null, color_data || null, game_class || null, properties || null]);
  res.json({ success: true, item: result.rows[0] });
});

app.get('/api/friends', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const friends = await pool.query(`
    SELECT f.friend_steam_id, p.username, p.avatar, p.balance, p.b1_count
    FROM friends f JOIN players p ON f.friend_steam_id = p.steam_id
    WHERE f.steam_id = $1 AND f.status = 'accepted'
    UNION
    SELECT f.steam_id, p.username, p.avatar, p.balance, p.b1_count
    FROM friends f JOIN players p ON f.steam_id = p.steam_id
    WHERE f.friend_steam_id = $1 AND f.status = 'accepted'
  `, [steamId]);
  res.json(friends.rows);
});

app.post('/api/friends/add', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const { friendSteamId } = req.body;
  if (!friendSteamId) return res.status(400).json({ error: 'Missing friend Steam ID' });
  await pool.query(`INSERT INTO friends (steam_id, friend_steam_id, status) VALUES ($1, $2, 'pending') ON CONFLICT DO NOTHING`, [steamId, friendSteamId]);
  res.json({ success: true });
});

app.delete('/api/friends/remove', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const { friendSteamId } = req.body;
  await pool.query(`DELETE FROM friends WHERE (steam_id = $1 AND friend_steam_id = $2) OR (steam_id = $2 AND friend_steam_id = $1)`, [steamId, friendSteamId]);
  res.json({ success: true });
});

app.get('/api/settings', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const row = await pool.query('SELECT settings FROM user_settings WHERE steam_id = $1', [steamId]);
  res.json({ settings: row.rows[0]?.settings || {} });
});

app.post('/api/settings', async (req, res) => {
  const token = getBearerToken(req);
  const steamId = await getUserFromToken(token);
  if (!steamId) return res.status(401).json({ error: 'Unauthorized' });
  const { settings } = req.body;
  await pool.query(`INSERT INTO user_settings (steam_id, settings) VALUES ($1, $2) ON CONFLICT (steam_id) DO UPDATE SET settings = $2, updated_at = NOW()`, [steamId, JSON.stringify(settings)]);
  res.json({ success: true });
});

app.get('/health', (req, res) => res.json({ status: 'ok', db: dbConnected ? 'connected' : 'disconnected' }));
app.get('/', (req, res) => res.json({ message: 'CrabCoin API Server', db: dbConnected ? 'connected' : 'disconnected' }));

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Frontend: ${FRONTEND_URL}`);
  console.log(`Database: ${dbConnected ? 'Connected' : 'Disconnected'}`);
  console.log(`Steam callback: ${STEAM_CALLBACK_URL}`);
});
