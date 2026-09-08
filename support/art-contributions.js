'use strict';
const catalog = require('./art-catalog.json');
const ARTWORK_REWARD = 50000;

function eligibleArtworks(artists, includeAdult = false) {
  const names = new Set(artists);
  return catalog.filter(work => names.has(work.artist) && (includeAdult || !work.adultOnly));
}

async function awardArtContributions(client, accountId, includeAdult = false) {
  // Caller owns the transaction. Lock the wallet before awarding, and keep the
  // artwork primary key forever so relinking/deletion cannot mint a second payout.
  const player = await client.query('SELECT steam_id FROM players WHERE steam_id = $1 AND deleted_at IS NULL FOR UPDATE', [accountId]);
  if (!player.rows.length) throw new Error('Account unavailable');
  const identities = await client.query(`
    SELECT b.artist FROM art_artist_bindings b
    JOIN auth_identities i ON i.provider = b.provider AND i.provider_user_id = b.provider_user_id
    WHERE i.account_id = $1 FOR SHARE OF b, i`, [accountId]);
  const works = eligibleArtworks(identities.rows.map(row => row.artist), includeAdult);
  let awarded = 0;
  for (const work of works) {
    const inserted = await client.query(`
      INSERT INTO art_contribution_rewards (artwork_id, artist, account_id, amount)
      VALUES ($1, $2, $3, $4) ON CONFLICT (artwork_id) DO NOTHING RETURNING artwork_id`,
    [work.id, work.artist, accountId, ARTWORK_REWARD]);
    if (inserted.rows.length) awarded++;
  }
  const coins = awarded * ARTWORK_REWARD;
  if (coins) {
    await client.query('UPDATE players SET balance = balance + $2 WHERE steam_id = $1', [accountId, coins]);
    await client.query('INSERT INTO transactions (steam_id, amount, reason) VALUES ($1, $2, $3)', [accountId, coins, 'art_contribution']);
  }
  return { eligible: works.length, awarded, coins };
}

function registerArtRoutes(app, deps) {
  const { pool, requireUser, requireApiKey, accountHasAdultAccess, invalidatePublicEconomyCache, clearPublicProfileCache } = deps;
  app.get('/api/art/contributions', async (req, res) => {
    const artists = [...new Set(catalog.filter(work => !work.adultOnly).map(work => work.artist))];
    try {
      const bindings = await pool.query(`
        SELECT b.artist, p.steam_id, p.username, p.uid
        FROM art_artist_bindings b
        JOIN auth_identities i ON i.provider = b.provider AND i.provider_user_id = b.provider_user_id
        JOIN players p ON p.steam_id = i.account_id
        WHERE p.deleted_at IS NULL`);
      const linked = new Map(bindings.rows.map(row => [row.artist, row]));
      res.json({ rewardPerArtwork: ARTWORK_REWARD, artists: artists.map(artist => ({
        artist, count: eligibleArtworks([artist]).length,
        profile: linked.has(artist) ? linked.get(artist) : null
      })).sort((a, b) => b.count - a.count || a.artist.localeCompare(b.artist)) });
    } catch (_) {
      res.status(503).json({ error: 'Art contributions need the continued-dev.sql update.' });
    }
  });

  app.post('/api/art/rewards/claim', requireUser, async (req, res) => {
    const includeAdult = req.body?.includeAdult === true;
    let client;
    try {
      if (includeAdult && !await accountHasAdultAccess(req.steamId)) return res.status(403).json({ error: 'Verified access required' });
      client = await pool.connect();
      await client.query('BEGIN');
      const result = await awardArtContributions(client, req.steamId, includeAdult);
      await client.query('COMMIT');
      invalidatePublicEconomyCache();
      clearPublicProfileCache(req.steamId);
      res.json(result);
    } catch (_) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      res.status(503).json({ error: 'Art rewards are unavailable. Check the continued-dev.sql update.' });
    } finally { client?.release(); }
  });

  // Curator approval is mandatory: matching mutable usernames is not proof.
  // Bind only a provider ID already linked through the site's verified OAuth flow.
  app.post('/api/admin/art/verify', requireApiKey, async (req, res) => {
    const artist = String(req.body.artist || '');
    const provider = String(req.body.provider || '');
    const providerUserId = String(req.body.providerUserId || '');
    if (!catalog.some(work => work.artist === artist) || !provider || !providerUserId) return res.status(400).json({ error: 'Choose a catalog artist and a verified OAuth identity' });
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const identity = await client.query('SELECT account_id FROM auth_identities WHERE provider = $1 AND provider_user_id = $2 FOR SHARE', [provider, providerUserId]);
      if (!identity.rows.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'The artist must link this OAuth identity first' });
      }
      const result = await client.query(`
        INSERT INTO art_artist_bindings (artist, provider, provider_user_id) VALUES ($1, $2, $3)
        ON CONFLICT (artist) DO NOTHING RETURNING artist`, [artist, provider, providerUserId]);
      await client.query('COMMIT');
      res.status(result.rows.length ? 201 : 409).json({ verified: result.rows.length > 0 });
    } catch (_) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      res.status(409).json({ error: 'Artist or identity already bound, or schema update required' });
    } finally { client?.release(); }
  });
}

module.exports = { ARTWORK_REWARD, eligibleArtworks, awardArtContributions, registerArtRoutes };
