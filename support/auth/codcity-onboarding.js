'use strict';
const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const PURPOSE = 'codcity-pending-identity-v1';

function createCodcityOnboarding({ pool, crypto, hash, encrypt, decrypt, resolveAccount,
  cleanEmail, normalizeEmail, hashPassword, verifyPassword, emailAccount, saveIdentity,
  saveTokens, mintLaunch, twoFactorState, decryptTotp, verifyTotp, consumeRecoveryKey, rateLimit = () => true,
  recordLogin = (client, id) => client.query('UPDATE players SET last_login_at = NOW() WHERE steam_id = $1', [id]) }) {
  async function existing(db, user) {
    try { return await resolveAccount(db, user); }
    catch (err) { if (err.code === 'ACCOUNT_REQUIRED') return null; throw err; }
  }
  const decode = row => JSON.parse(decrypt(row.identity_cipher, PURPOSE));
  async function profile(db, row) {
    const { user } = decode(row);
    const accountId = await existing(db, user);
    const account = accountId ? (await db.query('SELECT password_hash, email, totp_enabled_at, banned_at FROM players WHERE steam_id = $1 AND deleted_at IS NULL', [accountId])).rows[0] : null;
    if (account?.banned_at) throw fail('This account is suspended.', 403);
    return { provider: user.provider, name: user.username || 'Player',
      step: !account ? 'register' : !account.password_hash || !account.email ? 'setup' : account.totp_enabled_at ? 'two_factor' : 'continue' };
  }
  async function stage(user, tokenSet = {}, clientState) {
    if (!['steam', 'xbox'].includes(user.provider)) throw fail('This provider cannot start Cod.City registration.');
    if (!TOKEN.test(String(clientState || ''))) throw fail('Start sign-in on Cod.City.', 401);
    if (!rateLimit(`codcity-stage:${hash(`${user.provider}:${user.providerUserId}`)}`, 15 * 60 * 1000, 10)) throw fail('Too many sign-ins. Try again later.', 429);
    const ticket = crypto.randomBytes(32).toString('base64url');
    await pool.query('DELETE FROM codcity_identity_intents WHERE expires_at < NOW() - INTERVAL \'1 day\'');
    await pool.query(
      `INSERT INTO codcity_identity_intents (claim_hash, identity_cipher, client_state_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '15 minutes')`,
      [hash(ticket), encrypt(JSON.stringify({ user, tokenSet }), PURPOSE), hash(clientState)]
    );
    return ticket;
  }
  async function claim(ticket, clientState) {
    if (!TOKEN.test(String(ticket || '')) || !TOKEN.test(String(clientState || ''))) throw fail('This sign-in has expired. Start again.', 401);
    const session = crypto.randomBytes(32).toString('base64url');
    const result = await pool.query(
      `UPDATE codcity_identity_intents SET claim_hash = NULL, session_hash = $2
       WHERE claim_hash = $1 AND client_state_hash = $3 AND used_at IS NULL AND expires_at > NOW()
       RETURNING *`, [hash(ticket), hash(session), hash(clientState)]
    );
    if (!result.rows.length) throw fail('This sign-in has expired. Start again.', 401);
    return { session, profile: await profile(pool, result.rows[0]) };
  }
  async function status(session) {
    if (!TOKEN.test(String(session || ''))) throw fail('Start sign-in again.', 401);
    const result = await pool.query('SELECT * FROM codcity_identity_intents WHERE session_hash = $1 AND used_at IS NULL AND expires_at > NOW()', [hash(session)]);
    if (!result.rows.length) throw fail('This sign-in has expired. Start again.', 401);
    return profile(pool, result.rows[0]);
  }
  async function complete(session, input = {}) {
    if (!TOKEN.test(String(session || ''))) throw fail('Start sign-in again.', 401);
    const client = await pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `SELECT * FROM codcity_identity_intents WHERE session_hash = $1
         AND used_at IS NULL AND expires_at > NOW() FOR UPDATE`, [hash(session)]
      );
      const intent = result.rows[0];
      if (!intent || intent.attempts >= 10) throw fail('This sign-in has expired. Start again.', 401);
      await client.query('UPDATE codcity_identity_intents SET attempts = attempts + 1 WHERE id = $1', [intent.id]);
      const { user, tokenSet } = decode(intent);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`identity:${user.provider}:${user.providerUserId}`]);
      let accountId = await existing(client, user);
      const knownIdentity = Boolean(accountId);
      const email = cleanEmail(input.email);
      const mode = String(input.mode || 'register');
      const recentPassword = intent.account_id && intent.password_verified_at
        && Date.now() - new Date(intent.password_verified_at).getTime() < 5 * 60 * 1000;
      if (!accountId && mode === 'login') {
        if (recentPassword) accountId = intent.account_id;
        else {
          if (!rateLimit(`codcity-password:${hash(normalizeEmail(email) || '')}`, 15 * 60 * 1000, 20)) throw fail('Too many sign-in attempts. Try again later.', 429);
          const account = email ? (await client.query(
            'SELECT steam_id, password_hash FROM players WHERE email_normalized = $1 AND deleted_at IS NULL LIMIT 1', [normalizeEmail(email)]
          )).rows[0] : null;
          if (!account?.password_hash || !verifyPassword(input.password, account.password_hash)) {
            await client.query('COMMIT'); committed = true;
            throw fail('Invalid email or password.', 401);
          }
          accountId = account.steam_id;
          await client.query('UPDATE codcity_identity_intents SET account_id = $2, password_verified_at = NOW() WHERE id = $1', [intent.id, accountId]);
        }
      }
      let account = accountId ? (await client.query(
        'SELECT password_hash, email, banned_at, deleted_at FROM players WHERE steam_id = $1 FOR UPDATE', [accountId]
      )).rows[0] : null;
      if (accountId && (!account || account.banned_at || account.deleted_at)) throw fail('This account is unavailable.', 403);
      if (accountId) {
        const factor = await twoFactorState(client, accountId);
        if (factor.enabled) {
          const code = String(input.code || '').trim();
          if (!code) {
            await client.query('COMMIT'); committed = true;
            return { requiresTwoFactor: true };
          }
          if (!rateLimit(`codcity-factor:${hash(accountId)}`, 15 * 60 * 1000, 20)) throw fail('Too many verification attempts. Try again later.', 429);
          const counter = /^\d{6}$/.test(code.replace(/\s/g, ''))
            ? verifyTotp(decryptTotp(factor.secretCipher), code, { window: 1, lastCounter: factor.lastCounter }) : null;
          const recovery = counter === null && await consumeRecoveryKey(client, accountId, code);
          if (counter === null && !recovery) {
            await client.query('COMMIT'); committed = true;
            throw fail('Invalid authenticator code or recovery key.', 401);
          }
          if (counter !== null) await client.query('UPDATE players SET totp_last_counter = $2 WHERE steam_id = $1', [accountId, counter]);
        }
      }
      const setup = knownIdentity && (!account.password_hash || !account.email);
      if (!accountId || setup) {
        if (mode !== (setup ? 'setup' : 'register')) throw fail('Create your Illicit ID to continue.');
        if (!email) throw fail('Enter a valid email address.');
        let passwordHash;
        try { passwordHash = hashPassword(input.password); }
        catch (err) { throw fail(err.message); }
        const normalized = normalizeEmail(email);
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`recovery-email:${normalized}`]);
        const owner = await emailAccount(client, normalized, email);
        if (owner && owner !== accountId) throw fail('That email already has an Illicit ID. Sign in to link this account.', 409);
        const login = `player_${crypto.randomBytes(8).toString('hex')}`;
        if (!accountId) {
          accountId = `local:${crypto.randomUUID()}`;
          const base = String(user.username || 'Player').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 20) || 'Player';
          const duplicate = await client.query('SELECT steam_id FROM players WHERE lower(username) = lower($1) LIMIT 1', [base]);
          const display = duplicate.rows.length ? `${base}_${crypto.randomBytes(4).toString('hex')}` : base;
          await client.query(
            `INSERT INTO players (steam_id, username, avatar, login_username, login_username_normalized, email, email_normalized, password_hash, password_updated_at, last_login_at)
             VALUES ($1, $2, $3, $4, $4, $5, $6, $7, NOW(), NOW())`,
            [accountId, display, user.avatar || null, login, email, normalized, passwordHash]
          );
        } else {
          await client.query(
            `UPDATE players SET email = $2, email_normalized = $3, password_hash = $4,
             login_username = COALESCE(login_username, $5), login_username_normalized = COALESCE(login_username_normalized, $5), password_updated_at = NOW() WHERE steam_id = $1`,
            [accountId, email, normalized, passwordHash, login]
          );
        }
        await saveIdentity(client, accountId, { provider: 'local', providerUserId: accountId.startsWith('local:') ? accountId.slice(6) : accountId, username: login, email });
      }
      if (!knownIdentity) await resolveAccount(client, user, { linkAccountId: accountId });
      await saveIdentity(client, accountId, user);
      await saveTokens(client, accountId, user.provider, tokenSet);
      // Use the established account sign-in path before advancing last_login_at
      // so this new entry point cannot bypass normal inactivity processing.
      await recordLogin(client, accountId, user, { preserveProfile: !knownIdentity });
      const url = await mintLaunch(accountId, client);
      await client.query('UPDATE codcity_identity_intents SET used_at = NOW(), identity_cipher = NULL, session_hash = NULL WHERE id = $1', [intent.id]);
      await client.query('COMMIT'); committed = true;
      return { success: true, url };
    } finally {
      if (!committed) await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  }
  return { stage, claim, status, complete };
}
module.exports = { createCodcityOnboarding };
