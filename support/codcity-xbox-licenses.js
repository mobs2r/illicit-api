'use strict';
// Server-only Xbox website licensing. Never accepts ownership, product IDs,
// Xbox tokens or account IDs from a browser. Microsoft product visibility is
// required independently of the user's consent and subscription.
const crypto = require('node:crypto');
const https = require('node:https');
const tls = require('node:tls');
const { validateCatalog, requiredMap, entitlementStatus, catalogSummary } = require('./codcity-xbox-catalog');

const TITLES = Object.freeze(['cod3', 'cod4', 'waw', 'black-ops', 'mw3']);
const SCOPE = 'xboxlive.signin xboxlive.offline_access';
const TOKEN_PROVIDER = 'codcity_xbox_licenses';
const ENDPOINTS = Object.freeze({
  service: 'https://service.auth.xboxlive.com/service/authenticate',
  user: 'https://user.auth.xboxlive.com/user/authenticate',
  xsts: 'https://xsts.auth.xboxlive.com/xsts/authorize',
  query: 'https://collections.mp.microsoft.com/v9.0/collections/publisherQuery',
  oauth: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token'
});
const fail = code => Object.assign(new Error(code), { code });
const NETWORK_CODES = new Set(['ENOTFOUND','EAI_AGAIN','ECONNRESET','ECONNREFUSED','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','EPIPE','EPROTO',
  'ERR_TLS_CERT_ALTNAME_INVALID','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','DEPTH_ZERO_SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED','ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE','ERR_SSL_TLSV1_ALERT_UNKNOWN_CA','ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR',
  'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE','ERR_SSL_WRONG_VERSION_NUMBER']);
