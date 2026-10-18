import crypto from 'node:crypto';
import { operatorSigningString, signEd25519 } from '../src/crypto.js';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/app.js';

const pair = crypto.generateKeyPairSync('ed25519');
const spki = pair.publicKey.export({ format: 'der', type: 'spki' });
const pkcs8 = pair.privateKey.export({ format: 'der', type: 'pkcs8' });
export const OPERATOR_PUBLIC_KEY = Buffer.from(spki.subarray(-32));
export const OPERATOR_PRIVATE_KEY = Buffer.from(pkcs8.subarray(-32));
export const OPERATOR_KEY_ID = 'abcd1234';
export const AUDIT_PEPPER = 'test-pepper-must-be-at-least-32b';
export const CONSENT_SECRET = 'omerta-consent-secret';
export const TICKET_SECRET = 'console-ticket-secret-at-least-32b';

export function consentToken(secret = CONSENT_SECRET, product = 'omerta') {
  return `cs_${product}.${secret}`;
}

export function operatorKey(overrides = {}) {
  return {
    key_id: OPERATOR_KEY_ID,
    operator_id: '11111111-1111-1111-1111-111111111111',
    public_key: OPERATOR_PUBLIC_KEY,
    scopes: ['id:read', 'trust:read'],
    status: 'active',
    operator_status: 'active',
    rate_limit_per_min: 60,
    quota_limit: 100,
    quota_period: 'day',
    ...overrides
  };
}

export function signedLookup({
  payload = { steamId64: '76561198000000000' },
  keyId = OPERATOR_KEY_ID,
  privateKey = OPERATOR_PRIVATE_KEY,
  ts = Math.floor(Date.now() / 1000),
  nonce = crypto.randomBytes(16).toString('base64url'),
  path = '/v1/cloud/lookup',
  query = '',
  bindKeyId = false
} = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const signed = operatorSigningString({
    method: 'POST',
    path,
    query,
    ts: String(ts),
    nonce,
    body,
    keyId: bindKeyId ? keyId : undefined
  });
  return {
    method: 'POST',
    url: query ? `${path}?${query}` : path,
    headers: {
      'content-type': 'application/json',
      'x-mushrum-key-id': keyId,
      'x-mushrum-ts': String(ts),
      'x-mushrum-nonce': nonce,
      'x-mushrum-signature': signEd25519(privateKey, signed)
    },
    payload: body
  };
}

export function testConfig(overrides = {}) {
  const { dashAdminHash, ...rest } = overrides;
  return {
    ...loadConfig({
      MUSHRUM_CLOUD_DEFAULT_SHARE: '0',
      MUSHRUM_AUDIT_PEPPER: AUDIT_PEPPER,
      MUSHRUM_CONSENT_SECRET_OMERTA: CONSENT_SECRET,
      MUSHRUM_CONSOLE_TICKET_SECRET: TICKET_SECRET,
      MUSHRUM_DASH_ADMIN_HASH: dashAdminHash || ''
    }),
    ...rest
  };
}

