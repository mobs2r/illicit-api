'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createServerCredential, hashServerCredential, summarizeServerCapabilities, formatCheckoutQuote, validateSettlement } = require('./commerce');
const { createCryptoTransferProvider } = require('./commerce/crypto-transfer-provider');
const { IllicitApiClient } = require('./integrations/generic_http/node/illicit-api-client');

test('server credentials are random and only their hash is persisted', () => {
  const a = createServerCredential();
  const b = createServerCredential();
  assert.notEqual(a.token, b.token);
  assert.equal(hashServerCredential(a.token), a.tokenHash);
  assert.equal(hashServerCredential('not-a-server-key'), null);
  assert.equal(a.tokenHash.length, 64);
});

test('server capability summary exposes only active scoped features, not payment details', () => {
  const now = Date.parse('2026-09-19T00:00:00Z');
  const summary = summarizeServerCapabilities([
    { id: 's1', entitlement_key: 'resupply.server.pro', valid_until: '2026-10-19T00:00:00Z', payment_id: 'private' },
    { id: 's1', entitlement_key: 'resupply.server.pro', valid_until: '2026-11-19T00:00:00Z' },
    { id: 's1', entitlement_key: 'resupply.analytics', valid_until: '2026-09-18T00:00:00Z' },
    { id: 's1', entitlement_key: 'illicit.pro', valid_until: '2026-12-19T00:00:00Z' }
  ], now);
  assert.deepEqual(summary, { serverId: 's1', capabilities: { pro: true }, proUntil: '2026-11-19T00:00:00.000Z',
    entitlements: [{ key: 'resupply.server.pro', validUntil: '2026-11-19T00:00:00.000Z' }] });
  assert.deepEqual(summarizeServerCapabilities([{ id: 's1', entitlement_key: null, valid_until: null }], now),
    { serverId: 's1', capabilities: { pro: false }, proUntil: null, entitlements: [] });
});

test('first checkout and idempotent replay share the same quote shape', () => {
  const row = { id: 'order-1', chain: 'eth', recipient_address: '0xrecipient', expected_atomic: '1234500000000000',
    price_cents: '500', currency: 'USD', expires_at: '2026-09-19T17:00:00Z', private_note: 'must not leak' };
  const first = formatCheckoutQuote(row);
  const replay = formatCheckoutQuote(row, true);
  assert.deepEqual(replay, { ...first, alreadyCreated: true });
  assert.equal(first.exactAmount, '0.0012345');
  assert.equal(first.address, '0xrecipient');
  assert.equal(Object.hasOwn(first, 'private_note'), false);
  assert.throws(() => formatCheckoutQuote({ ...row, price_cents: '9007199254740993' }), /Invalid persisted/);
});

test('checkout settlement requires finality, exact amount and quote window', () => {
  const now = Date.now();
  const intent = { chain: 'eth', expected_atomic: '100', created_at: new Date(now - 60000), expires_at: new Date(now + 60000) };
  const tx = `0x${'a'.repeat(64)}`;
  const transfer = { finalized: true, amountAtomic: 100n, blockTimeMs: now, confirmations: 12 };
  assert.equal(validateSettlement({ intent, transactionId: tx, transfer }), null);
  assert.equal(validateSettlement({ intent, transactionId: tx, transfer: { ...transfer, amountAtomic: 99n } }).status, 400);
  assert.equal(validateSettlement({ intent, transactionId: tx, transfer: { ...transfer, finalized: false } }).status, 202);
  assert.equal(validateSettlement({ intent, transactionId: tx, transfer: { ...transfer, blockTimeMs: now - 1000000 } }).status, 400);
  assert.equal(validateSettlement({ intent, transactionId: 'bad', transfer }).status, 400);
});

