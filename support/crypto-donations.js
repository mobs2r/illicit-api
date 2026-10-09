'use strict';

// kind: 'btc' and 'sol' are their own chains, 'evm' is a native coin on an
// EVM network and 'erc20' is a token contract on one. Every EVM entry pays the
// same 0x wallet unless its own address is configured.
const CHAINS = Object.freeze({
  btc: { symbol: 'BTC', name: 'Bitcoin', decimals: 8, confirmations: 3, itemId: 'bitcoin', kind: 'btc' },
  eth: { symbol: 'ETH', name: 'Ethereum', decimals: 18, confirmations: 12, itemId: 'ethereum', kind: 'evm', network: 'ethereum', chainId: 1 },
  sol: { symbol: 'SOL', name: 'Solana', decimals: 9, confirmations: 1, itemId: 'solana', kind: 'sol' },
  avax: { symbol: 'AVAX', name: 'Avalanche C-Chain', decimals: 18, confirmations: 3, itemId: 'avalancheBall', kind: 'evm', network: 'avalanche', chainId: 43114 },
  pol: { symbol: 'POL', name: 'Polygon PoS', decimals: 18, confirmations: 64, itemId: 'polygonBall', kind: 'evm', network: 'polygon', chainId: 137 },
  usdc: { symbol: 'USDC', name: 'USDC on Ethereum', decimals: 6, confirmations: 12, itemId: 'usdcBall', kind: 'erc20', network: 'ethereum', chainId: 1, token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
  ape: { symbol: 'APE', name: 'ApeCoin on Ethereum', decimals: 18, confirmations: 12, itemId: 'apeBall', kind: 'erc20', network: 'ethereum', chainId: 1, token: '0x4d224452801aced8b2f0aebe155379bb5d594381' }
});
const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const EVM_BLOCK_SECONDS = Object.freeze({ ethereum: 12, avalanche: 2, polygon: 2 });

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
  const kind = CHAINS[chain]?.kind;
  if ((kind === 'evm' || kind === 'erc20') && /^0x[a-f0-9]{64}$/i.test(input)) return input.toLowerCase();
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

function evmConfirmations(blockNumber, currentBlock) {
  const tip = parseHexInteger(currentBlock, 'tip height');
  return tip >= blockNumber ? Number(tip - blockNumber + 1n) : 0;
}

function parseEthereumTransfer(transaction, receipt, block, recipient, currentBlock, required = CHAINS.eth.confirmations) {
  if (!transaction || !receipt || !block) throw donationError('transaction_not_found', 'Ethereum transaction was not found.', 404);
  if (String(receipt.status || '').toLowerCase() !== '0x1') throw donationError('transaction_failed', 'Ethereum transaction did not succeed.');
  if (String(transaction.to || '').toLowerCase() !== String(recipient || '').toLowerCase()) throw donationError('wrong_recipient', 'Ethereum transaction was not sent to the quoted receiving wallet.');
  const blockNumber = parseHexInteger(receipt.blockNumber || transaction.blockNumber, 'block number');
  const confirmations = evmConfirmations(blockNumber, currentBlock);
  return {
    amountAtomic: parseHexInteger(transaction.value, 'transfer value'),
    confirmations,
    finalized: confirmations >= required,
    blockTimeMs: Number(parseHexInteger(block.timestamp, 'block timestamp')) * 1000,
    sender: String(transaction.from || '').toLowerCase()
  };
}

function topicAddress(topic) {
  const text = String(topic || '').toLowerCase();
  return /^0x0{24}[a-f0-9]{40}$/.test(text) ? `0x${text.slice(26)}` : '';
}

function addressTopic(address) {
  return `0x${'0'.repeat(24)}${String(address || '').toLowerCase().replace(/^0x/, '')}`;
}

// Sums the token's Transfer events to the recipient. The transaction's own
// `to` is the token contract (or a wallet router), so it is not checked.
function parseTokenTransfer(receipt, block, recipient, token, currentBlock, required) {
  if (!receipt || !block) throw donationError('transaction_not_found', 'Token transaction was not found.', 404);
  if (String(receipt.status || '').toLowerCase() !== '0x1') throw donationError('transaction_failed', 'Token transaction did not succeed.');
  const wanted = String(recipient || '').toLowerCase();
  const tokenAddress = String(token || '').toLowerCase();
  let amountAtomic = 0n;
  let sender = null;
  for (const log of receipt.logs || []) {
    const topics = log?.topics || [];
    if (String(log?.address || '').toLowerCase() !== tokenAddress || String(topics[0] || '').toLowerCase() !== ERC20_TRANSFER_TOPIC) continue;
    if (topicAddress(topics[2]) !== wanted) continue;
    amountAtomic += parseHexInteger(log.data, 'token amount');
    sender = sender || topicAddress(topics[1]) || null;
  }
  if (amountAtomic <= 0n) throw donationError('wrong_recipient', 'Token transaction does not pay the quoted receiving wallet.');
  const confirmations = evmConfirmations(parseHexInteger(receipt.blockNumber, 'block number'), currentBlock);
  return {
    amountAtomic,
    confirmations,
    finalized: confirmations >= required,
    blockTimeMs: Number(parseHexInteger(block.timestamp, 'block timestamp')) * 1000,
    sender
  };
}

function parseBitcoinTransfer(transaction, recipient, tipHeight) {
  if (!transaction || !Array.isArray(transaction.vout)) throw donationError('transaction_not_found', 'Bitcoin transaction was not found.', 404);
  const amountAtomic = transaction.vout.reduce((sum, output) => (
    output?.scriptpubkey_address === recipient ? sum + BigInt(Math.max(0, Number(output.value) || 0)) : sum
  ), 0n);
  if (amountAtomic <= 0n) throw donationError('wrong_recipient', 'Bitcoin transaction does not pay the quoted receiving wallet.');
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
  if (index < 0) throw donationError('wrong_recipient', 'Solana transaction does not include the quoted receiving wallet.');
  const before = BigInt(transaction.meta.preBalances?.[index] || 0);
  const after = BigInt(transaction.meta.postBalances?.[index] || 0);
  const amountAtomic = after - before;
  if (amountAtomic <= 0n) throw donationError('wrong_recipient', 'Solana transaction did not increase the quoted receiving wallet balance.');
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
  const evmRpc = {
    ethereum: ethereumRpc,
    avalanche: String(options.avalancheRpc || 'https://api.avax.network/ext/bc/C/rpc'),
    polygon: String(options.polygonRpc || 'https://polygon-rpc.com')
  };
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
    const config = CHAINS[chain];
    if (config.kind === 'evm' || config.kind === 'erc20') {
      const url = evmRpc[config.network];
      const [transaction, receipt, currentBlock] = await Promise.all([
        config.kind === 'evm' ? rpc(url, 'eth_getTransactionByHash', [txHash]) : null,
        rpc(url, 'eth_getTransactionReceipt', [txHash]),
        rpc(url, 'eth_blockNumber', [])
      ]);
      const blockNumber = receipt?.blockNumber || transaction?.blockNumber;
      const block = blockNumber ? await rpc(url, 'eth_getBlockByNumber', [blockNumber, false]) : null;
      if (config.kind === 'erc20') return parseTokenTransfer(receipt, block, recipient, config.token, currentBlock, config.confirmations);
      return parseEthereumTransfer(transaction, receipt, block, recipient, currentBlock, config.confirmations);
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

  // Looks for a payment of exactly `expectedAtomic` to the recipient made since
  // `sinceMs`, so a donor does not have to paste a transaction id. Bitcoin and
  // Solana read the wallet's recent history, tokens read Transfer logs. Native
  // EVM coins have no history call on a plain RPC, so they return null and
  // rely on the browser wallet (which hands back the hash) or a pasted id.
  async function find(chain, recipient, expectedAtomic, sinceMs) {
    const config = CHAINS[chain];
    const expected = BigInt(expectedAtomic);
    const since = Number(sinceMs) || 0;
    if (!config || !recipient) return null;
    if (config.kind === 'btc') {
      const txs = await fetchJson(fetchImpl, `${bitcoinApi}/address/${encodeURIComponent(recipient)}/txs`, {}, 'Bitcoin explorer');
      for (const tx of Array.isArray(txs) ? txs : []) {
        const paid = (tx?.vout || []).reduce((sum, output) => (
          output?.scriptpubkey_address === recipient ? sum + BigInt(Math.max(0, Number(output.value) || 0)) : sum
        ), 0n);
        const time = Number(tx?.status?.block_time || 0) * 1000;
        if (paid === expected && (!time || time >= since - 120000) && /^[a-f0-9]{64}$/.test(String(tx.txid || ''))) return tx.txid;
      }
      return null;
    }
    if (config.kind === 'sol') {
      const signatures = await rpc(solanaRpc, 'getSignaturesForAddress', [recipient, { limit: 20, commitment: 'confirmed' }]);
      const recent = (Array.isArray(signatures) ? signatures : [])
        .filter(entry => !entry?.err && (!entry?.blockTime || entry.blockTime * 1000 >= since - 120000))
        .slice(0, 8);
      for (const entry of recent) {
        const transaction = await rpc(solanaRpc, 'getTransaction', [entry.signature, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]);
        try {
          if (parseSolanaTransfer(transaction, recipient).amountAtomic === expected) return entry.signature;
        } catch {
          // Not a payment to this wallet; keep looking.
        }
      }
      return null;
    }
    if (config.kind === 'erc20') {
      const url = evmRpc[config.network];
      const tip = parseHexInteger(await rpc(url, 'eth_blockNumber', []), 'tip height');
      const minutes = Math.max(5, Math.ceil((Date.now() - since) / 60000) + 5);
      const span = BigInt(Math.min(2000, Math.ceil(minutes * 60 / EVM_BLOCK_SECONDS[config.network])));
      const logs = await rpc(url, 'eth_getLogs', [{
        address: config.token,
        fromBlock: `0x${(tip > span ? tip - span : 0n).toString(16)}`,
        toBlock: 'latest',
        topics: [ERC20_TRANSFER_TOPIC, null, addressTopic(recipient)]
      }]);
      const match = (Array.isArray(logs) ? logs : []).find(log => {
        try { return parseHexInteger(log.data, 'token amount') === expected; } catch { return false; }
      });
      return match && /^0x[a-f0-9]{64}$/i.test(String(match.transactionHash || '')) ? String(match.transactionHash).toLowerCase() : null;
    }
    return null;
  }

  return { find, price, transfer };
}

module.exports = {
  CHAINS,
  ERC20_TRANSFER_TOPIC,
  atomicToDecimal,
  createVerifier,
  donationError,
  normalizeChain,
  normalizeTransactionId,
  parseBitcoinTransfer,
  parseEthereumTransfer,
  parseSolanaTransfer,
  parseTokenTransfer,
  quoteAtomicAmount,
  usdMicrosForAtomic
};
