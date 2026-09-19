'use strict';

const CHAINS = Object.freeze({
  btc: { symbol: 'BTC', decimals: 8, confirmations: 3, itemId: 'bitcoin' },
  eth: { symbol: 'ETH', decimals: 18, confirmations: 12, itemId: 'ethereum' },
  sol: { symbol: 'SOL', decimals: 9, confirmations: 1, itemId: 'solana' }
});

function donationError(code, message, status = 400, details = {}) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  Object.assign(error, details);
  return error;
}

function normalizeChain(value) {
  const chain = String(value || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(CHAINS, chain) ? chain : null;
}

function normalizeTransactionId(chain, value) {
  const input = String(value || '').trim();
  if (chain === 'eth' && /^0x[a-f0-9]{64}$/i.test(input)) return input.toLowerCase();
  if (chain === 'btc' && /^[a-f0-9]{64}$/i.test(input)) return input.toLowerCase();
  if (chain === 'sol' && /^[1-9A-HJ-NP-Za-km-z]{80,96}$/.test(input)) return input;
  return null;
}

function decimalToScaledBigInt(value, scale) {
  const text = String(value ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(text)) throw donationError('price_unavailable', 'The price feed returned an invalid value.', 503);
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * (10n ** BigInt(scale)) + BigInt((fraction + '0'.repeat(scale)).slice(0, scale));
}

function atomicToDecimal(atomic, decimals) {
  const value = BigInt(atomic);
  const divisor = 10n ** BigInt(decimals);
  const whole = value / divisor;
  const fraction = (value % divisor).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function quoteAtomicAmount({ usdCents, priceUsd, decimals, uniqueAtomic = 0n }) {
  const cents = BigInt(usdCents);
  const priceMicros = decimalToScaledBigInt(priceUsd, 6);
  if (cents < 200n || priceMicros <= 0n) throw donationError('invalid_donation_amount', 'Donation quotes start at $2 USD.');
  const numerator = cents * (10n ** BigInt(decimals)) * 1000000n;
  const denominator = priceMicros * 100n;
  return ((numerator + denominator - 1n) / denominator) + BigInt(uniqueAtomic);
}

function usdMicrosForAtomic(atomic, priceUsd, decimals) {
  const priceMicros = decimalToScaledBigInt(priceUsd, 6);
  return (BigInt(atomic) * priceMicros) / (10n ** BigInt(decimals));
}

function parseHexInteger(value, label) {
  if (!/^0x[0-9a-f]+$/i.test(String(value || ''))) throw donationError('transaction_unavailable', `Ethereum did not return a valid ${label}.`, 502);
  return BigInt(value);
}

function parseEthereumTransfer(transaction, receipt, block, recipient, currentBlock) {
  if (!transaction || !receipt || !block) throw donationError('transaction_not_found', 'Ethereum transaction was not found.', 404);
  if (String(receipt.status || '').toLowerCase() !== '0x1') throw donationError('transaction_failed', 'Ethereum transaction did not succeed.');
  if (String(transaction.to || '').toLowerCase() !== String(recipient || '').toLowerCase()) throw donationError('wrong_recipient', 'Ethereum transaction was not sent to the Illicit donation wallet.');
  const blockNumber = parseHexInteger(receipt.blockNumber || transaction.blockNumber, 'block number');
  const tip = parseHexInteger(currentBlock, 'tip height');
  const confirmations = tip >= blockNumber ? Number(tip - blockNumber + 1n) : 0;
  return {
    amountAtomic: parseHexInteger(transaction.value, 'transfer value'),
    confirmations,
    finalized: confirmations >= CHAINS.eth.confirmations,
    blockTimeMs: Number(parseHexInteger(block.timestamp, 'block timestamp')) * 1000,
    sender: String(transaction.from || '').toLowerCase()
  };
}

function parseBitcoinTransfer(transaction, recipient, tipHeight) {
  if (!transaction || !Array.isArray(transaction.vout)) throw donationError('transaction_not_found', 'Bitcoin transaction was not found.', 404);
  const amountAtomic = transaction.vout.reduce((sum, output) => (
    output?.scriptpubkey_address === recipient ? sum + BigInt(Math.max(0, Number(output.value) || 0)) : sum
  ), 0n);
  if (amountAtomic <= 0n) throw donationError('wrong_recipient', 'Bitcoin transaction does not pay the Illicit donation wallet.');
  const status = transaction.status || {};
  const confirmations = status.confirmed && Number.isFinite(Number(status.block_height))
    ? Math.max(0, Number(tipHeight) - Number(status.block_height) + 1)
    : 0;
  return {
    amountAtomic,
    confirmations,
    finalized: confirmations >= CHAINS.btc.confirmations,
    blockTimeMs: Number(status.block_time || 0) * 1000,
    sender: null
  };
}

function solanaAccountKey(entry) {
  return typeof entry === 'string' ? entry : String(entry?.pubkey || '');
}

function parseSolanaTransfer(transaction, recipient) {
  if (!transaction?.transaction?.message || !transaction?.meta) throw donationError('transaction_not_found', 'Solana transaction was not found or is not finalized.', 404);
  if (transaction.meta.err) throw donationError('transaction_failed', 'Solana transaction did not succeed.');
  const keys = transaction.transaction.message.accountKeys || [];
  const index = keys.findIndex(entry => solanaAccountKey(entry) === recipient);
  if (index < 0) throw donationError('wrong_recipient', 'Solana transaction does not include the Illicit donation wallet.');
  const before = BigInt(transaction.meta.preBalances?.[index] || 0);
  const after = BigInt(transaction.meta.postBalances?.[index] || 0);
  const amountAtomic = after - before;
  if (amountAtomic <= 0n) throw donationError('wrong_recipient', 'Solana transaction did not increase the Illicit donation wallet balance.');
  return {
    amountAtomic,
    confirmations: 1,
    finalized: true,
    blockTimeMs: Number(transaction.blockTime || 0) * 1000,
    sender: solanaAccountKey(keys[0]) || null
  };
}

async function fetchJson(fetchImpl, url, options = {}, label = 'Remote service') {
  const response = await fetchImpl(url, { ...options, signal: options.signal || AbortSignal.timeout(12000) });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw donationError('verification_unavailable', `${label} returned HTTP ${response.status}.`, 503);
  return payload;
}

function createVerifier(options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch;
  const addresses = options.addresses || {};
  const ethereumRpc = String(options.ethereumRpc || 'https://cloudflare-eth.com');
  const bitcoinApi = String(options.bitcoinApi || 'https://mempool.space/api').replace(/\/$/, '');
  const solanaRpc = String(options.solanaRpc || 'https://api.mainnet-beta.solana.com');
  const priceApi = String(options.priceApi || 'https://api.coinbase.com/v2/prices').replace(/\/$/, '');

  async function rpc(url, method, params) {
    const payload = await fetchJson(fetchImpl, url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    }, method);
    if (payload?.error) throw donationError('verification_unavailable', `${method} failed.`, 503);
    return payload?.result;
  }

  async function price(chain) {
    const config = CHAINS[chain];
    const payload = await fetchJson(fetchImpl, `${priceApi}/${config.symbol}-USD/spot`, { headers: { Accept: 'application/json' } }, 'Price feed');
    const amount = String(payload?.data?.amount || '');
    if (!/^\d+(?:\.\d+)?$/.test(amount) || Number(amount) <= 0) throw donationError('price_unavailable', `${config.symbol} USD price is unavailable.`, 503);
    return amount;
  }

  async function transfer(chain, txHash, quotedRecipient) {
    // Existing invoices remain verifiable when the configured wallet rotates.
    // The caller supplies only the recipient persisted on its server-side quote.
    const recipient = quotedRecipient || addresses[chain];
    if (!recipient) throw donationError('donation_not_configured', `${CHAINS[chain].symbol} donations are not configured.`, 503);
    if (chain === 'eth') {
      const [transaction, receipt, currentBlock] = await Promise.all([
        rpc(ethereumRpc, 'eth_getTransactionByHash', [txHash]),
        rpc(ethereumRpc, 'eth_getTransactionReceipt', [txHash]),
        rpc(ethereumRpc, 'eth_blockNumber', [])
      ]);
      const block = transaction?.blockNumber ? await rpc(ethereumRpc, 'eth_getBlockByNumber', [transaction.blockNumber, false]) : null;
      return parseEthereumTransfer(transaction, receipt, block, recipient, currentBlock);
    }
    if (chain === 'btc') {
      const [transaction, tipText] = await Promise.all([
        fetchJson(fetchImpl, `${bitcoinApi}/tx/${txHash}`, {}, 'Bitcoin explorer'),
        fetchImpl(`${bitcoinApi}/blocks/tip/height`, { signal: AbortSignal.timeout(12000) }).then(async response => {
          if (!response.ok) throw donationError('verification_unavailable', `Bitcoin explorer returned HTTP ${response.status}.`, 503);
          return response.text();
        })
      ]);
      return parseBitcoinTransfer(transaction, recipient, Number(tipText));
    }
    const transaction = await rpc(solanaRpc, 'getTransaction', [txHash, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]);
    return parseSolanaTransfer(transaction, recipient);
  }

  return { price, transfer };
}

module.exports = {
  CHAINS,
  atomicToDecimal,
  createVerifier,
  donationError,
  normalizeChain,
  normalizeTransactionId,
  parseBitcoinTransfer,
  parseEthereumTransfer,
  parseSolanaTransfer,
  quoteAtomicAmount,
  usdMicrosForAtomic
};
