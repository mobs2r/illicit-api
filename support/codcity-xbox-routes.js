'use strict';
const crypto = require('node:crypto');
const { TOKEN_PROVIDER, SCOPE, ENDPOINTS, microsoftRequest } = require('./codcity-xbox-licenses');
const STATE = /^cxl_[A-Za-z0-9_-]{43}$/;
const CODE = /^[A-Za-z0-9_-]{43}$/;
const bad = message => Object.assign(new Error(message), { statusCode: 503 });

function xboxGrantStore({ pool, encrypt, decrypt }) {
  async function get(accountId) {
    const row = (await pool.query('SELECT access_token_cipher FROM oauth_tokens WHERE provider = $1 AND account_id = $2', [TOKEN_PROVIDER, accountId])).rows[0];
    if (!row?.access_token_cipher) return null;
    try { return { ...JSON.parse(decrypt(row.access_token_cipher)), cipher: row.access_token_cipher }; } catch { return null; }
  }
  async function save(accountId, grant) {
    const result = await pool.query(
      `INSERT INTO oauth_tokens (provider, account_id, access_token_cipher, expires_at, scopes)
       SELECT $1, p.steam_id, $3, $4, $5 FROM players p
       WHERE p.steam_id = $2 AND p.banned_at IS NULL AND p.deleted_at IS NULL
         AND EXISTS (SELECT 1 FROM codcity_links l WHERE l.account_id = p.steam_id AND l.linked_at IS NOT NULL AND l.unlinked_at IS NULL)
       ON CONFLICT (provider, account_id) DO UPDATE SET access_token_cipher = EXCLUDED.access_token_cipher,
         expires_at = EXCLUDED.expires_at, scopes = EXCLUDED.scopes, updated_at = NOW()
       RETURNING account_id`,
      [TOKEN_PROVIDER, accountId, encrypt(JSON.stringify(grant)), new Date(grant.expiresAt), grant.scopes]);
    if (!result.rows.length) throw bad('This Cod.City link is no longer active.');
  }
  // Refresh never resurrects a credential deleted by a concurrent disconnect.
  async function refresh(accountId, grant, previous) {
    const current = await get(accountId);
    if (!current || current.refreshToken !== previous.refreshToken || current.accessToken !== previous.accessToken) throw bad('Xbox license consent was disconnected.');
    const result = await pool.query(
      `UPDATE oauth_tokens SET access_token_cipher = $3, expires_at = $4, updated_at = NOW()
       WHERE provider = $1 AND account_id = $2 AND access_token_cipher = $5 RETURNING account_id`,
      [TOKEN_PROVIDER, accountId, encrypt(JSON.stringify(grant)), new Date(grant.expiresAt), current.cipher]);
    // Ciphertext uses randomized encryption; perform CAS against the stored
    // ciphertext instead of attempting to encrypt the same value twice.
    if (!result.rows.length) throw bad('Xbox license consent changed. Connect again.');
  }
  async function remove(accountId) {
    await pool.query('DELETE FROM oauth_tokens WHERE provider = $1 AND account_id = $2', [TOKEN_PROVIDER, accountId]);
  }
  return { get, save, refresh, remove };
}

