'use strict';

const crypto = require('crypto');
const { CHAINS, normalizeTransactionId } = require('./crypto-donations');

const RESUPPLY_OFFER_ID = 'resupply.operator.pro.30d.usd';
const RESUPPLY_ENTITLEMENT = 'resupply.server.pro';

function createServerCredential() {
  const token = `resupply_v1_${crypto.randomBytes(32).toString('base64url')}`;
  return { token, tokenHash: crypto.createHash('sha256').update(token).digest('hex') };
}

function hashServerCredential(token) {
  if (!/^resupply_v1_[A-Za-z0-9_-]{43}$/.test(String(token || ''))) return null;
  return crypto.createHash('sha256').update(token).digest('hex');
}

function validateSettlement({ intent, transactionId, transfer }) {
  const normalizedId = normalizeTransactionId(intent.chain, transactionId);
  if (!normalizedId) return { status: 400, error: 'Enter a valid transaction ID.' };
  if (!transfer.finalized) return { status: 202, pending: true, confirmations: transfer.confirmations, requiredConfirmations: CHAINS[intent.chain].confirmations };
  if (transfer.amountAtomic !== BigInt(intent.expected_atomic)) return { status: 400, error: 'The received amount does not match this checkout quote.' };
  const createdAt = new Date(intent.created_at).getTime();
  const expiresAt = new Date(intent.expires_at).getTime();
  if (!transfer.blockTimeMs || transfer.blockTimeMs < createdAt - 120000 || transfer.blockTimeMs > expiresAt + 600000) {
    return { status: 400, error: 'The transaction was not made during this checkout window.' };
  }
  return null;
}

module.exports = { RESUPPLY_OFFER_ID, RESUPPLY_ENTITLEMENT, createServerCredential, hashServerCredential, validateSettlement };