const FAILURE_KINDS = new Set(['http-error','invalid-json','response-too-large','timeout','network-error','tls-client-certificate-rejected','tls-client-certificate-required','invalid-token','storage-error']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function safeDiagnostic(error) {
  const source = error?.diagnostic || {}, result = {};
  if (Number.isInteger(source.httpStatus) && source.httpStatus >= 100 && source.httpStatus <= 599) result.httpStatus = source.httpStatus;
  if (Number.isInteger(source.xerr) && source.xerr >= 0 && source.xerr <= 0xffffffff) result.xerr = source.xerr;
  if (UUID.test(source.requestId || '')) result.requestId = source.requestId;
  if (FAILURE_KINDS.has(source.reason)) result.reason = source.reason;
  if (NETWORK_CODES.has(error?.code)) result.transportCode = error.code;
  if (['invalid_client','invalid_grant','invalid_request','invalid_scope','unauthorized_client'].includes(source.oauthError)) result.oauthError = source.oauthError;
  // Convert TLS messages to fixed categories; never log the original message.
  if (/bad certificate|unknown ca|certificate unknown|certificate expired/i.test(error?.message || '')) result.reason = 'tls-client-certificate-rejected';
  if (/certificate required/i.test(error?.message || '')) result.reason = 'tls-client-certificate-required';
  return result;
}
function providerFailure(code, diagnostic) { return Object.assign(fail(code), { diagnostic:safeDiagnostic({diagnostic}) }); }

function productMap(raw) {
  const source = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw fail('configuration-required');
  const result = {}, seen = new Set();
  for (const [title, entries] of Object.entries(source)) {
    if (!TITLES.includes(title) || !Array.isArray(entries) || !entries.length || entries.length > 10) throw fail('configuration-required');
    result[title] = entries.map(entry => {
      // Explicit SKU and platform prevent substituting DLC, trials, a newer
      // same-named CoD, or a subscription product for the required base game.
      if (!/^[A-Z0-9]{12}$/.test(entry?.productId || '') || !/^[A-Z0-9]{4}$/.test(entry?.skuId || '')
          || entry.platform !== 'Xbox' || (entry.visibilityConfirmed !== undefined && typeof entry.visibilityConfirmed !== 'boolean')) throw fail('configuration-required');
      const key = `${entry.productId}:${entry.skuId}`;
      if (seen.has(key)) throw fail('configuration-required');
      seen.add(key);
      return { productId: entry.productId, skuId: entry.skuId, visibilityConfirmed: entry.visibilityConfirmed === true };
    });
  }
  if (!seen.size) throw fail('configuration-required');
  return result;
}

// Xbox proof-of-possession format: version, Windows FILETIME, P1363 ES256.
// See Microsoft's "Title service calls to Xbox services" signing contract.
function xboxSignature(url, body, authorization, privateKey, now, maxBodyBytes = Infinity) {
  const version = Buffer.alloc(4), timestamp = Buffer.alloc(8), zero = Buffer.from([0]);
  version.writeUInt32BE(1);
  timestamp.writeBigUInt64BE((BigInt(now) + 11644473600000n) * 10000n);
  const target = new URL(url);
  const bytes = Buffer.from(body);
  const input = Buffer.concat([version, zero, timestamp, zero, Buffer.from('POST'), zero,
    Buffer.from(target.pathname + target.search), zero, Buffer.from(authorization || ''), zero,
    bytes.subarray(0, Math.min(bytes.length, maxBodyBytes)), zero]);
  const signature = crypto.sign('sha256', input, { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return Buffer.concat([version, timestamp, signature]).toString('base64');
}

function microsoftRequest(url, { body, headers = {}, pfx, passphrase } = {}, { requestImpl = https.request } = {}) {
  if (!Object.values(ENDPOINTS).includes(url)) return Promise.reject(fail('service-unavailable'));
  return new Promise((resolve, reject) => {
    let timer;
    const req = requestImpl(url, { method: 'POST', minVersion: 'TLSv1.2',
      ...(pfx ? { pfx, passphrase } : {}), headers: { Accept: 'application/json',
        'Content-Type': 'application/json', 'User-Agent': 'Illicit-CodCity-License/1.0', ...headers,
        'Content-Length': Buffer.byteLength(body || '') } }, res => {
      const chunks = []; let length = 0;
      res.on('data', part => {
        length += part.length;
        if (length > 2 * 1024 * 1024) req.destroy(providerFailure('service-unavailable', {reason:'response-too-large'}));
        else chunks.push(part);
      });
      res.on('error', error => { clearTimeout(timer); reject(Object.assign(error,{diagnostic:{reason:'network-error'}})); });
      res.on('aborted', () => { clearTimeout(timer); reject(providerFailure('service-unavailable',{reason:'network-error'})); });
      res.on('end', () => {
        clearTimeout(timer);
        let data; try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        if (res.statusCode < 200 || res.statusCode >= 300) {
          // Classification must not depend on an error response being JSON.
          return reject(providerFailure(url === ENDPOINTS.oauth && [400, 401].includes(res.statusCode) ? 'consent-required' : res.statusCode === 429 ? 'rate-limited'
            : [401, 403].includes(res.statusCode) ? 'authorization-required' : 'service-unavailable', {
              httpStatus:res.statusCode,reason:'http-error',xerr:data?.XErr,oauthError:data?.error,
              requestId:res.headers?.['x-xblcorrelationid'] || res.headers?.['ms-requestid']
            }));
        }
        if (!data || typeof data !== 'object' || Array.isArray(data)) return reject(providerFailure('service-unavailable',{httpStatus:res.statusCode,reason:'invalid-json'}));
        resolve(data);
      });
    });
    const timeout = () => req.destroy(Object.assign(providerFailure('service-unavailable',{reason:'timeout'}),{code:'ETIMEDOUT'}));
    timer = setTimeout(timeout, 10000);
    req.setTimeout(7000, timeout);
    req.on('error', error => { clearTimeout(timer); reject(error); });
    req.end(body);
  });
}

function summarize(items, products, now, tokenExpiry) {
  const titles = {}, checkedAt = now;
  for (const title of TITLES) {
    if (!products[title]) { titles[title] = { status: 'not-configured', provider: 'xbox' }; continue; }
    const claims = products[title].map(p => entitlementStatus(items, p.productId, p.skuId, 'Game', now, p.visibilityConfirmed));
    const valid = claims.filter(c => c.status === 'verified');
    const expiresAt = valid.length ? Math.min(now + 120000, tokenExpiry, Math.max(...valid.map(c => c.expiresAt))) : 0;
    titles[title] = { status: expiresAt > now ? 'verified' : claims.some(c => c.status === 'unconfirmed') ? 'unconfirmed' : 'not-found', provider: 'xbox', expiresAt };
  }
  const verified = TITLES.every(title => titles[title].status === 'verified');
  return { schema: 1, provider: 'xbox', configured: true, status: 'checked', checkedAt,
    expiresAt: Math.min(now + 120000, tokenExpiry), titles,
    access: { status: verified ? 'verified' : 'locked', expiresAt: verified ? Math.min(...TITLES.map(t => titles[t].expiresAt)) : 0 } };
}

function createXboxLicenseService({ env = process.env, clientId, clientSecret, callbackUrl,
  getGrant, saveGrant, request = microsoftRequest, now = Date.now, validateCertificate = true, catalogData, log = () => {} } = {}) {
  let products = {}, catalog, certificate, configured = false, configurationIssue = 'credentials-missing';
  try {
    if (env.CODCITY_XBOX_LICENSE_ENABLED !== 'true' || !clientId || !clientSecret || !callbackUrl
        || env.CODCITY_XBOX_LICENSE_SANDBOX !== 'RETAIL' || !env.CODCITY_XBOX_PFX_PASSWORD
        || !env.CODCITY_XBOX_PFX_BASE64) throw fail('configuration-required');
    configurationIssue = 'catalog-invalid';
    if (env.CODCITY_XBOX_LICENSE_CATALOG === 'bundled') {
      catalog = validateCatalog(catalogData || require('./codcity-xbox-catalog.json'));
      products = productMap(requiredMap(catalog));
    }
    // An explicit nonempty mapping can override the five existing required
    // titles. Catalog lookup is not a claim of publisher visibility/approval.
    const overrides = JSON.parse(env.CODCITY_XBOX_LICENSE_PRODUCTS || '{}');
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw fail('configuration-required');
    if (Object.keys(overrides).length) products = { ...products, ...productMap(overrides) };
    if (!Object.keys(products).length) throw fail('configuration-required');
    certificate = Buffer.from(env.CODCITY_XBOX_PFX_BASE64, 'base64');
    configurationIssue = 'certificate-invalid';
    if (validateCertificate) tls.createSecureContext({ pfx: certificate, passphrase: env.CODCITY_XBOX_PFX_PASSWORD });
    configured = true; configurationIssue = null;
  } catch { /* Incomplete/invalid setup never takes down ordinary sign-in. */ }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const proof = { ...publicKey.export({ format: 'jwk' }), alg: 'ES256', use: 'sig' };
  let serviceToken, servicePending;
  const checks = new Map(), pending = new Map();
  const unavailable = status => ({ schema: 1, provider: 'xbox', configured, status,
    ...(!configured ? { configurationIssue } : {}),
    checkedAt: 0, expiresAt: 0, titles: {}, access: { status: 'locked', expiresAt: 0 } });
  async function observe(stage, operation) {
    const started = Date.now();
    const emit = event => { try { log({stage,durationMs:Math.min(120000,Math.max(0,Date.now()-started)),...event}); } catch {} };
    try { const result=await operation(); if(stage!=='grant-read') emit({outcome:'success'}); return result; }
    catch(error) { emit({outcome:'failure',...safeDiagnostic(error)}); throw error; }
  }
  async function signed(url, payload, authorization = '', clientCertificate = false) {
    const body = JSON.stringify(payload);
    // Our bounded product queries fit entirely within the signing policy.
    if (Buffer.byteLength(body) > 8192 && url === ENDPOINTS.query) throw fail('service-unavailable');
    const stage = url===ENDPOINTS.service?'service-auth':url===ENDPOINTS.user?'user-auth':url===ENDPOINTS.xsts?'xsts':'collections';
    return observe(stage, () => request(url, { body, headers: { 'x-xbl-contract-version': '1',
      ...(authorization ? { Authorization: authorization } : {}),
      Signature: xboxSignature(url, body, authorization, privateKey, now()) },
      ...(clientCertificate ? { pfx: certificate, passphrase: env.CODCITY_XBOX_PFX_PASSWORD } : {}) }));
  }
  function token(data) {
    const expiry = Date.parse(data?.NotAfter);
    if (typeof data?.Token !== 'string' || !data.Token || !Number.isFinite(expiry) || expiry <= now() + 5000) throw fail('authorization-required');
    return { value: data.Token, expiry };
  }
  async function service() {
    if (serviceToken?.expiry > now() + 60000) return serviceToken;
    if (!servicePending) servicePending = signed(ENDPOINTS.service,
      { Properties: { ProofKey: proof }, RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT' }, '', true)
      .then(data => (serviceToken = token(data))).finally(() => { servicePending = null; });
    return servicePending;
  }
  async function freshGrant(accountId, grant) {
    if (grant.accessToken && grant.expiresAt > now() + 60000) return grant;
    if (!grant.refreshToken) throw fail('consent-required');
    const result = await observe('oauth-refresh', () => request(ENDPOINTS.oauth, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token',
        refresh_token: grant.refreshToken, scope: SCOPE }).toString() }));
    if (!result.access_token || !Number.isFinite(Number(result.expires_in)) || Number(result.expires_in) <= 0) throw fail('consent-required');
    const next = { accessToken: result.access_token, refreshToken: result.refresh_token || grant.refreshToken,
      expiresAt: now() + Number(result.expires_in) * 1000, scopes: result.scope || SCOPE };
    await observe('grant-refresh-store',()=>saveGrant(accountId, next, grant));
    return next;
  }
  async function run(accountId, original, includeCatalog) {
    const grant = await freshGrant(accountId, original), s = await service();
    const user = token(await signed(ENDPOINTS.user, { RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT',
      Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: 'd=' + grant.accessToken, ProofKey: proof } }));
    // Collections' registered audience is an identifier, not a transport URL.
    // The service-specific Xbox routing table specifies this exact http value;
    // every outbound endpoint remains HTTPS with certificate validation.
    const data = await signed(ENDPOINTS.xsts, { RelyingParty: 'http://licensing.xboxlive.com', TokenType: 'JWT',
      Properties: { SandboxId: 'RETAIL', ServiceToken: s.value, UserTokens: [user.value] } });
    const xsts = token(data), hash = data?.DisplayClaims?.xui?.[0]?.uhs;
    if (typeof hash !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(hash)) throw fail('authorization-required');
    const auth = `XBL3.0 x=${hash};${xsts.value}`;
    const expiry = Math.min(s.expiry, user.expiry, xsts.expiry, grant.expiresAt);
    async function query(pairs, deadline = Date.now() + 14000) {
      const items = [], seen = new Set(); let continuationToken;
      for (let page = 0; page < 10; page++) {
        if (Date.now() >= deadline) throw fail('service-unavailable');
        const result = await signed(ENDPOINTS.query, { productSkuIds: pairs.map(({productId, skuId}) => ({productId, skuId})),
          maxPageSize: 200, validityType: 'All', excludeDuplicates: false,
          ...(continuationToken ? { continuationToken } : {}) }, auth);
        if (!result || typeof result !== 'object' || Array.isArray(result)
            || (result.items !== undefined && !Array.isArray(result.items)) || items.length+(result.items?.length||0)>2000) throw fail('service-unavailable');
        items.push(...(result.items || []));
        continuationToken = result.continuationToken;
        if (!continuationToken) return items;
        if (typeof continuationToken !== 'string' || continuationToken.length > 4096 || seen.has(continuationToken)) throw fail('service-unavailable');
        seen.add(continuationToken);
      }
      throw fail('service-unavailable');
    }
    const requiredPairs = Object.values(products).flat(), items = await query(requiredPairs);
    const result = summarize(items, products, now(), expiry);
    if (catalog && includeCatalog) {
      const outcomes = new Map(), done = new Set();
      for (const p of requiredPairs) { const key = `${p.productId}:${p.skuId}`; done.add(key); outcomes.set(key, { items }); }
      const pairs = catalog.products.flatMap(p => p.skuIds.map(skuId => ({productId:p.productId, skuId})))
        .filter(p => !done.has(`${p.productId}:${p.skuId}`));
      const batches = Array.from({length:Math.ceil(pairs.length/75)}, (_,i) => pairs.slice(i*75,i*75+75));
      let next = 0;
      // Bound optional catalog work. A slow/unauthorized DLC batch must neither
      // discard valid base-game results nor fabricate a missing license.
      const deadline = Date.now() + 16000;
      await Promise.all(Array.from({length:3}, async () => {
        while (next < batches.length && Date.now() < deadline) {
          const batch = batches[next++]; let outcome;
          try { outcome = { items: await query(batch, deadline) }; }
          catch(error) { outcome = {error:['authorization-required','rate-limited'].includes(error.code)?error.code:'service-unavailable'}; }
          for (const p of batch) outcomes.set(`${p.productId}:${p.skuId}`, outcome);
        }
      }));
      result.catalog = catalogSummary(catalog, outcomes, now(), expiry);
      // Catalog work can take seconds; issue a fresh bounded result expiry.
      result.checkedAt = now(); result.expiresAt = Math.min(now()+120000,expiry);
    }
    return {result, grant};
  }
  async function check(accountId, { includeCatalog = false } = {}) {
    if (!configured) return unavailable('configuration-required');
    if (typeof accountId !== 'string' || !accountId) return unavailable('consent-required');
    // Always re-read credentials before using cached grants (unlink/revoke).
    let grant;
    try { grant = await observe('grant-read',()=>getGrant(accountId)); } catch { return unavailable('service-unavailable'); }
    const checkKey = `${accountId}:${includeCatalog ? 'catalog' : 'required'}`;
    if (!grant) { checks.delete(checkKey); return unavailable('consent-required'); }
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(grant)).digest('hex');
    const cached = checks.get(checkKey);
    if (cached?.fingerprint === fingerprint && cached.until > now()) return structuredClone(cached.value);
    if (pending.has(checkKey)) return structuredClone(await pending.get(checkKey));
    const promise = (async () => {
      const completed = await run(accountId, grant, includeCatalog);
      // A disconnect or a different Xbox account selected during an in-flight
      // check must not be overwritten by the previous account's late result.
      const latest = await getGrant(accountId);
      if (!latest || latest.accessToken !== completed.grant.accessToken || latest.refreshToken !== completed.grant.refreshToken) throw fail('consent-required');
      return completed.result;
    })().catch(error => unavailable(
      ['consent-required', 'authorization-required', 'rate-limited'].includes(error.code) ? error.code : 'service-unavailable'))
      .then(value => {
        if (checks.size >= 1000) checks.delete(checks.keys().next().value);
        checks.set(checkKey, { fingerprint, until: Math.min(now() + (value.status === 'checked' ? 30000 : 15000), value.expiresAt || Infinity), value });
        return value;
      }).finally(() => pending.delete(checkKey));
    pending.set(checkKey, promise);
    return structuredClone(await promise);
  }
  return { configured, configurationIssue, check, invalidate: accountId => {
    checks.delete(`${accountId}:catalog`); checks.delete(`${accountId}:required`);
  },
    unavailable, scope: SCOPE, callbackUrl, clientId, clientSecret };
}

module.exports = { createXboxLicenseService, productMap, summarize, xboxSignature, microsoftRequest,
  safeDiagnostic, TITLES, SCOPE, TOKEN_PROVIDER, ENDPOINTS };
