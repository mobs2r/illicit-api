'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const page = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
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
  assert.ok(packageJson.scripts.prestart.includes('node support/build-walletconnect.js'));
});

test('SIWE messages verify against the selected wallet and reject another wallet', async () => {
  const { SiweMessage } = require('siwe');
  const { privateKeyToAccount } = await import('viem/accounts');
  const { verifyMessage } = await import('viem');
  const signer = privateKeyToAccount(`0x${'11'.repeat(32)}`);
  const other = privateKeyToAccount(`0x${'22'.repeat(32)}`);
  const message = new SiweMessage({
    domain: 'illicit.up.railway.app',
    address: signer.address,
    statement: 'Sign in to Illicit ID. This request does not send a transaction or spend funds.',
    uri: 'https://illicit.up.railway.app',
    version: '1',
    chainId: 1,
    nonce: 'a'.repeat(32),
    issuedAt: new Date().toISOString()
  }).prepareMessage();
  const signature = await signer.signMessage({ message });
  assert.equal(await verifyMessage({ address: signer.address, message, signature }), true);
  assert.equal(await verifyMessage({ address: other.address, message, signature }), false);
  assert.match(page, /Promise\.resolve\(window\.OmertaWalletConnect\?\.disconnect\?\.\(\)\)\.catch/);
});
