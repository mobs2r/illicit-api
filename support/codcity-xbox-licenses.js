'use strict';
// Server-only Xbox website licensing. Never accepts ownership, product IDs,
// Xbox tokens or account IDs from a browser. Microsoft product visibility is
// required independently of the user's consent and subscription.
const crypto = require('node:crypto');
const https = require('node:https');
const tls = require('node:tls');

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
          || entry.platform !== 'Xbox' || entry.visibilityConfirmed !== true) throw fail('configuration-required');
      const key = `${entry.productId}:${entry.skuId}`;
      if (seen.has(key)) throw fail('configuration-required');
      seen.add(key);
      return { productId: entry.productId, skuId: entry.skuId };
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

function microsoftRequest(url, { body, headers = {}, pfx, passphrase } = {}) {
  if (!Object.values(ENDPOINTS).includes(url)) return Promise.reject(fail('service-unavailable'));
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'POST', minVersion: 'TLSv1.2',
      ...(pfx ? { pfx, passphrase } : {}), headers: { Accept: 'application/json',
        'Content-Type': 'application/json', 'User-Agent': 'Illicit-CodCity-License/1.0', ...headers } }, res => {
      const chunks = []; let length = 0;
      res.on('data', part => {
        length += part.length;
        if (length > 2 * 1024 * 1024) req.destroy(fail('service-unavailable'));
        else chunks.push(part);
      });
      res.on('error', () => reject(fail('service-unavailable')));
      res.on('end', () => {
        let data; try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(fail('service-unavailable')); }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          // Never expose Microsoft response bodies, XUIDs or token material.
          return reject(fail(url === ENDPOINTS.oauth && [400, 401].includes(res.statusCode) ? 'consent-required' : res.statusCode === 429 ? 'rate-limited'
            : [401, 403].includes(res.statusCode) ? 'authorization-required' : 'service-unavailable'));
        }
        resolve(data);
      });
    });
    req.setTimeout(7000, () => req.destroy(fail('service-unavailable')));
    req.on('error', () => reject(fail('service-unavailable')));
    req.end(body);
  });
}

function summarize(items, products, now, tokenExpiry) {
  const titles = {}, checkedAt = now;
  for (const title of TITLES) {
    if (!products[title]) { titles[title] = { status: 'not-configured', provider: 'xbox' }; continue; }
    const matches = items.filter(item => products[title].some(p => p.productId === item.productId && p.skuId === item.skuId));
    // Treat revocations conservatively, including duplicates on later pages.
    const revoked = matches.some(item => ['Revoked', 'Banned', 'Suspended'].includes(item.status));
    const valid = revoked ? [] : matches.filter(item => item.status === 'Active' && item.productKind === 'Game'
      && Number.isFinite(Date.parse(item.startDate)) && Date.parse(item.startDate) <= now
      && Number.isFinite(Date.parse(item.endDate)) && Date.parse(item.endDate) > now
      && item.trialData?.isTrial === false && item.trialData?.isInTrialPeriod === false);
    const expiresAt = valid.length ? Math.min(now + 120000, tokenExpiry, Math.max(...valid.map(item => Date.parse(item.endDate)))) : 0;
    titles[title] = { status: expiresAt > now ? 'verified' : 'not-found', provider: 'xbox', expiresAt };
  }
  const verified = TITLES.every(title => titles[title].status === 'verified');
  return { schema: 1, provider: 'xbox', configured: true, status: 'checked', checkedAt,
    expiresAt: Math.min(now + 120000, tokenExpiry), titles,
    access: { status: verified ? 'verified' : 'locked', expiresAt: verified ? Math.min(...TITLES.map(t => titles[t].expiresAt)) : 0 } };
}

