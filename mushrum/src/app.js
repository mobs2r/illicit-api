import qs from 'node:querystring';
import Fastify from 'fastify';
import { PRODUCTS } from './config.js';
import { DUMMY_PUBLIC_KEY, operatorSigningString, readSession, signSession, subjectHash, verifyBearerSecret, verifyEd25519, verifyPassword } from './crypto.js';
import { lookupBody, sharingBody } from './responses.js';
import { createRateLimiter } from './ratelimit.js';
import { loginPage, countsPage } from './dash.js';
import { registerAdmin } from './admin.js';

const CONSENT_TOKEN = new RegExp(`^cs_(${PRODUCTS.join('|')})\\.([A-Za-z0-9_-]{16,200})$`);
const STEAM_ID = /^[0-9]{17}$/;
const ACCOUNT_ID = /^[A-Za-z0-9:_.@#-]{1,180}$/;
const KEY_ID = /^[A-Za-z0-9]{8,64}$/;
const NONCE = /^[A-Za-z0-9_-]{8,128}$/;
const SESSION_MS = 12 * 60 * 60 * 1000;
const SIGNATURE_SKEW_MS = 60_000;
const LOOKUP_SCOPES = Object.freeze(['id:read', 'trust:read']);

function httpError(code, statusCode) {
  return Object.assign(new Error(code), { code, statusCode });
}

function bearer(request) {
  const header = String(request.headers.authorization || '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function cookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

export function buildApp({ config, db, now = () => Date.now(), log = false, onAdminFallback } = {}) {
  const app = Fastify({
    bodyLimit: config.bodyLimit,
    trustProxy: 1,
    logger: log
  });
  const lookups = createRateLimiter({ limit: 60, windowMs: 60_000, now });
  const consentProductLimit = createRateLimiter({ limit: 1200, windowMs: 60_000, now });
  const consentAccountLimit = createRateLimiter({ limit: 30, windowMs: 60_000, now });
  const optOutLimit = createRateLimiter({ limit: 120, windowMs: 60_000, now });
  const dashLimit = createRateLimiter({ limit: 10, windowMs: 60_000, now });

  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request, body, done) => {
    request.rawBody = body;
    if (!body.length) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(body.toString('utf8')));
    } catch (err) {
      err.statusCode = 400;
      done(err);
    }
  });

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (request, body, done) => {
    done(null, qs.parse(body));
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('cache-control', 'no-store');
    return payload;
  });

  const clientCodes = new Set([
    'unauthorized', 'forbidden', 'missing_scope', 'bad_request', 'rate_limited', 'quota_exceeded',
    'not_linked', 'not_found', 'empty_note', 'database_unconfigured',
    'audit_unconfigured', 'dash_unconfigured', 'admin_unconfigured',
    'slug_taken', 'dispute_open', 'conflict', 'unsupported_media_type'
  ]);
  app.setErrorHandler((err, request, reply) => {
    const status = Number(err.statusCode) || 500;
    const safeStatus = status === 503 || (status >= 400 && status < 500) ? status : 500;
    if (safeStatus === 500) request.log?.error?.({ err: err.message }, 'request failed');
    let code = 'error';
    if (safeStatus === 404) code = 'not_found';
    else if (safeStatus !== 500 && clientCodes.has(err.code)) code = err.code;
    else if (safeStatus < 500) code = 'bad_request';
    reply.code(safeStatus).send({ error: code });
  });

  app.get('/health', async () => ({ ok: true, service: 'mushrum' }));

  function header(request, name) {
    const value = request.headers[name];
    return Array.isArray(value) ? String(value[0] || '') : String(value || '');
  }

  async function authenticateOperator(request, scopes) {
    const keyId = header(request, 'x-mushrum-key-id');
    const ts = header(request, 'x-mushrum-ts');
    const nonce = header(request, 'x-mushrum-nonce');
    const signature = header(request, 'x-mushrum-signature');
    if (!KEY_ID.test(keyId) || !/^[0-9]{10}$/.test(ts) || !NONCE.test(nonce) || !signature) {
      throw httpError('unauthorized', 401);
    }
    const tsMs = Number(ts) * 1000;
    if (!Number.isFinite(tsMs) || Math.abs(now() - tsMs) > SIGNATURE_SKEW_MS) {
      throw httpError('unauthorized', 401);
    }
    const key = await db.operatorKey(keyId);
    const rawUrl = String(request.url || '');
    const splitAt = rawUrl.indexOf('?');
    const path = splitAt === -1 ? rawUrl : rawUrl.slice(0, splitAt);
    const query = splitAt === -1 ? '' : rawUrl.slice(splitAt + 1);
    const message = operatorSigningString({
      method: request.method,
      path,
      query,
      ts,
      nonce,
      body: request.rawBody ?? ''
    });
    const publicKey = key?.public_key || DUMMY_PUBLIC_KEY;
    const matched = verifyEd25519(publicKey, message, signature)
      || verifyEd25519(publicKey, `${message}\n${keyId}`, signature);
    if (!key || !matched || key.status !== 'active' || key.operator_status !== 'active') {
      throw httpError('unauthorized', 401);
    }
    const held = new Set(Array.isArray(key.scopes) ? key.scopes : []);
    if (scopes.some(scope => !held.has(scope))) throw httpError('missing_scope', 403);
    return { keyId, key, nonce };
  }

  function requireConsent(request, { optOut = false } = {}) {
    const token = bearer(request);
    const match = token.match(CONSENT_TOKEN);
    if (!match) throw httpError('unauthorized', 401);
    const product = match[1];
    const secret = match[2];
    const expected = config.consentSecrets[product] || '';
    if (!verifyBearerSecret(secret, expected)) throw httpError('unauthorized', 401);
    const id = accountId(
      request.query?.productAccountId || request.query?.product_account_id
      || request.body?.productAccountId || request.body?.product_account_id
    );
    if (!consentProductLimit.allow(`product:${product}`).ok) throw httpError('rate_limited', 429);
    const bucket = optOut ? optOutLimit : consentAccountLimit;
    if (!bucket.allow(`${product}:${id}`).ok) throw httpError('rate_limited', 429);
    return product;
  }

  function accountId(value) {
    const id = String(value || '');
    if (!ACCOUNT_ID.test(id)) throw httpError('bad_request', 400);
    return id;
  }

  app.addHook('onRequest', async (request) => {
    const path = request.url.split('?')[0];
    if (request.method !== 'POST' || path !== '/v1/cloud/lookup') return;
    const contentType = header(request, 'content-type');
    if (!/^application\/json\b/i.test(contentType)) throw httpError('unsupported_media_type', 415);
  });

  app.post('/v1/cloud/lookup', async (request, reply) => {
    if (!config.auditPepper) throw httpError('audit_unconfigured', 503);
    const { keyId, key, nonce } = await authenticateOperator(request, LOOKUP_SCOPES);
    const steamId64 = String(request.body?.steamId64 || request.body?.steam_id64 || '');
    if (!STEAM_ID.test(steamId64)) throw httpError('bad_request', 400);
    const fresh = await db.consumeNonce({ keyId, nonce });
    if (fresh !== true) throw httpError('unauthorized', 401);

    const gate = lookups.allow(keyId, key.rate_limit_per_min);
    reply.header('x-ratelimit-limit', String(gate.limit));
    if (!gate.ok) throw httpError('rate_limited', 429);

    const quota = await db.consumeQuota(keyId);
    reply.header('x-quota-limit', String(quota.quota_limit ?? 0));
    reply.header('x-quota-used', String(quota.used ?? 0));
    if (!quota.allowed) throw httpError('quota_exceeded', 429);

    const row = await db.cloudLookup({
      steamId64,
      defaultShare: config.defaultShare,
      keyId,
      subjectHash: subjectHash(steamId64, config.auditPepper)
    });
    return lookupBody(row);
  });

  app.get('/v1/sharing', async (request) => {
    const product = requireConsent(request);
    const row = await db.sharingState({
      product,
      productAccountId: accountId(request.query.productAccountId || request.query.product_account_id),
      defaultShare: config.defaultShare
    });
    return sharingBody(row);
  });

  app.put('/v1/sharing', async (request) => {
    const product = requireConsent(request, { optOut: request.body?.mushrumCloud === false });
    const productAccountId = accountId(request.body?.productAccountId || request.body?.product_account_id);
    if (typeof request.body?.mushrumCloud !== 'boolean') throw httpError('bad_request', 400);
    await db.setSharing({ product, productAccountId, mushrumCloud: request.body.mushrumCloud });
    const row = await db.sharingState({ product, productAccountId, defaultShare: config.defaultShare });
    return sharingBody(row);
  });

  app.get('/v1/sharing/operator-view', async (request) => {
    const product = requireConsent(request);
    const row = await db.sharingState({
      product,
      productAccountId: accountId(request.query.productAccountId || request.query.product_account_id),
      defaultShare: config.defaultShare
    });
    return sharingBody(row).operatorView;
  });

  app.post('/v1/sharing/appeal', async (request) => {
    const product = requireConsent(request);
    const productAccountId = accountId(request.body?.productAccountId || request.body?.product_account_id);
    const note = String(request.body?.note || '').trim();
    if (!note || note.length > 2000) throw httpError('bad_request', 400);
    await db.appeal({ product, productAccountId, note });
    return { ok: true, advisory: 'A correction request was recorded for review. It does not change the advisory trust result by itself.' };
  });

  app.post('/v1/sharing/dispute', async (request) => {
    const product = requireConsent(request);
    const productAccountId = accountId(request.body?.productAccountId || request.body?.product_account_id);
    const note = String(request.body?.note || '').trim();
    if (!note || note.length > 2000) throw httpError('bad_request', 400);
    const disputeId = await db.openDispute({ product, productAccountId, note });
    return { ok: true, disputeId };
  });

  function dashCookie(reply, token) {
    const secure = config.secureCookies ? '; Secure' : '';
    reply.header('set-cookie', `mushrum_dash=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/dash; Max-Age=${SESSION_MS / 1000}${secure}`);
  }

  function clearDashCookie(reply) {
    reply.header('set-cookie', 'mushrum_dash=; HttpOnly; SameSite=Strict; Path=/dash; Max-Age=0');
  }

  function dashSession(request) {
    if (!config.dashAdminHash) return null;
    return readSession(cookie(request.headers.cookie, 'mushrum_dash'), config.dashAdminHash, now());
  }

  app.get('/dash', async (request, reply) => {
    reply.type('text/html; charset=utf-8');
    if (!dashSession(request)) return loginPage(false);
    const rows = await db.trustCounts();
    return countsPage(rows);
  });

  app.post('/dash/login', async (request, reply) => {
    reply.type('text/html; charset=utf-8');
    if (!config.dashAdminHash) throw httpError('dash_unconfigured', 503);
    if (!dashLimit.allow('dash-login').ok) throw httpError('rate_limited', 429);
    const password = String(request.body?.password || '');
    const ok = await verifyPassword(password, config.dashAdminHash);
    if (!ok) return reply.code(401).send(loginPage(true));
    dashCookie(reply, signSession(now() + SESSION_MS, config.dashAdminHash));
    return reply.redirect('/dash');
  });

  app.post('/dash/logout', async (request, reply) => {
    clearDashCookie(reply);
    return reply.redirect('/dash');
  });

  registerAdmin(app, { config, db, now, httpError, accountId, requireConsent, bearer, cookie, onAdminFallback });

  return app;
}