function registerXboxLicenseRoutes(app, { service, store, requireCodcityKey, accountForLink,
  setNoStore, accountAvailable, returnUrl, apiOrigin, rateLimit, request = microsoftRequest,
  now = Date.now } = {}) {
  const tickets = new Map();
  const hash = text => crypto.createHash('sha256').update(text).digest('hex');
  let destination;
  try {
    destination = new URL(returnUrl);
    if (destination.protocol !== 'https:' || destination.username || destination.password) destination = null;
  } catch {}
  function back(res, result) {
    if (!destination) return res.status(503).send('Cod.City is not configured.');
    const url = new URL(destination); url.hash = `xbox_license=${result}`;
    return res.redirect(url.href);
  }
  function states(req) { return req.session.codcityXboxLicenseStates ||= {}; }
  app.get('/api/integrations/codcity/licenses/:linkId', requireCodcityKey, async (req, res) => {
    setNoStore(res);
    try {
      const account = await accountForLink(req, res); if (!account) return;
      res.json(await service.check(account.accountId, { includeCatalog: req.query?.catalog === '1' }));
    } catch { res.status(503).json(service.unavailable('service-unavailable')); }
  });
  app.post('/api/integrations/codcity/xbox-licenses/connect', requireCodcityKey, async (req, res) => {
    setNoStore(res);
    try {
      const account = await accountForLink(req, res); if (!account) return;
      if (!service.configured || !destination) throw bad('Xbox license verification is not configured.');
      if (!rateLimit(`codcity-xbox-consent:${account.accountId}`, 60000, 4)) return res.status(429).json({ error: 'Try again shortly.' });
      for (const [key, value] of tickets) if (value.expiresAt <= now()) tickets.delete(key);
      if (tickets.size >= 1000) throw bad('Try again shortly.');
      const ticket = crypto.randomBytes(32).toString('base64url');
      tickets.set(hash(ticket), { accountId: account.accountId, expiresAt: now() + 120000 });
      res.json({ url: `${apiOrigin}/auth/codcity/xbox-licenses?ticket=${ticket}` });
    } catch { res.status(503).json({ error: 'Xbox license verification is not configured or temporarily unavailable.' }); }
  });
  app.delete('/api/integrations/codcity/xbox-licenses/:linkId', requireCodcityKey, async (req, res) => {
    setNoStore(res);
    try {
      const account = await accountForLink(req, res); if (!account) return;
      await store.remove(account.accountId); service.invalidate(account.accountId);
      res.json({ disconnected: true });
    } catch { res.status(503).json({ error: 'Could not disconnect Xbox license access.' }); }
  });
  app.get('/auth/codcity/xbox-licenses', async (req, res) => {
    setNoStore(res);
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    const entry = CODE.test(ticket) ? tickets.get(hash(ticket)) : null;
    if (CODE.test(ticket)) tickets.delete(hash(ticket));
    try {
      if (!entry || entry.expiresAt <= now() || !service.configured || !await accountAvailable(entry.accountId)) return back(res, 'failed');
      const current = states(req);
      for (const [key, value] of Object.entries(current)) if (value.createdAt + 600000 <= now()) delete current[key];
      if (Object.keys(current).length >= 5) return back(res, 'failed');
      const state = 'cxl_' + crypto.randomBytes(32).toString('base64url'), verifier = crypto.randomBytes(48).toString('base64url');
      current[state] = { accountId: entry.accountId, verifier, createdAt: now() };
      const url = new URL('https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize');
      for (const [key, value] of Object.entries({ client_id: service.clientId, redirect_uri: service.callbackUrl,
        response_type: 'code', scope: SCOPE, state, code_challenge_method: 'S256',
        code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), prompt: 'select_account' })) url.searchParams.set(key, value);
      res.redirect(url.href);
    } catch { back(res, 'failed'); }
  });
  // Install before the existing Microsoft/Graph callback. Ordinary sign-in is
  // unchanged; only our own session-bound, one-use state reaches this handler.
  app.get('/auth/xbox/callback', async (req, res, next) => {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (!state.startsWith('cxl_')) return next();
    setNoStore(res);
    const current = states(req), entry = current[state]; delete current[state];
    try {
      if (!STATE.test(state) || !entry || entry.createdAt + 600000 <= now() || req.query.error
          || !service.configured || !await accountAvailable(entry.accountId)) return back(res, 'failed');
      if (typeof req.query.code !== 'string' || !req.query.code || req.query.code.length > 8192) return back(res, 'failed');
      const data = await request(ENDPOINTS.oauth, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: service.clientId, client_secret: service.clientSecret,
          grant_type: 'authorization_code', code: req.query.code, redirect_uri: service.callbackUrl,
          code_verifier: entry.verifier }).toString() });
      const scopes = String(data.scope || '').toLowerCase().split(/\s+/);
      if (!data.access_token || !scopes.includes('xboxlive.signin') || !scopes.includes('xboxlive.offline_access')
          || !data.refresh_token || !Number.isFinite(Number(data.expires_in)) || Number(data.expires_in) <= 0) return back(res, 'failed');
      await store.save(entry.accountId, { accessToken: data.access_token, refreshToken: data.refresh_token,
        expiresAt: now() + Number(data.expires_in) * 1000, scopes: data.scope });
      service.invalidate(entry.accountId);
      // Credentials have been connected, not proof that any title is owned.
      return back(res, 'connected');
    } catch { return back(res, 'failed'); }
  });
}
module.exports = { registerXboxLicenseRoutes, xboxGrantStore };