test('payment provider only quotes and verifies; it cannot grant access', async () => {
  const now = Date.now();
  let verifiedRecipient;
  const provider = createCryptoTransferProvider({
    addresses: { eth: '0xrecipient' },
    verifier: {
      price: async () => '2500.00',
      transfer: async (_chain, _id, recipient) => {
        verifiedRecipient = recipient;
        return { finalized: true, amountAtomic: 2000000000000000n, blockTimeMs: now, confirmations: 12 };
      }
    }
  });
  assert.equal(provider.id, 'crypto_transfer');
  const quote = provider.quote({ chain: 'eth', priceCents: 500, priceUsd: await provider.price('eth'), uniqueAtomic: 0n });
  assert.equal(quote.expectedAtomic, 2000000000000000n);
  assert.equal(quote.recipientAddress, '0xrecipient');
  const tx = `0x${'b'.repeat(64)}`;
  const verified = await provider.verify({ intent: { chain: 'eth', expected_atomic: quote.expectedAtomic.toString(),
    recipient_address: '0xrecipient', created_at: new Date(now - 60000), expires_at: new Date(now + 60000) }, transactionId: tx });
  assert.equal(verified.assessment, null);
  assert.equal(verifiedRecipient, '0xrecipient');
  assert.equal(typeof provider.grantEntitlement, 'undefined');
});

test('Resupply connector asks for a scoped capability without sending the root API key', async () => {
  let request;
  const client = new IllicitApiClient({ apiUrl: 'https://omerta.chat', apiKey: 'root-secret',
    serverCredential: 'resupply_v1_test', fetch: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ capabilities: { pro: true } }) };
    } });
  assert.equal(await client.hasProCapability(), true);
  assert.equal(request.url, 'https://omerta.chat/api/integrations/resupply/capabilities');
  assert.equal(request.options.headers.Authorization, 'Bearer resupply_v1_test');
  assert.equal(request.options.headers['X-Api-Key'], undefined);
});

test('scoped-only Resupply clients read feature entitlements but cannot call root-key economy routes', async () => {
  const calls = [];
  const client = new IllicitApiClient({ apiUrl: 'https://omerta.chat', apiKey: '', serverCredential: 'resupply_v1_test',
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => ({ capabilities: { pro: true }, entitlements: [
        { key: 'resupply.server.pro', validUntil: '2099-01-01T00:00:00Z' },
        { key: 'resupply.analytics', validUntil: '2020-01-01T00:00:00Z' }
      ] }) };
    } });
  assert.equal(await client.hasProCapability(), true);
  assert.equal(await client.hasEntitlement('resupply.server.pro'), true);
  assert.equal(await client.hasEntitlement('resupply.analytics'), false);
  await assert.rejects(client.hasEntitlement('illicit.pro'), /Resupply entitlement key/);
  await assert.rejects(client.balance('game:player-42'), /requires ILLICIT_API_KEY/);
  assert.equal(calls.length, 3);
  assert.equal(calls.every(call => call.options.headers['X-Api-Key'] === undefined), true);
});

test('checkout and staff access mutations retain server-side gates', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(source, /app\.post\('\/api\/me\/commerce\/checkouts', requireUser/);
  assert.match(source, /if \(!RESUPPLY_OPERATOR_CHECKOUT_ENABLED\) return res\.status\(503\)/);
  assert.match(source, /if \(!commerceAddressConfigured\(chain\)\) return res\.status\(503\)/);
  assert.match(source, /createCryptoTransferProvider\(\{ verifier: cryptoDonationVerifier, addresses: COMMERCE_PAYMENT_ADDRESSES \}\)/);
  assert.match(source, /app\.post\('\/api\/admin\/commerce\/entitlements\/:id\/revoke', requireUser, requireStaffOperator/);
  assert.match(source, /if \(req\.staffOperator\?\.isAdmin !== true\) return res\.status\(403\)/);
  assert.match(source, /INSERT INTO crypto_settlement_claims \(chain, transaction_id, account_id, purpose, reference_id\)/);
  assert.match(source, /options\.linkAccountId \|\| user\.provider === 'wallet'/);
  assert.match(source, /e\.account_id = s\.owner_account_id AND e\.entitlement_key LIKE 'resupply\.\%'/);
  assert.match(source, /e\.entitlement_key = \$2 AND e\.revoked_at IS NULL/);
  assert.match(source, /return res\.json\(formatCheckoutQuote\(row, true\)\)/);
  assert.match(source, /if \(existing\.rowCount\) return replayPreviousCheckout\(existing\.rows\[0\]\)/);
});
