'use strict';

const MAX_RECOVERY_EMAILS = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function recoveryEmailAccount(db, normalized, raw) {
  const result = await db.query(
    `SELECT p.steam_id FROM players p
     WHERE p.deleted_at IS NULL AND (
       p.email_normalized = $1 OR lower(p.email) = $2 OR EXISTS (
         SELECT 1 FROM account_recovery_emails e
         WHERE e.account_id = p.steam_id AND e.email_normalized = $1 AND e.verified_at IS NOT NULL
       )
     ) ORDER BY p.created_at ASC LIMIT 1`, [normalized, raw]
  );
  return result.rows[0]?.steam_id || null;
}

function registerRecoveryEmailRoutes(app, { pool, requireUser, ensureSchema, setNoStore, rateLimit,
  enabled, cleanEmail, normalizeEmail, hash, crypto, sendEmail, logEndpointError }) {
  app.post('/api/me/recovery-emails', requireUser, async (req, res) => {
    setNoStore(res);
    if (!enabled) return res.status(503).json({ error: 'Email delivery is not configured yet.' });
    if (!rateLimit(`recovery-email-send:${req.steamId}`, 60 * 60 * 1000, 6)
      || !rateLimit(`recovery-email-send-ip:${req.ip}`, 60 * 60 * 1000, 20)) return res.status(429).json({ error: 'Try again later.' });
    const email = cleanEmail(req.body?.email);
    if (!email) return res.status(400).json({ error: 'Enter a valid email address.' });
    const normalized = normalizeEmail(email);
    const client = await pool.connect();
    let record;
    const code = String(crypto.randomInt(100000, 1000000));
    const digest = hash(`recovery-email:${req.steamId}:${normalized}:${code}`);
    try {
      await ensureSchema();
      await client.query('BEGIN');
      await client.query('SELECT steam_id FROM players WHERE steam_id = $1 FOR UPDATE', [req.steamId]);
      const owner = await recoveryEmailAccount(client, normalized, email);
      if (owner && owner !== req.steamId) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'That email is already used by another account.' });
      }
      const rows = await client.query('SELECT id, email_normalized, verified_at FROM account_recovery_emails WHERE account_id = $1', [req.steamId]);
      const existing = rows.rows.find(row => row.email_normalized === normalized);
      if (existing?.verified_at) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'That recovery email is already verified.' });
      }
      if (!existing && rows.rows.length >= MAX_RECOVERY_EMAILS) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `You can add up to ${MAX_RECOVERY_EMAILS} recovery emails.` });
      }
      record = (await client.query(
        `INSERT INTO account_recovery_emails (account_id, email, email_normalized, verification_hash, expires_at)
         VALUES ($1, $2, $3, $4, NOW() + INTERVAL '15 minutes')
         ON CONFLICT (account_id, email_normalized) DO UPDATE
         SET verification_hash = EXCLUDED.verification_hash, expires_at = EXCLUDED.expires_at, attempts = 0
         RETURNING id`, [req.steamId, email, normalized, digest]
      )).rows[0];
      await client.query('COMMIT');
      await sendEmail(email, '', { verificationCode: code });
      return res.json({ success: true, id: record.id, expiresInMinutes: 15 });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (record) await pool.query('UPDATE account_recovery_emails SET verification_hash = NULL WHERE id = $1 AND verification_hash = $2', [record.id, digest]).catch(() => {});
      logEndpointError(req, err, 'Recovery email delivery failed');
      return res.status(502).json({ error: 'Could not send the verification email. Try again later.' });
    } finally { client.release(); }
  });

  app.post('/api/me/recovery-emails/:id/verify', requireUser, async (req, res) => {
    setNoStore(res);
    const code = String(req.body?.code || '').trim();
    if (!UUID.test(req.params.id) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Enter the six-digit code.' });
    if (!rateLimit(`recovery-email-verify:${req.steamId}`, 15 * 60 * 1000, 20)) return res.status(429).json({ error: 'Try again later.' });
    const client = await pool.connect();
    try {
      await ensureSchema();
      await client.query('BEGIN');
      const result = await client.query(
        `SELECT * FROM account_recovery_emails WHERE id = $1 AND account_id = $2
         AND verified_at IS NULL AND expires_at > NOW() FOR UPDATE`, [req.params.id, req.steamId]
      );
      const row = result.rows[0];
      const actual = hash(`recovery-email:${req.steamId}:${row?.email_normalized || ''}:${code}`);
      if (!row?.verification_hash || row.attempts >= 5
        || row.verification_hash.length !== actual.length
        || !crypto.timingSafeEqual(Buffer.from(row.verification_hash), Buffer.from(actual))) {
        if (row) await client.query('UPDATE account_recovery_emails SET attempts = attempts + 1 WHERE id = $1', [row.id]);
        await client.query('COMMIT');
        return res.status(400).json({ error: 'Invalid or expired verification code.' });
      }
      // Serialize claims across accounts, including concurrent verifications.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`recovery-email:${row.email_normalized}`]);
      const owner = await recoveryEmailAccount(client, row.email_normalized, row.email);
      if (owner && owner !== req.steamId) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'That email is already used by another account.' });
      }
      await client.query('UPDATE account_recovery_emails SET verified_at = NOW(), verification_hash = NULL, expires_at = NULL WHERE id = $1', [row.id]);
      await client.query('COMMIT');
      return res.json({ success: true });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      logEndpointError(req, err, 'Recovery email verification failed');
      return res.status(err.code === '23505' ? 409 : 500).json({ error: 'Could not verify this recovery email.' });
    } finally { client.release(); }
  });

  app.delete('/api/me/recovery-emails/:id', requireUser, async (req, res) => {
    setNoStore(res);
    if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Invalid recovery email.' });
    const client = await pool.connect();
    let committed = false;
    try {
      await ensureSchema();
      await client.query('BEGIN');
      const row = await client.query('DELETE FROM account_recovery_emails WHERE id = $1 AND account_id = $2 RETURNING email', [req.params.id, req.steamId]);
      if (!row.rows.length) return res.status(404).json({ error: 'Recovery email not found.' });
      await client.query("UPDATE account_recovery_challenges SET used_at = NOW() WHERE account_id = $1 AND method = 'email' AND used_at IS NULL", [req.steamId]);
      await client.query('COMMIT');
      committed = true;
      return res.json({ success: true });
    } catch (err) {
      logEndpointError(req, err, 'Recovery email removal failed');
      return res.status(500).json({ error: 'Could not remove this recovery email.' });
    } finally {
      if (!committed) await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });
}

module.exports = { MAX_RECOVERY_EMAILS, recoveryEmailAccount, registerRecoveryEmailRoutes };
