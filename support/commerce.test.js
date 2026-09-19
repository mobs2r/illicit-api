'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServerCredential, hashServerCredential, validateSettlement } = require('./commerce');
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
  const provider = createCryptoTransferProvider({
    addresses: { eth: '0xrecipient' },
    verifier: {
      price: async () => '2500.00',
      transfer: async () => ({ finalized: true, amountAtomic: 2000000000000000n, blockTimeMs: now, confirmations: 12 })
    }
  });
  assert.equal(provider.id, 'crypto_transfer');
  const quote = provider.quote({ chain: 'eth', priceCents: 500, priceUsd: await provider.price('eth'), uniqueAtomic: 0n });
  assert.equal(quote.expectedAtomic, 2000000000000000n);
  assert.equal(quote.recipientAddress, '0xrecipient');
  const tx = `0x${'b'.repeat(64)}`;
  const verified = await provider.verify({ intent: { chain: 'eth', expected_atomic: quote.expectedAtomic.toString(),
    created_at: new Date(now - 60000), expires_at: new Date(now + 60000) }, transactionId: tx });
  assert.equal(verified.assessment, null);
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