function createXboxLicenseService({ env = process.env, clientId, clientSecret, callbackUrl,
  getGrant, saveGrant, request = microsoftRequest, now = Date.now, validateCertificate = true } = {}) {
  let products = {}, certificate, configured = false;
  try {
    if (env.CODCITY_XBOX_LICENSE_ENABLED !== 'true' || !clientId || !clientSecret || !callbackUrl
        || env.CODCITY_XBOX_LICENSE_SANDBOX !== 'RETAIL' || !env.CODCITY_XBOX_PFX_PASSWORD
        || !env.CODCITY_XBOX_PFX_BASE64) throw fail('configuration-required');
    products = productMap(env.CODCITY_XBOX_LICENSE_PRODUCTS);
    certificate = Buffer.from(env.CODCITY_XBOX_PFX_BASE64, 'base64');
    if (validateCertificate) tls.createSecureContext({ pfx: certificate, passphrase: env.CODCITY_XBOX_PFX_PASSWORD });
    configured = true;
  } catch { /* Incomplete/invalid setup never takes down ordinary sign-in. */ }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const proof = { ...publicKey.export({ format: 'jwk' }), alg: 'ES256', use: 'sig' };
  let serviceToken, servicePending;
  const checks = new Map(), pending = new Map();
  const unavailable = status => ({ schema: 1, provider: 'xbox', configured, status,
    checkedAt: 0, expiresAt: 0, titles: {}, access: { status: 'locked', expiresAt: 0 } });
  async function signed(url, payload, authorization = '', clientCertificate = false) {
    const body = JSON.stringify(payload);
    // Our bounded product queries fit entirely within the signing policy.
    if (Buffer.byteLength(body) > 8192 && url === ENDPOINTS.query) throw fail('service-unavailable');
    return request(url, { body, headers: { 'x-xbl-contract-version': '1',
      ...(authorization ? { Authorization: authorization } : {}),
      Signature: xboxSignature(url, body, authorization, privateKey, now()) },
      ...(clientCertificate ? { pfx: certificate, passphrase: env.CODCITY_XBOX_PFX_PASSWORD } : {}) });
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
    const result = await request(ENDPOINTS.oauth, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token',
        refresh_token: grant.refreshToken, scope: SCOPE }).toString() });
    if (!result.access_token || !Number.isFinite(Number(result.expires_in)) || Number(result.expires_in) <= 0) throw fail('consent-required');
    const next = { accessToken: result.access_token, refreshToken: result.refresh_token || grant.refreshToken,
      expiresAt: now() + Number(result.expires_in) * 1000, scopes: result.scope || SCOPE };
    await saveGrant(accountId, next, grant);
    return next;
  }
  async function run(accountId, original) {
    const grant = await freshGrant(accountId, original), s = await service();
    const user = token(await signed(ENDPOINTS.user, { RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT',
      Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: 'd=' + grant.accessToken, ProofKey: proof } }));
    const data = await signed(ENDPOINTS.xsts, { RelyingParty: 'http://licensing.xboxlive.com', TokenType: 'JWT',
      Properties: { SandboxId: 'RETAIL', ServiceToken: s.value, UserTokens: [user.value] } });
    const xsts = token(data), hash = data?.DisplayClaims?.xui?.[0]?.uhs;
    if (typeof hash !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(hash)) throw fail('authorization-required');
    const auth = `XBL3.0 x=${hash};${xsts.value}`, items = [], seen = new Set();
    let continuationToken;
    for (let page = 0; page < 10; page++) {
      const result = await signed(ENDPOINTS.query, { productSkuIds: Object.values(products).flat(),
        maxPageSize: 200, validityType: 'All', excludeDuplicates: false,
        ...(continuationToken ? { continuationToken } : {}) }, auth);
      if (!result || typeof result !== 'object' || Array.isArray(result)
          || (result.items !== undefined && !Array.isArray(result.items))) throw fail('service-unavailable');
      items.push(...(result.items || []));
      continuationToken = result.continuationToken;
      if (!continuationToken) return { result: summarize(items, products, now(), Math.min(s.expiry, user.expiry, xsts.expiry, grant.expiresAt)), grant };
      if (typeof continuationToken !== 'string' || continuationToken.length > 4096 || seen.has(continuationToken)) throw fail('service-unavailable');
      seen.add(continuationToken);
    }
    throw fail('service-unavailable');
  }
  async function check(accountId) {
    if (!configured) return unavailable('configuration-required');
    if (typeof accountId !== 'string' || !accountId) return unavailable('consent-required');
    // Always re-read credentials before using cached grants (unlink/revoke).
    let grant;
    try { grant = await getGrant(accountId); } catch { return unavailable('service-unavailable'); }
    if (!grant) { checks.delete(accountId); return unavailable('consent-required'); }
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(grant)).digest('hex');
    const cached = checks.get(accountId);
    if (cached?.fingerprint === fingerprint && cached.until > now()) return structuredClone(cached.value);
    if (pending.has(accountId)) return structuredClone(await pending.get(accountId));
    const promise = (async () => {
      const completed = await run(accountId, grant);
      // A disconnect or a different Xbox account selected during an in-flight
      // check must not be overwritten by the previous account's late result.
      const latest = await getGrant(accountId);
      if (!latest || latest.accessToken !== completed.grant.accessToken || latest.refreshToken !== completed.grant.refreshToken) throw fail('consent-required');
      return completed.result;
    })().catch(error => unavailable(
      ['consent-required', 'authorization-required', 'rate-limited'].includes(error.code) ? error.code : 'service-unavailable'))
      .then(value => {
        if (checks.size >= 1000) checks.delete(checks.keys().next().value);
        checks.set(accountId, { fingerprint, until: Math.min(now() + (value.status === 'checked' ? 30000 : 15000), value.expiresAt || Infinity), value });
        return value;
      }).finally(() => pending.delete(accountId));
    pending.set(accountId, promise);
    return structuredClone(await promise);
  }
  return { configured, check, invalidate: accountId => checks.delete(accountId),
    unavailable, scope: SCOPE, callbackUrl, clientId, clientSecret };
}

module.exports = { createXboxLicenseService, productMap, summarize, xboxSignature, microsoftRequest,
  TITLES, SCOPE, TOKEN_PROVIDER, ENDPOINTS };
