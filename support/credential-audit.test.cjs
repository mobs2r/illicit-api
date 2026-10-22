'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { audit, checkCipher, sessionSecret } = require('./credential-audit.cjs');

function fixture(secret, purpose = 'oauth-token-v1') {
  const iv = crypto.randomBytes(12);
  const key = crypto.createHash('sha256').update(`${secret}|${purpose}`).digest();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update('private-test-fixture'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map(value => value.toString('base64')).join(':');
}

test('audit accepts the correct key and purpose but rejects wrong keys, tampering and malformed ciphertext', () => {
  const secret = 'test-session-secret';
  const ciphertext = fixture(secret);
  assert.equal(checkCipher(ciphertext, secret, 'oauth-token-v1'), true);
  assert.equal(checkCipher(ciphertext, 'wrong-key', 'oauth-token-v1'), false);
  assert.equal(checkCipher(ciphertext, secret, 'totp-secret-v1'), false);
  assert.equal(checkCipher('malformed', secret, 'oauth-token-v1'), false);
  const parts = ciphertext.split(':');
  const tag = Buffer.from(parts[1], 'base64');
  tag[0] ^= 1;
  parts[1] = tag.toString('base64');
  assert.equal(checkCipher(parts.join(':'), secret, 'oauth-token-v1'), false);
});

test('session derivation matches the application explicit and fallback configurations', () => {
  assert.equal(sessionSecret({ SESSION_SECRET: 'explicit' }), 'explicit');
  const env = { API_SECRET: 'api', STEAM_API_KEY: 'steam', DATABASE_URL: 'postgres://test/database' };
  const expected = crypto.createHash('sha256').update('api|steam|postgres://test/database|omerta-session-v1').digest('hex');
  assert.equal(sessionSecret(env), expected);
  assert.equal(sessionSecret({ ...env, DATABASE_URL: '', SUPABASE_DB_URL: env.DATABASE_URL }), expected);
});

test('database audit remains read-only, redacts values and blocks migration on one unreadable value', async () => {
  const queries = [], logs = [];
  const good = fixture('test-session-secret'), bad = fixture('different-key');
  let released = false, ended = false;
  class Pool {
    async connect() {
      return {
        async query(sql) {
          queries.push(sql);
          if (sql.startsWith('SELECT')) {
            const rows = sql.includes('access_token_cipher') ? [{ value: good }, { value: bad }] : [];
            return { rows, rowCount: rows.length };
          }
          return { rows: [], rowCount: 0 };
        },
        release() { released = true; },
      };
    }
    async end() { ended = true; }
  }
  const result = await audit({ SESSION_SECRET: 'test-session-secret' }, { Pool, log: value => logs.push(value) });
  assert.equal(result.failed, 1);
  assert.equal(queries[0], 'BEGIN READ ONLY');
  assert.equal(queries.some(sql => /\b(UPDATE|INSERT|DELETE|CREATE|ALTER|DROP)\b/.test(sql)), false);
  assert.equal(queries.at(-1), 'ROLLBACK');
  assert.equal(released && ended, true);
  const report = JSON.parse(logs[0].slice('OMERTA_CREDENTIAL_AUDIT '.length));
  assert.equal(report.migrationAllowed, false);
  assert.equal(report.checked, 2);
  for (const privateValue of [good, bad, 'private-test-fixture', 'test-session-secret']) {
    assert.equal(logs.join('').includes(privateValue), false);
  }
});

test('database errors release connections and never commit a transaction', async () => {
  const queries = [];
  let released = false, ended = false;
  class Pool {
    async connect() {
      return {
        async query(sql) {
          queries.push(sql);
          if (sql.startsWith('SELECT')) throw new Error('synthetic database error');
          return { rows: [], rowCount: 0 };
        },
        release() { released = true; },
      };
    }
    async end() { ended = true; }
  }
  await assert.rejects(audit({}, { Pool, log() {} }), /synthetic database error/);
  assert.equal(released && ended, true);
  assert.equal(queries.includes('COMMIT'), false);
  assert.equal(queries.at(-1), 'ROLLBACK');
});
