'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const client = fs.readFileSync(path.join(__dirname, 'walletconnect-client.js'), 'utf8');
const packageJson = require('../package.json');

test('wallet sign-in challenges are one-use and require an Ethereum ownership proof', () => {
  assert.match(server, /walletAuthChallenges\.delete\(challengeId\);\s*if \(!challenge/);
  assert.match(server, /chainId !== 1/);
  assert.match(server, /new SiweMessage\(/);
  assert.match(server, /requestOrigin && isTrustedCredentialOrigin\(requestOrigin\) \? requestOrigin : API_ORIGIN/);
  assert.match(server, /await verifyMessage\(\{ address: challenge\.address, message: challenge\.message, signature \}\)/);
  assert.match(server, /publicClient\.verifyMessage\(\{ address: challenge\.address, message: challenge\.message, signature \}\)/);
  assert.match(client, /method: 'personal_sign', params: \[challenge\.message, address\]/);
});

test('a signed wallet cannot be silently moved to a different account', () => {
  assert.match(server, /provider === 'wallet' && options\.linkAccountId[\s\S]*?existingIdentity\.rows\[0\]\.account_id !== options\.linkAccountId/);
  assert.match(server, /WHERE EXCLUDED\.provider <> 'wallet' OR auth_identities\.account_id = EXCLUDED\.account_id\s+RETURNING account_id/);
  assert.match(server, /provider === 'wallet' && saved\.rowCount !== 1/);
  assert.match(server, /error\.code === 'IDENTITY_ALREADY_LINKED'/);
  assert.match(server, /options\.linkAccountId \|\| user\.provider === 'wallet'/);
});

test('new wallet identities stay off public profiles until their owner opts in', () => {
  assert.match(server, /const displayOnProfile = provider !== 'google' && provider !== 'wallet'/);
  assert.match(server, /app\.patch\('\/api\/me\/identity-display', requireUser/);
  assert.match(server, /WHERE account_id = \$2 AND provider = \$3 AND provider_user_id = \$4/);
});

test('the Reown verification frames are allowed by the app content policy', () => {
  for (const origin of [
    'https://verify.walletconnect.com',
    'https://verify.walletconnect.org',
    'https://secure.walletconnect.com',
    'https://secure.walletconnect.org'
  ]) assert.match(server, new RegExp(origin.replaceAll('.', '\\.')));
  assert.match(client, /icons: \[`\$\{appOrigin\}\/assets\/social\/omerta-zap-dark\.png`\]/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'social', 'omerta-zap-dark.png')));
  assert.equal(packageJson.scripts.prestart, 'node support/build-walletconnect.js');
});
