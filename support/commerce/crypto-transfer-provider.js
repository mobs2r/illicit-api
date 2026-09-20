'use strict';

const { CHAINS, normalizeTransactionId, quoteAtomicAmount } = require('../crypto-donations');
const { validateSettlement } = require('../commerce');

// Payment adapter contract: price, quote, verify. The caller owns persistence,
// idempotency, reservation and settlement; adapters cannot grant entitlements.
function createCryptoTransferProvider({ verifier, addresses }) {
  return {
    id: 'crypto_transfer',
    price: chain => verifier.price(chain),
    quote({ chain, priceCents, priceUsd, uniqueAtomic }) {
      if (!CHAINS[chain] || !addresses[chain]) throw new Error('Unsupported payment chain.');
      if (!/^\d+$/.test(String(priceCents)) || BigInt(priceCents) < 200n) throw new Error('Invalid offer price.');
      return {
        chain,
        recipientAddress: addresses[chain],
        priceUsd,
        expectedAtomic: quoteAtomicAmount({
          usdCents: BigInt(priceCents),
          priceUsd,
          decimals: CHAINS[chain].decimals,
          uniqueAtomic
        })
      };
    },
    async verify({ intent, transactionId }) {
      const normalizedId = normalizeTransactionId(intent.chain, transactionId);
      if (!normalizedId) return { assessment: { status: 400, error: 'Enter a valid transaction ID.' } };
      const transfer = await verifier.transfer(intent.chain, normalizedId, intent.recipient_address);
      return { transactionId: normalizedId, transfer,
        assessment: validateSettlement({ intent, transactionId: normalizedId, transfer }) };
    }
  };
}

module.exports = { createCryptoTransferProvider };
