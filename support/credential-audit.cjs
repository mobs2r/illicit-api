'use strict';

// Run only inside the existing Omerta environment. This audit never writes data
// or prints ciphertext, plaintext, keys, account identifiers, or connection URLs.
const crypto = require('node:crypto');

const sources = [
  ['oauth_tokens', 'access_token_cipher', 'oauth-token-v1'],
  ['oauth_tokens', 'refresh_token_cipher', 'oauth-token-v1'],
  ['chasterstrike_share_codes', 'share_code_cipher', 'oauth-token-v1'],
  ['chasterstrike_steam_connections', 'current_share_code_cipher', 'oauth-token-v1'],
  ['chasterstrike_steam_connections', 'game_auth_code_cipher', 'oauth-token-v1'],
  ['chasterstrike_x_bot', 'grant_cipher', 'oauth-token-v1'],
  ['external_api_connections', 'credential_cipher', 'oauth-token-v1'],
  ['locked_launch_configs', 'cs2_share_code_cipher', 'oauth-token-v1'],
  ['players', 'totp_secret_cipher', 'totp-secret-v1'],
  ['auth_totp_setups', 'secret_cipher', 'totp-secret-v1'],
  ['account_recovery_codes', 'code_cipher', 'account-recovery-code-v1'],
  ['codcity_identity_intents', 'identity_cipher', 'codcity-pending-identity-v1'],
];

function sessionSecret(env) {
  const database = env.DATABASE_URL || env.SUPABASE_DB_URL || env.POSTGRES_URL;
  return env.SESSION_SECRET || crypto.createHash('sha256')
    .update([env.API_SECRET, env.STEAM_API_KEY, database, 'omerta-session-v1']
      .filter(Boolean).join('|') || 'omerta-session-dev').digest('hex');
}

function checkCipher(value, secret, purpose) {
  const parts = String(value).split(':');
  if (parts.length !== 3) return false;
  const [iv, tag, body] = parts.map(part => Buffer.from(part, 'base64'));
  if (iv.length !== 12 || tag.length !== 16) return false;
  const key = crypto.createHash('sha256').update(`${secret}|${purpose}`).digest();
  let plain;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
    return true;
  } catch {
    return false;
  } finally {
    key.fill(0);
    plain?.fill(0);
  }
}

async function audit(env = process.env, options = {}) {
  const Pool = options.Pool || require('pg').Pool;
  const log = options.log || console.log;
  const pool = new Pool({
    connectionString: env.DATABASE_URL || env.SUPABASE_DB_URL || env.POSTGRES_URL,
    ssl: env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 10000,
    max: 1,
  });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '10s'");
    const secret = sessionSecret(env);
    const summary = [];
    for (const [table, column, purpose] of sources) {
      const result = await client.query(`SELECT "${column}" AS value FROM public."${table}" WHERE "${column}" IS NOT NULL AND "${column}" <> ''`);
      let passed = 0;
      for (const row of result.rows) {
        if (checkCipher(row.value, secret, purpose)) passed += 1;
        row.value = null;
      }
      summary.push({ category: `${table}.${column}`, checked: result.rowCount, passed, failed: result.rowCount - passed });
    }
    await client.query('ROLLBACK');
    const failed = summary.reduce((total, group) => total + group.failed, 0);
    log('OMERTA_CREDENTIAL_AUDIT ' + JSON.stringify({
      readOnly: true,
      configuredSessionSecret: Boolean(env.SESSION_SECRET),
      configuredApiSecret: Boolean(env.API_SECRET),
      checked: summary.reduce((total, group) => total + group.checked, 0),
      failed,
      migrationAllowed: failed === 0,
      categories: summary,
    }));
    return { failed, summary };
  } finally {
    if (client) {
      try { await client.query('ROLLBACK'); } catch {}
      client.release();
    }
    await pool.end();
  }
}

if (require.main === module) {
  audit().then(report => {
    if (report.failed) process.exitCode = 2;
  }).catch(error => {
    const code = String(error.code || error.name || 'AUDIT_ERROR').replace(/[^A-Za-z0-9_]/g, '').slice(0, 64);
    console.log('OMERTA_CREDENTIAL_AUDIT ' + JSON.stringify({ readOnly: true, migrationAllowed: false, error: code }));
    process.exitCode = 1;
  });
}

module.exports = { audit, checkCipher, sessionSecret };
