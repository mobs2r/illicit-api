'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  atomicToDecimal,
  createVerifier,
  normalizeChain,
  normalizeTransactionId,
  parseBitcoinTransfer,
  parseEthereumTransfer,
  parseSolanaTransfer,
  quoteAtomicAmount,
  usdMicrosForAtomic
} = require('./crypto-donations');

test('quotes exact atomic amounts with unique dust and preserves the $2 floor', () => {
  const atomic = quoteAtomicAmount({ usdCents: 210, priceUsd: '3000.00', decimals: 18, uniqueAtomic: 17n });
  assert.equal(atomic, 700000000000017n);
  assert.equal(atomicToDecimal(atomic, 18), '0.000700000000000017');
  assert.ok(usdMicrosForAtomic(atomic, '3000.00', 18) >= 2100000n);
  assert.throws(() => quoteAtomicAmount({ usdCents: 199, priceUsd: '3000', decimals: 18 }), /start at \$2/);
});

test('normalizers reject unsupported chains and malformed transaction ids', () => {
  assert.equal(normalizeChain('ETH'), 'eth');
  assert.equal(normalizeChain('doge'), null);
  assert.equal(normalizeTransactionId('eth', `0x${'a'.repeat(64)}`), `0x${'a'.repeat(64)}`);
  assert.equal(normalizeTransactionId('btc', 'bad'), null);
});

test('Ethereum verification requires success, recipient, value, and confirmations', () => {
  const transfer = parseEthereumTransfer(
    { to: '0xabc', from: '0xdef', value: '0x64', blockNumber: '0xa' },
    { status: '0x1', blockNumber: '0xa' },
    { timestamp: '0x3e8' },
    '0xAbC',
    '0x15'
  );
  assert.equal(transfer.amountAtomic, 100n);
  assert.equal(transfer.confirmations, 12);
  assert.equal(transfer.finalized, true);
});

test('Bitcoin verification sums only outputs to the configured recipient', () => {
  const transfer = parseBitcoinTransfer({
    vout: [
      { scriptpubkey_address: 'mine', value: 1000 },
      { scriptpubkey_address: 'change', value: 9000 },
      { scriptpubkey_address: 'mine', value: 25 }
    ],
    status: { confirmed: true, block_height: 98, block_time: 1000 }
  }, 'mine', 100);
  assert.equal(transfer.amountAtomic, 1025n);
  assert.equal(transfer.confirmations, 3);
  assert.equal(transfer.finalized, true);
});

test('Solana verification uses the finalized recipient balance delta', () => {
  const transfer = parseSolanaTransfer({
    blockTime: 1000,
    transaction: { message: { accountKeys: ['sender', 'recipient'] } },
    meta: { err: null, preBalances: [5000, 50], postBalances: [3900, 1050] }
  }, 'recipient');
  assert.equal(transfer.amountAtomic, 1000n);
  assert.equal(transfer.sender, 'sender');
  assert.equal(transfer.finalized, true);
});

test('an issued quote remains verifiable after its configured recipient rotates', async () => {
  const verifier = createVerifier({ addresses: { btc: 'new-wallet' }, fetch: async url => {
    if (String(url).endsWith('/blocks/tip/height')) return { ok: true, text: async () => '100' };
    return { ok: true, json: async () => ({
      vout: [{ scriptpubkey_address: 'old-wallet', value: 5000 }],
      status: { confirmed: true, block_height: 98, block_time: 1000 }
    }) };
  } });
  const transfer = await verifier.transfer('btc', 'f'.repeat(64), 'old-wallet');
  assert.equal(transfer.amountAtomic, 5000n);
  await assert.rejects(() => verifier.transfer('btc', 'f'.repeat(64)), /does not pay/);
});

test('a confirmed transaction is idempotent only for its original donation quote', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /SELECT intent_id, account_id, reward_item_id FROM crypto_donations WHERE chain = \$1 AND transaction_id = \$2/);
  assert.match(server, /duplicate\.rows\[0\]\.account_id === req\.steamId && String\(duplicate\.rows\[0\]\.intent_id\) === intentId/);
  assert.match(server, /WHERE intent_id = \$1 AND account_id = \$2 LIMIT 1/);
  assert.match(server, /grantInventoryItem\(client, req\.steamId, rewardItemId, 1, `crypto_donation:\$\{intent\.chain\}:\$\{transactionId\}`, \{ binding: 'unbound', quality: 'genuine' \}\)/);
});