export function fakeDb(handlers = {}) {
  const calls = [];
  const tickets = new Map();
  const db = {
    calls,
    async operatorKey(keyId) {
      calls.push(['operatorKey', keyId]);
      return handlers.operatorKey ? handlers.operatorKey(keyId) : operatorKey();
    },
    async consumeNonce(args) {
      calls.push(['consumeNonce', args]);
      if (handlers.consumeNonce) return handlers.consumeNonce(args);
      const id = String(args.nonce);
      if (tickets.has(id)) return false;
      tickets.set(id, true);
      return true;
    },
    async consumeQuota(keyId) {
      calls.push(['consumeQuota', keyId]);
      return handlers.consumeQuota ? handlers.consumeQuota(keyId) : { allowed: true, used: 1, quota_limit: 100 };
    },
    async cloudLookup(args) {
      calls.push(['cloudLookup', args]);
      return handlers.cloudLookup ? handlers.cloudLookup(args) : { outcome: 'no_data' };
    },
    async sharingState(args) {
      calls.push(['sharingState', args]);
      return handlers.sharingState ? handlers.sharingState(args) : {
        linked: true,
        explicit: false,
        effective_share: false,
        default_share: false,
        outcome: 'no_data'
      };
    },
    async setSharing(args) {
      calls.push(['setSharing', args]);
      if (handlers.setSharing) return handlers.setSharing(args);
    },
    async appeal(args) {
      calls.push(['appeal', args]);
      if (handlers.appeal) return handlers.appeal(args);
    },
    async openDispute(args) {
      calls.push(['openDispute', args]);
      return handlers.openDispute ? handlers.openDispute(args) : '33333333-3333-3333-3333-333333333333';
    },
    async consoleAdmin(accountId) {
      calls.push(['consoleAdmin', accountId]);
      return handlers.consoleAdmin
        ? handlers.consoleAdmin(accountId)
        : { allowed: false, illicit_id: null, fallback: null };
    },
    async issueConsoleTicket(args) {
      calls.push(['issueConsoleTicket', args]);
      if (handlers.issueConsoleTicket) return handlers.issueConsoleTicket(args);
      if (tickets.has(args.jti)) {
        const error = new Error('conflict');
        error.statusCode = 409;
        error.code = 'conflict';
        throw error;
      }
      tickets.set(args.jti, { accountId: args.accountId, expiresAt: args.expiresAt, used: false });
    },
    async consumeConsoleTicket(args) {
      calls.push(['consumeConsoleTicket', args]);
      if (handlers.consumeConsoleTicket) return handlers.consumeConsoleTicket(args);
      const row = tickets.get(args.jti);
      if (!row || row.used || row.accountId !== args.accountId || row.expiresAt <= Date.now()) return false;
      row.used = true;
      return true;
    },
    async openAdminSession(accountId) {
      calls.push(['openAdminSession', accountId]);
      if (handlers.openAdminSession) return handlers.openAdminSession(accountId);
      return { illicit_id: 'b306bd00-43e4-46a2-a6b2-919b192f6145' };
    },
    async listOperators(accountId) {
      calls.push(['listOperators', accountId]);
      return handlers.listOperators ? handlers.listOperators(accountId) : [];
    },
    async createOperator(args) {
      calls.push(['createOperator', args]);
      return handlers.createOperator ? handlers.createOperator(args) : '22222222-2222-2222-2222-222222222222';
    },
    async setOperatorStatus(args) {
      calls.push(['setOperatorStatus', args]);
      if (handlers.setOperatorStatus) return handlers.setOperatorStatus(args);
    },
    async issueKey(args) {
      calls.push(['issueKey', args]);
      if (handlers.issueKey) return handlers.issueKey(args);
    },
    async revokeKey(args) {
      calls.push(['revokeKey', args]);
      if (handlers.revokeKey) return handlers.revokeKey(args);
    },
    async rotateKey(args) {
      calls.push(['rotateKey', args]);
      if (handlers.rotateKey) return handlers.rotateKey(args);
    },
    async setQuota(args) {
      calls.push(['setQuota', args]);
      if (handlers.setQuota) return handlers.setQuota(args);
    },
    async lookupAudit(accountId) {
      calls.push(['lookupAudit', accountId]);
      return handlers.lookupAudit ? handlers.lookupAudit(accountId) : [];
    },
    async listAppeals(accountId) {
      calls.push(['listAppeals', accountId]);
      return handlers.listAppeals ? handlers.listAppeals(accountId) : [];
    },
    async resolveAppeal(args) {
      calls.push(['resolveAppeal', args]);
      if (handlers.resolveAppeal) return handlers.resolveAppeal(args);
    },
    async listDisputes(accountId) {
      calls.push(['listDisputes', accountId]);
      return handlers.listDisputes ? handlers.listDisputes(accountId) : [];
    },
    async adminOpenDispute(args) {
      calls.push(['adminOpenDispute', args]);
      return handlers.adminOpenDispute ? handlers.adminOpenDispute(args) : '44444444-4444-4444-4444-444444444444';
    },
    async resolveDispute(args) {
      calls.push(['resolveDispute', args]);
      if (handlers.resolveDispute) return handlers.resolveDispute(args);
    },
    async trustCounts() {
      calls.push(['trustCounts']);
      return handlers.trustCounts ? handlers.trustCounts() : [];
    },
    async rollupDay(day) {
      calls.push(['rollupDay', day]);
    },
    async purgeExpired() {
      calls.push(['purgeExpired']);
      if (handlers.purgeExpired) return handlers.purgeExpired();
    }
  };
  return db;
}

export async function appWith(handlers = {}, configOverrides = {}, options = {}) {
  const db = fakeDb(handlers);
  const config = testConfig(configOverrides);
  const app = buildApp({
    config,
    db,
    log: false,
    now: options.now,
    onAdminFallback: options.onAdminFallback
  });
  return { app, db, config };
}
