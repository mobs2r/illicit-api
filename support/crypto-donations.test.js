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

test('alternative crypto balls are donation chains with their own networks', () => {
  const { CHAINS } = require('./crypto-donations');
  assert.deepEqual(
    Object.fromEntries(Object.entries(CHAINS).map(([id, config]) => [id, config.itemId])),
    { btc: 'bitcoin', eth: 'ethereum', sol: 'solana', avax: 'avalancheBall', pol: 'polygonBall', usdc: 'usdcBall', ape: 'apeBall' }
  );
  assert.equal(CHAINS.avax.chainId, 43114);
  assert.equal(CHAINS.pol.chainId, 137);
  assert.equal(CHAINS.usdc.decimals, 6);
  for (const id of ['avax', 'pol', 'usdc', 'ape']) {
    assert.equal(normalizeChain(id.toUpperCase()), id);
    assert.equal(normalizeTransactionId(id, `0x${'B'.repeat(64)}`), `0x${'b'.repeat(64)}`);
    assert.equal(normalizeTransactionId(id, 'f'.repeat(64)), null);
  }
});

test('token donations sum only Transfer logs from the token to the recipient', () => {
  const { CHAINS, ERC20_TRANSFER_TOPIC, parseTokenTransfer } = require('./crypto-donations');
  const pad = address => `0x${'0'.repeat(24)}${address.slice(2)}`;
  const recipient = `0x${'1'.repeat(40)}`;
  const sender = `0x${'2'.repeat(40)}`;
  const receipt = {
    status: '0x1',
    blockNumber: '0x64',
    logs: [
      { address: CHAINS.usdc.token, topics: [ERC20_TRANSFER_TOPIC, pad(sender), pad(recipient)], data: '0x1e8480' },
      { address: CHAINS.usdc.token, topics: [ERC20_TRANSFER_TOPIC, pad(sender), pad(`0x${'3'.repeat(40)}`)], data: '0x10' },
      { address: CHAINS.ape.token, topics: [ERC20_TRANSFER_TOPIC, pad(sender), pad(recipient)], data: '0x99' }
    ]
  };
  const transfer = parseTokenTransfer(receipt, { timestamp: '0x10' }, recipient.toUpperCase().replace('0X', '0x'), CHAINS.usdc.token, '0x6f', 12);
  assert.equal(transfer.amountAtomic, 2000000n);
  assert.equal(transfer.sender, sender);
  assert.equal(transfer.confirmations, 12);
  assert.equal(transfer.finalized, true);
  assert.throws(() => parseTokenTransfer({ ...receipt, logs: [] }, { timestamp: '0x10' }, recipient, CHAINS.usdc.token, '0x6f', 12), /does not pay/);
  assert.throws(() => parseTokenTransfer({ ...receipt, status: '0x0' }, { timestamp: '0x10' }, recipient, CHAINS.usdc.token, '0x6f', 12), /did not succeed/);
});

test('Avalanche and Polygon verify on their own RPC with their own confirmation depth', async () => {
  const calls = [];
  const verifier = createVerifier({ addresses: {}, fetch: async (url, options) => {
    const { method } = JSON.parse(options.body);
    calls.push([url, method]);
    const result = {
      eth_getTransactionByHash: { to: '0xabc', from: '0xdef', value: '0x64', blockNumber: '0xa' },
      eth_getTransactionReceipt: { status: '0x1', blockNumber: '0xa' },
      eth_blockNumber: '0x14',
      eth_getBlockByNumber: { timestamp: '0x3e8' }
    }[method];
    return { ok: true, json: async () => ({ result }) };
  } });
  const avax = await verifier.transfer('avax', `0x${'a'.repeat(64)}`, '0xabc');
  assert.equal(avax.finalized, true);
  assert.ok(calls.every(([url]) => url.includes('avax.network')));
  calls.length = 0;
  const pol = await verifier.transfer('pol', `0x${'a'.repeat(64)}`, '0xabc');
  assert.equal(pol.confirmations, 11);
  assert.equal(pol.finalized, false);
  assert.ok(calls.every(([url]) => url.includes('polygon')));
});

test('payment detection finds exact amounts for Bitcoin, Solana and tokens only', async () => {
  const { CHAINS } = require('./crypto-donations');
  const since = Date.now() - 60000;
  const fetchFor = handler => async (url, options = {}) => ({ ok: true, json: async () => handler(String(url), options.body ? JSON.parse(options.body) : null) });
  const btc = createVerifier({ fetch: fetchFor(() => [
    { txid: 'a'.repeat(64), vout: [{ scriptpubkey_address: 'me', value: 999 }], status: { confirmed: false } },
    { txid: 'b'.repeat(64), vout: [{ scriptpubkey_address: 'me', value: 1000 }, { scriptpubkey_address: 'change', value: 5 }], status: { confirmed: false } }
  ]) });
  assert.equal(await btc.find('btc', 'me', 1000n, since), 'b'.repeat(64));
  assert.equal(await btc.find('btc', 'me', 7n, since), null);

  const sol = createVerifier({ fetch: fetchFor((url, body) => {
    if (body.method === 'getSignaturesForAddress') return { result: [{ signature: 'sig1', blockTime: Math.floor(Date.now() / 1000), err: null }] };
    return { result: { blockTime: 1, transaction: { message: { accountKeys: ['from', 'me'] } }, meta: { err: null, preBalances: [10, 5], postBalances: [3, 12] } } };
  }) });
  assert.equal(await sol.find('sol', 'me', 7n, since), 'sig1');

  let filter = null;
  const token = createVerifier({ fetch: fetchFor((url, body) => {
    if (body.method === 'eth_blockNumber') return { result: '0x1000' };
    filter = body.params[0];
    return { result: [{ data: '0x05', transactionHash: `0x${'c'.repeat(64)}` }, { data: '0x07', transactionHash: `0x${'D'.repeat(64)}` }] };
  }) });
  assert.equal(await token.find('usdc', `0x${'1'.repeat(40)}`, 7n, since), `0x${'d'.repeat(64)}`);
  assert.equal(filter.address, CHAINS.usdc.token);
  assert.equal(filter.topics[2], `0x${'0'.repeat(24)}${'1'.repeat(40)}`);

  const native = createVerifier({ fetch: async () => { throw new Error('no history call for native EVM coins'); } });
  assert.equal(await native.find('avax', '0xabc', 7n, since), null);
});

test('crypto balls are donation-only on the server and in the browser catalog', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const id of ['bitcoin', 'ethereum', 'solana', 'avalancheBall', 'polygonBall', 'usdcBall', 'apeBall']) {
    assert.match(server, new RegExp(`\\{ id: '${id}', type: 'ball'[^}]*cryptoDonationOnly: true, storeHidden: true`));
    assert.match(html, new RegExp(`\\{ id: '${id}', name: '[^']+', type: 'ball'[^}]*storeHidden: true, cryptoDonationOnly: true`));
  }
  assert.match(server, /const CRYPTO_DONATION_ITEM_IDS = new Set\(Object\.values\(CRYPTO_CHAINS\)/);
  assert.match(server, /COMMERCE_CHAIN_IDS\.has\(requestedChain\)/);
  assert.match(fs.readFileSync(path.join(__dirname, 'schema-bootstrap.js'), 'utf8'), /20261009120000_crypto_donation_chains\.sql/);
});
