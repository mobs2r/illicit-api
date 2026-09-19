'use strict';

const crypto = require('crypto');
const { CHAINS, atomicToDecimal, normalizeTransactionId } = require('./crypto-donations');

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

function summarizeServerCapabilities(rows, now = Date.now()) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const active = new Map();
  for (const row of rows) {
    const key = String(row.entitlement_key || '');
    const until = new Date(row.valid_until).getTime();
    if (!/^resupply\.[a-z0-9._-]{1,96}$/.test(key) || !Number.isFinite(until) || until <= now) continue;
    if (until > (active.get(key) || 0)) active.set(key, until);
  }
  const entitlements = [...active].sort(([a], [b]) => a.localeCompare(b)).map(([key, until]) => ({
    key, validUntil: new Date(until).toISOString()
  }));
  const proUntil = entitlements.find(entry => entry.key === RESUPPLY_ENTITLEMENT)?.validUntil || null;
  return { serverId: rows[0].id, capabilities: { pro: Boolean(proUntil) }, proUntil, entitlements };
}

function formatCheckoutQuote(row, alreadyCreated = false) {
  const chain = CHAINS[row?.chain];
  if (!chain || !/^\d+$/.test(String(row.expected_atomic)) || !Number.isSafeInteger(Number(row.price_cents))) {
    throw new Error('Invalid persisted checkout quote.');
  }
  const expiresAt = new Date(row.expires_at);
  if (!Number.isFinite(expiresAt.getTime())) throw new Error('Invalid persisted checkout expiry.');
  return {
    orderId: row.id,
    chain: row.chain,
    symbol: chain.symbol,
    address: row.recipient_address,
    exactAmount: atomicToDecimal(row.expected_atomic, chain.decimals),
    priceCents: Number(row.price_cents),
    currency: row.currency,
    expiresAt: expiresAt.toISOString(),
    alreadyCreated
  };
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

module.exports = { RESUPPLY_OFFER_ID, RESUPPLY_ENTITLEMENT, createServerCredential, hashServerCredential,
  summarizeServerCapabilities, formatCheckoutQuote, validateSettlement };
