'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const serverPath = path.join(root, 'server.js');
const indexPath = path.join(root, 'index.html');
const packagePath = path.join(root, 'package.json');
const server = fs.readFileSync(serverPath, 'utf8');
const index = fs.readFileSync(indexPath, 'utf8') + '\n' + fs.readFileSync(path.join(root, 'support/community-qol-client.js'), 'utf8');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const restrictedReadme = fs.readFileSync(path.join(root, 'READEM.md'), 'utf8');
const distributionGuide = fs.readFileSync(path.join(root, 'support', 'DISTRIBUTION.md'), 'utf8');
const embedLayerGuide = fs.readFileSync(path.join(root, 'support', 'EMBED-LAYERS.md'), 'utf8');
const integrationReadme = fs.readFileSync(path.join(root, 'support', 'integrations', 'README.md'), 'utf8');
const webfishingReadme = fs.readFileSync(path.join(root, 'support', 'integrations', 'webfishing_lure', 'README.md'), 'utf8');
const webfishingBridge = fs.readFileSync(path.join(root, 'support', 'integrations', 'webfishing_lure', 'gdweave', 'bridge', 'Mod.cs'), 'utf8');
const webfishingBepInExBridge = fs.readFileSync(path.join(root, 'support', 'integrations', 'webfishing_lure', 'bepinex', 'IllicitWebfishingBridge.cs'), 'utf8');
const genericHttpReadme = fs.readFileSync(path.join(root, 'support', 'integrations', 'generic_http', 'README.md'), 'utf8');
const integrationDownloads = fs.readFileSync(path.join(root, 'support', 'integration-downloads.js'), 'utf8');
const phpEntrypoint = fs.readFileSync(path.join(root, 'index.php'), 'utf8');
const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
const startupSql = fs.readFileSync(path.join(root, 'support', 'start-up.sql'), 'utf8');
const schemaBootstrap = fs.readFileSync(path.join(root, 'support', 'schema-bootstrap.js'), 'utf8');

function bootSchemaHas(marker) {
  return schemaBootstrap.includes(marker) || server.includes(marker);
}
const continuedDevPath = path.join(root, 'support', 'continued-dev.sql');
const continuedDevSql = fs.existsSync(continuedDevPath) ? fs.readFileSync(continuedDevPath, 'utf8') : '';
const postgresParameterCheck = fs.readFileSync(path.join(root, 'support', 'check-postgres-parameter-reuse.js'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
const lines = server.split(/\r?\n/);
const failures = [];

function fail(message) {
  failures.push(message);
}

function sourceBlock(startMarker, endMarker) {
  const start = server.indexOf(startMarker);
  const end = server.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) {
    fail(`Could not inspect source block: ${startMarker}`);
    return '';
  }
  return server.slice(start, end);
}

function contentBlock(source, startMarker, endMarker, label = startMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) {
    fail(`Could not inspect source block: ${label}`);
    return '';
  }
  return source.slice(start, end);
}

function openDivClassesAt(source, offset) {
  const stack = [];
  const divPattern = /<div\b[^>]*>|<\/div\s*>/gi;
  const markup = source.slice(0, offset);
  for (const match of markup.matchAll(divPattern)) {
    if (/^<\/div/i.test(match[0])) {
      stack.pop();
      continue;
    }
    const classMatch = match[0].match(/\bclass\s*=\s*["']([^"']*)["']/i);
    stack.push(classMatch ? classMatch[1].split(/\s+/).filter(Boolean) : []);
  }
  return stack.flat();
}

function catalogFieldValue(source, field) {
  const stringMatch = source.match(new RegExp(`\\b${field}:\\s*(['"])(.*?)\\1`));
  if (stringMatch) return stringMatch[2];
  const primitiveMatch = source.match(new RegExp(`\\b${field}:\\s*(true|false|-?\\d+(?:\\.\\d+)?|[A-Z][A-Z0-9_]*)\\b`));
  if (!primitiveMatch) return undefined;
  if (primitiveMatch[1] === 'true') return true;
  if (primitiveMatch[1] === 'false') return false;
  if (/^-?\d/.test(primitiveMatch[1])) return Number(primitiveMatch[1]);
  return primitiveMatch[1];
}

function parseCatalog(source) {
  const items = new Map();
  for (const line of source.split(/\r?\n/)) {
    const idMatch = line.match(/\{\s*id:\s*'([^']+)'/);
    if (!idMatch) continue;
    const id = idMatch[1];
    if (items.has(id)) fail(`Duplicate catalog item: ${id}`);
    items.set(id, {
      id,
      type: catalogFieldValue(line, 'type'),
      price: catalogFieldValue(line, 'price'),
      rarity: catalogFieldValue(line, 'rarity'),
      marketable: catalogFieldValue(line, 'marketable'),
      tradable: catalogFieldValue(line, 'tradable'),
      repairable: catalogFieldValue(line, 'repairable'),
      storeHidden: catalogFieldValue(line, 'storeHidden'),
      spinnerOnly: catalogFieldValue(line, 'spinnerOnly'),
      retired: catalogFieldValue(line, 'retired'),
      nightOnly: catalogFieldValue(line, 'nightOnly'),
      nightShopOnly: catalogFieldValue(line, 'nightShopOnly'),
      alwaysShop: catalogFieldValue(line, 'alwaysShop'),
      dailyShopOnly: catalogFieldValue(line, 'dailyShopOnly'),
      eventShopOnly: catalogFieldValue(line, 'eventShopOnly'),
      profileUtility: catalogFieldValue(line, 'profileUtility'),
      cryptoDonationOnly: catalogFieldValue(line, 'cryptoDonationOnly')
    });
  }
  return items;
}

const routes = [];
function collectRoutes(sourceLines, fileLabel) {
  for (let index = 0; index < sourceLines.length; index += 1) {
    const match = sourceLines[index].match(/^\s*app\.(get|post|put|patch|delete|options)\(\s*(['"`])([^'"`]+)\2\s*,(.*)$/);
    if (!match) continue;
    routes.push({
      line: fileLabel ? `${fileLabel}:${index + 1}` : index + 1,
      method: match[1].toUpperCase(),
      path: match[3],
      handlers: match[4]
    });
  }
}
collectRoutes(lines, '');
collectRoutes(fs.readFileSync(path.join(root, 'support', 'css', 'routes.js'), 'utf8').split(/\r?\n/), 'support/css/routes.js');

const routeKeys = new Map();
for (const route of routes) {
  const key = `${route.method} ${route.path}`;
  const matches = routeKeys.get(key) || [];
  matches.push(route.line);
  routeKeys.set(key, matches);
}
for (const [key, routeLines] of routeKeys) {
  if (routeLines.length > 1) fail(`Duplicate route ${key} at lines ${routeLines.join(', ')}`);
}

// requireSignedIn is the Mushrum Cloud session check. Banned accounts still use it so they can opt out.
const authenticatedHandler = /\brequire(?:User|AdultAccess|ChatModerator|WebfishingToken|LockLinkDevice|ApiKey|CodcityKey|CodcityMatchReport|ChasterExtension(?:MainSession|Configuration)|SignedIn)\b/;
const intentionallyPublicMutations = new Set([
  'POST /api/auth/register',
  'POST /api/auth/local',
  'POST /api/auth/2fa/verify',
  // Public wallet sign-in uses a one-use, short-lived SIWE challenge and
  // independently verified signature before a server session can be issued.
  'POST /api/auth/wallet/challenge',
  'POST /api/auth/wallet/verify',
  'POST /api/auth/recovery/request',
  'POST /api/auth/recovery/reset',
  // Authenticated with Didit's timestamped HMAC signature, not a user token.
  'POST /api/adult-verification/didit/webhook',
  'POST /api/locked-launch/bridge/:id/events',
  // Classic CS:S / 1.6 servers authenticate with a bridge token, not a user session.
  'POST /api/locked-launch/bridge/classic/events',
  'POST /api/logout',
  'POST /api/game/pachinko-score',
  'POST /api/integrations/webfishing/steam-auth',
  // One-time, two-minute grant created only after an authenticated Omerta
  // browser session authorizes its active Chaster-Strike extension session.
  'POST /api/locklink/oauth/claim'
]);

for (const route of routes) {
  const key = `${route.method} ${route.path}`;
  const mutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.method);
  if (mutation && route.path.startsWith('/api/') && !authenticatedHandler.test(route.handlers) && !intentionallyPublicMutations.has(key)) {
    fail(`Mutation lacks declared authentication: ${key} (line ${route.line})`);
  }
  if (route.path.startsWith('/api/private/') && !/\brequireApiKey\b/.test(route.handlers)) {
    fail(`Private route lacks API-key middleware: ${key} (line ${route.line})`);
  }
  if (route.path.startsWith('/api/integrations/webfishing/')
      && ![
        '/api/integrations/webfishing/steam-auth',
        '/api/integrations/webfishing/manifest', // Public, static bootstrap metadata; checked below.
        '/api/integrations/webfishing/public-balance/:steamId',
        '/api/integrations/webfishing/join/:sessionId'
      ].includes(route.path)
      && !/\brequireWebfishingToken\b/.test(route.handlers)) {
    fail(`WEBFISHING route lacks scoped-token middleware: ${key} (line ${route.line})`);
  }
  // Cod.City's game server has its own secret, never the main API_SECRET.
  const signedMatchReport = route.path === '/api/integrations/codcity/match-reports' && /\brequireCodcityMatchReport\b/.test(route.handlers);
  if (route.path.startsWith('/api/integrations/codcity/') && !/\brequireCodcityKey\b/.test(route.handlers) && !signedMatchReport) {
    fail(`Cod.City route lacks its scoped key middleware: ${key} (line ${route.line})`);
  }
  const adultRoute = route.path.startsWith('/api/chasterstrike')
    || route.path === '/api/chaster/locks'
    || (route.path.startsWith('/api/locked-launch/') && !route.path.startsWith('/api/locked-launch/bridge/'));
  const extensionTokenRoute = route.path.startsWith('/api/chasterstrike/extension/')
    && /\brequireChasterExtension(?:MainSession|Configuration)\b/.test(route.handlers);
  if (adultRoute && !/\brequireAdultAccess\b/.test(route.handlers) && !extensionTokenRoute) {
    fail(`Adult route lacks age-gate middleware: ${key} (line ${route.line})`);
  }
  if (/^\/api\/me\/(?:e621|lovense|pishock)-link$/.test(route.path)
      && route.method !== 'DELETE'
      && !/\brequireAdultAccess\b/.test(route.handlers)) {
    fail(`Adult connection route lacks age-gate middleware: ${key} (line ${route.line})`);
  }
}

const garrysLockRoute = routes.find(route => route.path === '/support/garrys_lock/:file(*)');
if (!garrysLockRoute || !/\brequireUser\b/.test(garrysLockRoute.handlers) || !/\brequireAdultAccess\b/.test(garrysLockRoute.handlers)) {
  fail('Adult Garry\'s Lock support files must require a signed-in, age-verified account');
}

if (/req\.query\.token/.test(server)) {
  fail('Routes must use the shared authentication-token extractor instead of reading req.query.token directly');
}
if ((server.match(/allowQuery:\s*true/g) || []).length !== 1) {
  fail('Query-string tokens must be limited to the one-time game bridge compatibility path');
}
const requestAuthTokenBlock = sourceBlock('function getRequestAuthToken', 'async function requireUser');
for (const marker of ['headers?.authorization', 'readCookie(req, cookieName)', 'options.allowQuery === true']) {
  if (!requestAuthTokenBlock.includes(marker)) fail(`Shared authentication-token extraction is missing: ${marker}`);
}
const lockedLaunchBridgeTokenBlock = sourceBlock('function lockedLaunchBridgeToken', 'async function authenticateLockedLaunchBridge');
if (!/getRequestAuthToken\(req/.test(lockedLaunchBridgeTokenBlock) || !/allowQuery:\s*true/.test(lockedLaunchBridgeTokenBlock)) {
  fail('The one-time game bridge must use the shared token extractor for its compatibility query token');
}
if (/headers\.authorization\?\.split/.test(server)) {
  fail('Routes must use shared authentication middleware instead of parsing Authorization by hand');
}
if (/\/api\/me\?token=/.test(index)) {
  fail('The browser must not place session tokens in request URLs');
}
if (/linkToken/.test(server) || /linkToken/.test(index)) {
  fail('OAuth account linking must use one-time tickets instead of login tokens in URLs');
}
if (/redirectWithParams\([^\n]+\{\s*token\b/.test(server)) {
  fail('OAuth completion must not place session tokens in redirect URLs');
}
for (const marker of [
  "resolveOAuthCallbackUrl('google'",
  "resolveOAuthCallbackUrl('chaster'",
  '{ signedIn: 1, steamId',
  '{ signedIn: 1, accountId',
  "params.get('signedIn')",
  'await recoverApiSessionToken()'
]) {
  if (!server.includes(marker) && !index.includes(marker)) fail(`OAuth resilience marker is missing: ${marker}`);
}
for (const marker of [
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/games_lite',
  'fetchGoogleProfileConnections(accessToken)',
  "if (identity?.provider === 'google') return publicGoogleProfilePayloads(identity);",
  "app.patch('/api/me/google-profile-display', requireUser",
  "app.get('/auth/google', beginAuth('google', { scope: GOOGLE_PROFILE_SCOPES }))"
]) {
  if (!server.includes(marker)) fail(`Google child-profile integration is missing: ${marker}`);
}
if (!server.includes("if (provider === 'google') return null;")
    || !index.includes("if (provider === 'google') return '';")) {
  fail('The parent Google identity must not resolve to a public profile URL');
}
if (!startupSql.includes("metadata jsonb NOT NULL DEFAULT '{}'::jsonb")
    || !startupSql.includes("WHERE provider = 'google' AND display_on_profile = true")) {
  fail('Google child profiles need auth identity metadata and a private parent identity migration');
}
for (const marker of [
  "profileConnections: identity.provider === 'google' ? identity.profileConnections || {} : null",
  "data-google-profile-visibility",
  "await setGoogleProfileDisplay(service",
  "provider === 'google' || identity.displayOnProfile !== false"
]) {
  if (!index.includes(marker)) fail(`Google child-profile controls are missing: ${marker}`);
}
const browserAuthUrlBlock = contentBlock(index, 'function authProviderUrl', 'async function steamAuthUrl', 'browser OAuth provider allowlist');
for (const provider of ['battlenet', 'osu', 'strava', 'bitbucket', 'patreon', 'tiktok']) {
  if (!server.includes(`app.get('/auth/${provider}'`)
      || !server.includes(`app.get('/auth/${provider}/callback'`)
      || !server.includes(`${provider}: {`)
      || !index.includes(`${provider}: { name:`)
      || !browserAuthUrlBlock.includes(`'${provider}'`)) {
    fail(`${provider} OAuth is not fully registered across server routes and browser metadata`);
  }
}
const expandedOAuthProviders = [
  'riot', 'gitlab', 'digitalocean', 'heroku', 'linkedin', 'entra', 'slack',
  'atlassian', 'stripe', 'paypal', 'coinbase', 'pinterest', 'line', 'apple',
  'bungie', 'eve', 'huggingface', 'netlify', 'linear', 'school42', 'naver',
  'kakao', 'salesforce', 'notion', 'box', 'dropbox', 'etsy'
];
const expandedOAuthRouteBlock = sourceBlock('for (const provider of EXPANDED_DIRECT_OAUTH_PROVIDERS)', "app.get('/api/me'");
for (const provider of expandedOAuthProviders) {
  if (!server.includes(`'${provider}'`)
      || !server.includes(`${provider}: {`)
      || !index.includes(`${provider}: { name:`)
      || !browserAuthUrlBlock.includes(`'${provider}'`)) {
    fail(`${provider} OAuth is not fully registered across server and browser metadata`);
  }
}
for (const marker of ['beginDirectOAuth(req, res, provider)', 'completeDirectOAuth(req, res, provider)']) {
  if (!expandedOAuthRouteBlock.includes(marker)) fail(`Expanded OAuth route loop is missing: ${marker}`);
}
for (const marker of [
  'const LINK_ONLY_AUTH_PROVIDER_NAMES = new Set([',
  "'linear', 'notion', 'dropbox', 'etsy'",
  'profileFromToken: verifyAppleIdentityToken',
  'crypto.createPublicKey',
  "tokenRequestJson: true",
  "provider: 'walletconnect'"
]) {
  if (!server.includes(marker)) fail(`Expanded OAuth safety marker is missing: ${marker}`);
}
for (const marker of [
  'profileFromToken: eveProfileFromToken',
  'profileFromToken: linearProfileFromToken',
  'profileFromToken: notionProfileFromToken',
  'profileFromToken: dropboxProfileFromToken',
  "omitTokenClientSecret: true",
  "authParams: { owner: 'user' }",
  "userInfoHeaders: config => ({ 'x-api-key':"
]) {
  if (!server.includes(marker)) fail(`Expanded OAuth provider-specific behavior is missing: ${marker}`);
}
if (!index.includes("const FINANCE_CONNECTION_PROVIDERS = ['stripe', 'paypal', 'coinbase']")) {
  fail('Finance providers must remain in the account-link UI instead of primary sign-in');
}
if (!server.includes("authorizationClientIdParam: 'client_key'")
    || !server.includes("tokenClientIdParam: 'client_key'")) {
  fail('TikTok OAuth must use client_key for both authorization and token exchange');
}
for (const marker of [
  "authorizationUrl: 'https://www.deviantart.com/oauth2/authorize'",
  "userInfoUrl: 'https://www.deviantart.com/api/v1/oauth2/user/whoami'",
  "scope: 'basic user'",
  "authorizationUrl: 'https://auth.fanvue.com/oauth2/auth'",
  "userInfoUrl: 'https://api.fanvue.com/v1/users/me'",
  "scope: 'read:self'",
  "'X-Fanvue-API-Version': '2025-06-26'",
  'persistRefreshToken: false',
  "ADULT_AUTH_PROVIDER_NAMES = new Set(['chaster', 'fanvue'])",
  'clearProviderTokensWhenUnlinked',
  "readOnly: false",
  'Stripe Connect scope read_write is a merchant write grant'
]) {
  if (!server.includes(marker)) fail(`Creator OAuth marker is missing: ${marker}`);
}
if (/weasyl/i.test(server)) fail('Weasyl OAuth must stay out of this server');
const fanvueOauth = contentBlock(server, '  fanvue: {', '};', 'Fanvue direct OAuth config');
if (!fanvueOauth.includes("scope: 'read:self'") || /offline_access|read:chat|read:media|write:/.test(fanvueOauth)) {
  fail('Fanvue OAuth must stay on read:self without refresh, chat, media, or write scopes');
}
if (!index.includes("'deviantart'") || !index.includes("'fanvue'") || !index.includes("ADULT_OAUTH_CONNECTION_PROVIDERS = ['chaster', 'fanvue']")) {
  fail('DeviantArt and Fanvue are not registered in the browser account linker');
}

const recipientSearchBlock = sourceBlock("app.get('/api/public/players/search'", "app.get('/api/public/leaderboard'");
for (const marker of [
  'requireUser',
  'lower(username)',
  'uid = $2::bigint',
  'LIMIT 8',
  'steam_id <> $1'
]) {
  if (!recipientSearchBlock.includes(marker)) fail(`Coin-recipient search is missing: ${marker}`);
}
const coinTransferBlock = sourceBlock("app.post('/api/game/send'", "app.get('/api/game/daily-spin'");
for (const marker of [
  'recipientUid',
  'resolvePublicPlayerIdByUid',
  'resolvePublicPlayerIdByUsername',
  'deleted_at IS NULL FOR UPDATE',
  'recipient: {'
]) {
  if (!coinTransferBlock.includes(marker)) fail(`UID-aware coin transfer is missing: ${marker}`);
}
for (const marker of [
  'role="combobox"',
  'sendRecipientSuggestions',
  'sendRecipientSelection.uid',
  'Choose a player from the username and UID matches.'
]) {
  if (!index.includes(marker)) fail(`Coin-recipient picker is missing: ${marker}`);
}

const chaoticSanitizerBlock = sourceBlock('const CHAOTIC_PROFILE_WIDGET_PROVIDERS', 'async function applyInactivityTaxWithoutBlockingAuth');
if (/\bfetch\s*\(/.test(chaoticSanitizerBlock) || /cron/i.test(chaoticSanitizerBlock)) {
  fail('Chaotic profile integrations must not scrape or schedule work on the server');
}
for (const marker of [
  'chaotic_integrations jsonb',
  'sanitizeChaoticIntegrations(player.chaotic_integrations)',
  'const CHAOTIC_PROFILE_WIDGETS',
  'const CHAOTIC_FETCH_HOSTS',
  'https://api.allorigins.win/raw?url=',
  'hydrateChaoticProfileWidgets(panel'
]) {
  if (!server.includes(marker) && !index.includes(marker) && !startupSql.includes(marker)) {
    fail(`Client-side profile widget marker is missing: ${marker}`);
  }
}
if (!index.includes('overflow: visible;')
    || !index.includes('function poolTrayTurnIndicatorHtml(owner)')
    || index.includes('class="pool-tray-label"')) {
  fail('Pool table edges or visual-only turn indicators regressed');
}
if (!/app\.post\('\/api\/auth\/link-ticket', requireUser/.test(server) || !/consumeAuthLinkTicket/.test(server)) {
  fail('OAuth account linking must issue and consume authenticated one-time tickets');
}
const authInactivityBlock = sourceBlock('async function applyInactivityTaxWithoutBlockingAuth', 'const SCRATCHER_SYMBOLS');
if (!/withSavepoint/.test(authInactivityBlock) || !/logEndpointError/.test(authInactivityBlock)) {
  fail('Sign-in inactivity updates must roll back and log without blocking authentication');
}
if ((server.match(/applyInactivityTaxWithoutBlockingAuth\(/g) || []).length < 4) {
  fail('Local, OAuth, and session-cookie authentication must use the non-blocking inactivity wrapper');
}
const localLoginBlock = sourceBlock("app.post('/api/auth/local'", "app.post('/api/me/credentials'");
if (!/failureStage = 'session creation'/.test(localLoginBlock) || !/response\.stage = failureStage/.test(localLoginBlock)) {
  fail('Local sign-in failures must identify their post-password failure stage');
}
if (!/lower\(login_username\) = \$1/.test(localLoginBlock)) {
  fail('Local sign-in must retain a legacy username fallback when the normalized column is empty');
}
if (!/let publicEconomyRefreshTimer = null;/.test(index)
    || !/clearTimeout\(publicEconomyRefreshTimer\);\s+if \(!currentUser\) \{\s+publicEconomyRefreshTimer = null;/.test(index)
    || !/publicEconomyRefreshTimer = null;\s+if \(!currentUser\) return;/.test(index)) {
  fail('Public economy refresh scheduling must declare and retire its timer safely');
}
const adultMiddlewareBlock = sourceBlock('async function requireAdultAccess', 'async function fetchJsonWithTimeout');
if (!/requestHasAdultAccess/.test(adultMiddlewareBlock)) {
  fail('Adult middleware must require a fresh signed browser-session proof');
}
const adultSessionRoute = sourceBlock("app.post('/api/me/adult-session'", "app.delete('/api/me/adult-session'");
if (!/signAdultSessionProof/.test(adultSessionRoute) || !/accountHasAdultAccess/.test(adultSessionRoute)) {
  fail('Adult session establishment must require a durable provider decision and issue a signed session proof');
}
const ageVerificationRoutes = sourceBlock("app.get('/api/adult-verification/providers'", "app.post('/api/me/adult-session'");
for (const marker of [
  "app.post('/api/adult-verification/didit/start'",
  "app.post('/api/adult-verification/didit/webhook'",
  "ageVerificationReferenceHash('didit', providerSessionId)"
]) {
  if (!ageVerificationRoutes.includes(marker)) fail(`Certified age-verification flow is incomplete: ${marker}`);
}
for (const marker of ['verifyDiditWebhookSignature', 'refreshDiditAgeDecision', 'diditAgeEvidenceStatus']) {
  if (!server.includes(marker)) fail(`Certified age-verification helper is missing: ${marker}`);
}
for (const marker of ['CREATE TABLE IF NOT EXISTS age_verifications', 'provider_session_hash text NOT NULL']) {
  if (!bootSchemaHas(marker) || !startupSql.includes(marker)) {
    fail(`Age-verification schema is not mirrored in bootstrap SQL: ${marker}`);
  }
}

for (const marker of [
  'CREATE TABLE IF NOT EXISTS chasterstrike_share_codes',
  'CREATE TABLE IF NOT EXISTS chasterstrike_steam_connections',
  'CREATE TABLE IF NOT EXISTS chasterstrike_lock_profiles',
  'game_auth_code_cipher text NOT NULL',
  'share_code_cipher text NOT NULL'
]) {
  if (!bootSchemaHas(marker) || !startupSql.includes(marker)) {
    fail(`Chaster-Strike schema is not mirrored in bootstrap SQL: ${marker}`);
  }
}
if (!server.includes('scope: CHASTER_EFFECTIVE_SCOPE') || !server.includes("['openid', 'profile', 'offline_access', 'locks', 'keyholder', ...String(CHASTER_OAUTH_SCOPE || '')")) {
  fail('Chaster OAuth must request durable wearer and keyholder access used by Chaster-Strike');
}
if (!server.includes("offlineAccessEnabled: scopes.includes('offline_access')")
  || !server.includes("...(!chasterOauth.offlineAccessEnabled ? ['offline_access'] : [])")) {
  fail('Legacy Chaster grants without offline access must be marked for reauthorization');
}
const chasterOauthConfig = contentBlock(server, 'const DIRECT_OAUTH_PROVIDERS = {', '  reddit: {', 'Chaster direct OAuth config');
if (!chasterOauthConfig.includes("authParams: { prompt: 'consent' }")) {
  fail('Chaster offline access must obtain explicit OAuth consent');
}
const chasterLockNormalizer = sourceBlock('function chasterPermissionAllows', 'async function chasterApiJson');
for (const permission of ['lock.time.add', 'lock.time.remove', 'lock.freeze', 'lock.unfreeze']) {
  if (!chasterLockNormalizer.includes(permission)) {
    fail(`Chaster lock normalization is missing resolved permission: ${permission}`);
  }
}
if (/lock\.canRemoveTime = lock\.role/.test(server) || /lock\.canFreeze = lock\.role/.test(server)) {
  fail('Chaster action eligibility must not overwrite explicit permission grants with role assumptions');
}
const directOAuthBegin = sourceBlock('async function beginDirectOAuth', 'async function exchangeDirectOAuthCode');
if (!/config\.provider === 'chaster'/.test(directOAuthBegin)
    || !/if \(!linkAccountId\)/.test(directOAuthBegin)
    || !/chaster_link_requires_account/.test(directOAuthBegin)) {
  fail('Chaster OAuth must use the existing authenticated-account linking flow');
}
if (server.includes('/api/auth/chaster-strike-config') || index.includes('beginChasterStrikeAuth')) {
  fail('Chaster-Strike must reuse the full app login and connected-account helpers');
}
if (!index.includes("linkAuthProvider(\\'steam\\')")
    || !index.includes("linkAuthProvider(\\'chaster\\')")) {
  fail('Chaster-Strike identity actions must use the shared connected-account helper');
}
const shareCodeForm = sourceBlock('function receiveChasterStrikeForm', 'function isPrivateCs2Address');
if (!/shareCodeId/.test(shareCodeForm)) {
  fail('Chaster-Strike queued codes must be selectable by opaque row id');
}
const connectionNormalizer = sourceBlock('function normalizeChasterStrikeConnection', 'function normalizeChasterStrikeLockProfile');
for (const secretField of ['game_auth_code_cipher', 'current_share_code_cipher', 'current_share_code_hash']) {
  if (connectionNormalizer.includes(secretField)) {
    fail(`Chaster-Strike dashboard must not expose stored secret field: ${secretField}`);
  }
}

const publicAuthBlock = sourceBlock('function publicAuthConfigSnapshot()', 'const EXTERNAL_API_CONNECTION_CATALOG');
if (!/ADULT_AUTH_PROVIDER_NAMES/.test(publicAuthBlock) || !/delete snapshot\.providers/.test(publicAuthBlock)) {
  fail('Public auth configuration must remove adult-only providers');
}
const authConfigRoute = sourceBlock("app.get('/api/auth/config'", "app.get('/api/integrations/catalog'");
if (!/publicAuthConfigSnapshot\(\)/.test(authConfigRoute)) fail('Public auth endpoint must use the SFW provider snapshot');
for (const removedAiMarker of ['/api/ai-opinion', 'aiOpinionProviderLabel', 'What does AI think?', 'AI_OPINION_PROVIDER_CONFIG']) {
  if (server.includes(removedAiMarker) || index.includes(removedAiMarker)) fail(`Removed metered AI-opinion surface returned: ${removedAiMarker}`);
}
const accountRoute = sourceBlock("app.get('/api/me'", "app.post('/api/me/refresh-b1'");
if (!/requestHasAdultAccess/.test(accountRoute) || !/\.\.\.\(hasAdultAccess \?/.test(accountRoute)) {
  fail('Account payload must omit adult connection fields without verified access');
}

for (const marker of [
  'CREATE TABLE IF NOT EXISTS account_recovery_codes',
  'code_cipher text',
  'CREATE TABLE IF NOT EXISTS account_recovery_challenges',
  'idx_players_phone_verified_unique'
]) {
  if (!bootSchemaHas(marker) || !startupSql.includes(marker)) {
    fail(`Account recovery schema is not mirrored in bootstrap SQL: ${marker}`);
  }
}
for (const marker of [
  'totp_secret_cipher text',
  'CREATE TABLE IF NOT EXISTS auth_totp_setups',
  'CREATE TABLE IF NOT EXISTS auth_two_factor_challenges',
  'auth_two_factor_challenges_account_idx'
]) {
  if (!bootSchemaHas(marker) || !startupSql.includes(marker)) {
    fail(`Two-factor schema is not mirrored in bootstrap SQL: ${marker}`);
  }
}
const twoFactorLoginRoute = sourceBlock("app.post('/api/auth/2fa/verify'", "app.post('/api/auth/recovery/request'");
for (const marker of [
  'twoFactorChallengeHash(challenge)',
  'TWO_FACTOR_MAX_ATTEMPTS',
  'verifyTotpCode',
  'consumeRecoveryKeyForAccount',
  'totp_last_counter',
  'issueSessionToken'
]) {
  if (!twoFactorLoginRoute.includes(marker)) fail(`Two-factor login protection is missing: ${marker}`);
}
const twoFactorManagementRoutes = sourceBlock("app.get('/api/me/2fa'", "app.get('/api/me/recovery'");
for (const marker of [
  "app.post('/api/me/2fa/setup', requireUser",
  "app.post('/api/me/2fa/enable', requireUser",
  "app.delete('/api/me/2fa', requireUser",
  'QRCode.toDataURL',
  'encryptTotpSecret',
  'decryptTotpSecret'
]) {
  if (!twoFactorManagementRoutes.includes(marker)) fail(`Two-factor account management is missing: ${marker}`);
}
const recoveryRoutes = sourceBlock("app.post('/api/auth/recovery/request'", "app.post('/api/me/credentials'");
for (const marker of [
  "app.post('/api/auth/recovery/reset'",
  "app.get('/api/me/recovery-codes', requireUser",
  "app.post('/api/me/recovery-codes', requireUser",
  'crypto.timingSafeEqual',
  "DELETE FROM web_sessions WHERE steam_id = $1",
  'recoveryCodeHash(code)',
  'encryptRecoveryCode(code)'
]) {
  if (!recoveryRoutes.includes(marker)) fail(`Account recovery protection is missing: ${marker}`);
}
const sessionManagementRoutes = sourceBlock("app.get('/api/sessions'", 'function cleanPresenceText');
for (const marker of [
  "app.delete('/api/sessions/:sessionId', requireUser",
  'sessionManagementId(row.token)',
  'timingSafeTextEqual',
  'clearAuthSessionCookie(res)'
]) {
  if (!sessionManagementRoutes.includes(marker)) fail(`Per-session management is missing: ${marker}`);
}
if (!/parseInt\(WEB_SESSION_TTL_DAYS, 10\) \|\| 1/.test(server) || !startupSql.includes("INTERVAL '24 hours'")) {
  fail('Web session default expiry must remain 24 hours in runtime and bootstrap SQL');
}
const leaderboardRoute = sourceBlock("app.get('/api/public/leaderboard'", "app.get('/api/public/pachinko-leaderboard'");
if (!/\.\.\.\(includeAdultConnections \?/.test(leaderboardRoute)) {
  fail('SFW leaderboard payload must omit adult-only field names');
}
const b1CollectorRegistry = sourceBlock('const B1_COLLECTORS = Object.freeze([', 'const PROFILE_NAME_FONTS');
const webfishingManifest = sourceBlock("app.get('/api/integrations/webfishing/manifest'", "app.post('/api/integrations/webfishing/steam-auth'");
if (!webfishingManifest.includes('required_for_mutations: true') || !webfishingManifest.includes('authoritative_events: true')) {
  fail('Public WEBFISHING manifest must advertise authoritative sessions');
}
if (/\b(?:pool|client)\.query\s*\(|req\.(?:integration|steamId)|process\.env/.test(webfishingManifest)) {
  fail('Public WEBFISHING manifest must remain static and account-free');
}
const retiredWebfishingPurchase = sourceBlock("app.post('/api/integrations/webfishing/shop-purchase'", "app.post('/api/integrations/webfishing/revoke'");
if (!retiredWebfishingPurchase.includes('res.status(410)') || /\.query\s*\(|purchaseArcadeShopItem|grantInventoryItem/.test(retiredWebfishingPurchase)) {
  fail('Unsigned WEBFISHING purchases must stay retired without money or inventory effects');
}
const b1CollectorRoute = sourceBlock('function b1CollectorPublicRow(', "app.get('/api/public/pachinko-leaderboard'");
const expectedB1CollectorIds = [
  '76561198021273387', '76561198044842871', '76561198256998558', '76561198150184195',
  '76561198059320503', '76561198028938353', '76561198053376127', '76561198181686915',
  '76561199041513241'
];
for (const steamId of expectedB1CollectorIds) {
  if (!b1CollectorRegistry.includes(`steamId: '${steamId}'`)) fail(`B1 collector registry omitted SteamID64 ${steamId}`);
}
if (/steamcommunity\.com\/id\//i.test(b1CollectorRegistry)) fail('B1 collector registry must not use mutable Steam vanity URLs as identity keys');
for (const marker of [
  'const B1_COLLECTOR_STEAM_IDS = Object.freeze(',
  'p.steam_id <> ALL($4::text[])',
  'p.steam_id <> ALL($3::text[])',
  'collector_identity.provider_user_id = p.steam_id'
]) {
  if (!server.includes(marker)) fail(`Unclaimed B1 collectors are not excluded from the normal public leaderboard: ${marker}`);
}
for (const marker of [
  "app.get('/api/public/b1-collectors'",
  'unnest($1::text[]) WITH ORDINALITY',
  "ai.provider = 'steam'",
  'ai.provider_user_id = collector_ids.steam_inventory_id',
  'steamcommunity.com/profiles/${steamId}',
  'const claimed = Boolean(row.account_id)',
  'account_id: claimed ? row.account_id : null',
  'await loadB1CollectorsPublicPayload(b1LeaderboardPageOptions(req.query))',
  'await loadB1IndexedOwnerRows()',
  'COALESCE(p.hide_from_leaderboard, false) = false',
  'B1_COLLECTORS.map('
]) {
  if (!b1CollectorRoute.includes(marker)) fail(`B1 collector claim/cache contract is missing: ${marker}`);
}
if (/INSERT\s+INTO\s+players/i.test(b1CollectorRoute)) fail('B1 collector route must not create provisional public player accounts');
for (const marker of [
  'id="b1CollectorsPanel"',
  'function requestedB1CollectorRoute()',
  "searchParams.has('b1')",
  'function openB1CollectorsLeaderboard(options = {})',
  '/api/public/b1-collectors',
  '/api/public/b1-collectors/refresh',
  'class="leaderboard-player-avatar"'
]) {
  if (!index.includes(marker)) fail(`Hidden B1 leaderboard UI is missing: ${marker}`);
}
for (const removedCopy of ['Inventory synced', 'Checking inventory...', 'Awaiting inventory']) {
  if (index.includes(removedCopy)) fail(`B1 leaderboard still renders removed sync copy: ${removedCopy}`);
}
if (!server.includes("const B1_CLASSID_FALLBACK = '2077366083'")) fail('The canonical :B1: Steam class ID is not configured');
if (server.includes('refreshStaleLeaderboardB1Batch(')) fail('B1 inventories must not be rescanned by a background timer');
if (!b1CollectorRoute.includes("app.post('/api/public/b1-collectors/refresh'")) fail('The bounded B1 collector refresh endpoint is missing');
if (/href=["'][^"']*\?b1(?:[=&"'])/i.test(index) || /data-(?:tab|route)=["']b1["']/i.test(index)) {
  fail('The direct-link-only B1 collector leaderboard became visible in normal navigation');
}

const publicWebfishingRoute = sourceBlock("app.get('/api/integrations/webfishing/public-balance/:steamId'", "app.post('/api/integrations/webfishing/presence'");
for (const forbidden of ['SAVEPOINT', 'ensureWebfishingProfile(', 'ensureWebfishingDefaultItems(']) {
  if (publicWebfishingRoute.includes(forbidden)) fail(`Public WEBFISHING balance route must remain read-only (found ${forbidden})`);
}
if (!/webfishingProfilePayload/.test(publicWebfishingRoute) || !/catch \(payloadErr\)/.test(publicWebfishingRoute)) {
  fail('Public WEBFISHING balance must retain its balance-only fallback');
}

for (const marker of [
  'sar_level integer NOT NULL DEFAULT 0',
  'sar_level_synced_at timestamptz',
  'sar_level_sync_status text',
  'sar_level_source text'
]) {
  if (!bootSchemaHas(marker) || !startupSql.includes(marker)) {
    fail(`Super Animal Royale cache schema is not mirrored in bootstrap SQL: ${marker}`);
  }
}

for (const marker of [
  'CREATE TABLE IF NOT EXISTS arcade_typing_results',
  'challenge_id uuid NOT NULL UNIQUE',
  'idx_arcade_typing_ranked_wpm'
]) {
  if (!bootSchemaHas(marker) || !startupSql.includes(marker)) {
    fail(`Typing arcade schema is not mirrored in bootstrap SQL: ${marker}`);
  }
}
const typingChallengeBlock = sourceBlock('function typingChallengeSignature', 'function calculateTypingResult');
for (const marker of ['createHmac', 'timingSafeEqual', 'parsed.steamId !== String(steamId)', 'TYPING_CHALLENGE_TTL_MS']) {
  if (!typingChallengeBlock.includes(marker)) fail(`Typing challenges are missing signed-token protection: ${marker}`);
}
const typingRoutesBlock = sourceBlock("app.post('/api/game/typing/start'", "app.post('/api/game/pool-result'");
for (const marker of [
  "app.get('/api/game/typing/stats', requireUser",
  "app.post('/api/game/typing/submit', requireUser",
  'SELECT balance FROM players WHERE steam_id = $1 FOR UPDATE',
  "'typing_reward'",
  'coinGainBonusFields(b1Bonus)'
]) {
  if (!typingRoutesBlock.includes(marker)) fail(`Typing arcade route contract is missing: ${marker}`);
}
for (const marker of [
  'id="typingPanel"',
  'id="typingCountdown"',
  'id="typingFocusToggle"',
  'id="typingSeedReplay"',
  'id="typingSeedSave"',
  'id="typingQuoteReplay"',
  'data-typing-preset',
  'function startTypingRun',
  'function handleTypingInput',
  'function collectTypingSeed',
  'function typingRaceState',
  'function drawTypingPaceChart',
  'function renderTypingHistory'
]) {
  if (!index.includes(marker)) fail(`Typing arcade browser feature is missing: ${marker}`);
}
for (const marker of ['function normalizeTypingSeed', 'function typingSeedIndex', 'excludeQuoteId', "id: 'omerta-030'", 'createTypingContent']) {
  if (!server.includes(marker)) fail(`Typing content identity or seed replay is missing: ${marker}`);
}
for (const marker of ['Manual Correction', 'Error Block', 'typingLastQuoteId', 'TYPING_SEEDS_KEY']) {
  if (!index.includes(marker)) fail(`Typing correction mode or replay UI is missing: ${marker}`);
}
const arcadeTabsBlock = contentBlock(index, '<div class="mini-tabs"', '<div id="typingPanel"', 'arcade tab order');
const arcadeTabOrder = ['poolPanel', 'typingPanel', 'pachinkoPanel'].map(panelId => arcadeTabsBlock.indexOf(`data-mini-tab="${panelId}"`));
if (arcadeTabOrder.some(indexValue => indexValue < 0) || !(arcadeTabOrder[0] < arcadeTabOrder[1] && arcadeTabOrder[1] < arcadeTabOrder[2])) {
  fail('Arcade tabs must begin Pool, Typing, Pachinko');
}
for (const marker of [
  'class="crash-layout"',
  'id="crashCashoutMarkers"',
  'id="crashBets"',
  'function getCrashDisplayMultiplier',
  'function renderCrashBets',
  'function getCrashVisualLoadout',
  'drawCrashTrail(currentMultiplier, visualLoadout.trailName)',
  "crashState?.phase === 'running' ? 320 : 650"
]) {
  if (!index.includes(marker)) fail(`Crash arcade polish is missing: ${marker}`);
}
for (const marker of [
  '#gamesView .game-panel.active',
  'grid-auto-rows: max-content',
  '#roulettePanel > .roulette-table',
  'width: min(100%, 660px)',
  '.roulette-wager-panel',
  '#poolPanel .pool-controls',
  'height: 32px'
]) {
  if (!index.includes(marker)) fail(`Shared arcade viewport sizing is missing: ${marker}`);
}
const statusBarOffset = index.indexOf('<div class="status-bar">');
if (statusBarOffset < 0 || !openDivClassesAt(index, statusBarOffset).includes('directory-widget')) {
  fail('The bottom status bar must remain attached inside the directory widget');
}
for (const marker of [
  "app.post('/api/game/typing/races/quickplay', requireUser",
  "app.post('/api/game/typing/races/:code/join', requireUser",
  "app.post('/api/game/typing/races/:code/start', requireUser",
  "app.post('/api/game/typing/races/:code/progress', requireUser",
  'ul.ball_item_id, ul.ball_instance_id, ul.trail_item_id',
  'TYPING_RACE_MAX_PLAYERS',
  'TYPING_RACE_BOT_FIELD_SIZE',
  'function fillTypingRaceBots',
  'function updateTypingRaceBots',
  'function typingEarningsBase',
  'function typingBoostedReward',
  'placementReward'
]) {
  if (!server.includes(marker)) fail(`Typing multiplayer race contract is missing: ${marker}`);
}
if (server.includes("At least two racers are required") || !server.includes("participants.length >= 1")) {
  fail('Private typing lobbies must be startable by the host at any field size');
}
for (const marker of [
  'id="typingQuickplay"',
  'id="typingCreateLobby"',
  'id="typingJoinLobby"',
  'id="typingLobbyBots"',
  'id="typingEarningsBreakdown"',
  'function renderTypingRaceSession',
  "classList.toggle('has-race-lobby', Boolean(race))",
  'function syncTypingRaceProgress',
  'applyTypingRunnerLoadout()',
  "character === ' ' ? '<wbr>'"
]) {
  if (!index.includes(marker)) fail(`Typing multiplayer browser feature is missing: ${marker}`);
}
const typingSettingsMarkup = contentBlock(index, 'id="typingSettingsMenu"', '<div class="typing-lobby-panel"', 'typing settings menu');
for (const marker of ['class="typing-toolbar"', 'id="typingContentTools"', 'id="typingHistory"', 'class="typing-match-controls"', 'id="typingQuickplay"']) {
  if (!typingSettingsMarkup.includes(marker)) fail(`Typing secondary controls must remain in the settings menu: ${marker}`);
}
for (const marker of ['id="typingSettingsToggle"', 'function setTypingSettingsOpen', 'setTypingSettingsOpen(false)']) {
  if (!index.includes(marker)) fail(`Typing settings drawer behavior is missing: ${marker}`);
}
const rouletteTableMarkup = contentBlock(index, '<div class="roulette-table">', '<div class="pool-status" id="rouletteStatus">', 'Roulette felt controls');
for (const marker of ['class="roulette-wager-panel"', 'id="rouletteBetSlider"', 'id="rouletteBetAmount"']) {
  if (!rouletteTableMarkup.includes(marker)) fail(`Roulette wager control must remain inside the felt: ${marker}`);
}
const typingResultRenderer = contentBlock(index, 'function renderTypingResult', 'function renderTypingHistory', 'typing result renderer');
const arcadeControlsSetup = contentBlock(index, 'function setupArcadeControls', 'function queryRoutePath', 'arcade control setup');
for (const marker of ['merged.earnings', "getElementById('typingEarningsBreakdown')", 'typing-earnings-row']) {
  if (!typingResultRenderer.includes(marker)) fail(`Typing earnings renderer is missing: ${marker}`);
}
if (arcadeControlsSetup.includes('merged.earnings')) {
  fail('Typing result data must not execute while arcade controls are being registered');
}
for (const marker of [
  'grid-template-columns: repeat(auto-fit, minmax(155px, 1fr))',
  '#typingPanel.has-race-lobby .typing-prompt',
  '#typingPanel.has-race-lobby :is(.typing-external-stats, .typing-history)',
  '#typingPanel .typing-shell > .typing-input',
  '#typingPanel.showing-result',
  "classList.add('showing-result')"
]) {
  if (!index.includes(marker)) fail(`Typing multiplayer layout guard is missing: ${marker}`);
}
if (!/overflow-x:\s*hidden;[\s\S]{0,120}overflow-y:\s*auto;[\s\S]{0,120}overflow-wrap:\s*anywhere/.test(index)) {
  fail('Typing prompt must wrap inside the play area without a horizontal scrollbar');
}
const publicProfileRoute = sourceBlock("app.get('/api/public/profile/:steamId'", "app.get('/api/public/weekly-leaderboard'");
for (const marker of [
  "optionalRows('typing stats'",
  'typing_best_wpm',
  'typing_average_accuracy',
  'typing_lifetime_reward',
  'typing_last_run_at'
]) {
  if (!publicProfileRoute.includes(marker)) fail(`Typing profile synchronization is missing: ${marker}`);
}
const profileStatsBlock = contentBlock(index, 'function publicProfileStatsGrid', 'function publicInventoryGrid', 'public profile stats');
for (const marker of ['profile-bonus-summary', 'Coin earnings bonus', 'profile-bonus-breakdown', 'profile-typing-summary', 'typing_last_run_at', 'Ranked / Total', 'Last Input']) {
  if (!profileStatsBlock.includes(marker)) fail(`Profile bonus or typing summary is missing: ${marker}`);
}
const typingCalculatorSource = sourceBlock('function calculateTypingResult', 'function isNightShopItem');
try {
  const calculateTypingResult = new Function(
    'TYPING_MAX_RANKED_WPM',
    `${typingCalculatorSource}; return calculateTypingResult;`
  )(240);
  const now = Date.now();
  const target = Array.from({ length: 50 }, () => 'clean').join(' ');
  const verified = calculateTypingResult(
    { text: target, mode: 'time', length: 60, issuedAt: now - 61000 },
    { typedText: target, durationMs: 60000, errors: 0, keyCount: target.length, consistency: 92 },
    now
  );
  if (!verified.completed || !verified.ranked || verified.accuracy !== 100 || verified.wpm < 50) {
    fail('Typing result calculator did not rank a valid accurate run');
  }
  let rejectedDrift = false;
  try {
    calculateTypingResult(
      { text: target, mode: 'time', length: 15, issuedAt: now - 30000 },
      { typedText: target, durationMs: 10000, errors: 0, keyCount: target.length, consistency: 90 },
      now
    );
  } catch (err) {
    rejectedDrift = /timer/i.test(err.message);
  }
  if (!rejectedDrift) fail('Typing result calculator accepted a materially shortened client timer');
} catch (err) {
  fail(`Typing result calculator could not be exercised: ${err.message}`);
}

if (server.includes("require('./support/sar-level')")) {
  fail('Super Animal Royale parsing must remain consolidated in server.js');
}
const sarParserBlock = sourceBlock('function sarLevelFromStatsPayload', 'function sarLevelMultiplier');
for (const marker of ['AccountLevelNew', 'AccountLevel', 'Number.isFinite(numericLevel)', 'Math.floor(numericLevel) + 1']) {
  if (!sarParserBlock.includes(marker)) fail(`SAR level parsing is missing: ${marker}`);
}
const sarMultiplierBlock = sourceBlock('function sarLevelMultiplier', 'function applyB1BonusAmount');
for (const marker of ['Math.floor(Number(level)', 'return 1 + safeLevel * safeRate']) {
  if (!sarMultiplierBlock.includes(marker)) fail(`SAR level multiplier is missing: ${marker}`);
}
for (const marker of ['safeMaximum', 'SAR_LEVEL_BONUS_MAX_VALUE']) {
  if (server.includes(marker)) fail(`SAR level multiplier must remain uncapped: ${marker}`);
}
const sarAccountRoute = sourceBlock("app.get('/api/me'", "app.post('/api/me/refresh-b1'");
for (const marker of [
  'await refreshSarLevel(steamId, steamLinkedId)',
  'sarLevel: sar.level',
  'sarLevelLastSynced: sar.syncedAt'
]) {
  if (!sarAccountRoute.includes(marker)) fail(`Account response must use the current SAR level: ${marker}`);
}
for (const marker of [
  '/player/${encodeURIComponent(steamInventoryId)}/stats',
  'const multiplier = (b1Multiplier + sarMultiplier - 1) * boosterMultiplier',
  "app.post('/api/me/refresh-sar'",
  'sarLevelIconHtml(sarLevel)'
]) {
  if (!server.includes(marker) && !index.includes(marker)) fail(`SAR integration is missing: ${marker}`);
}
for (const marker of ['profile-overview-grid', 'SAR level ${Number(profilePlayer.sar_level) || 0}']) {
  if (!index.includes(marker)) fail(`SAR profile summary is missing: ${marker}`);
}

for (const marker of [
  'function ensureWagerAllowed',
  'Number(rawNewBalance.toFixed(3))',
  'itemRewards: []',
  'feedEntry.itemRewards.unshift'
]) {
  if (!server.includes(marker)) fail(`Signed Pachinko settlement or debt lock is missing: ${marker}`);
}
for (const marker of ['id="arcadeDebtNotice"', 'function allowArcadeWager', 'pachinko-feed-pickup', 'getPachinkoBalance() + scoreDelta']) {
  if (!index.includes(marker)) fail(`Pachinko feed or browser debt lock is missing: ${marker}`);
}
const serverPachinkoPins = sourceBlock('function makePachinkoPins', 'const pachinkoPins');
const browserPachinkoPins = contentBlock(index, 'function initPachinko()', 'function setupPachinkoSocialControls', 'browser Pachinko pins');
if (!serverPachinkoPins.includes('const count = 1 + row') || !browserPachinkoPins.includes('const count = 1 + row')) {
  fail('Pachinko must use nine bottom divider pegs for its ten payout slots');
}
if (!server.includes('const PACHINKO_PIN_SPACING = (PACHINKO_WIDTH - PACHINKO_SLOT_LEFT - PACHINKO_SLOT_RIGHT) / PACHINKO_SLOT_COUNT;')
    || !index.includes('const PACHINKO_PIN_SPACING = (PACHINKO_LOGICAL_WIDTH - PACHINKO_SLOT_LEFT - PACHINKO_SLOT_RIGHT) / PACHINKO_SLOT_COUNT;')) {
  fail('Pachinko pin spacing must derive from the shared payout-slot width');
}
const serverPachinkoSlots = sourceBlock('function pachinkoSlotMetrics', 'function pachinkoSnapshot');
const browserPachinkoSlots = contentBlock(index, 'function pachinkoSlotMetrics', 'function preparePachinkoCanvas', 'browser Pachinko slot metrics');
if (serverPachinkoSlots.includes('board.offset') || browserPachinkoSlots.includes('board.offset')) {
  fail('Pachinko payout slots must not drift away from their divider pegs');
}
const serverPachinkoReroll = sourceBlock('function rerollPachinkoServerBall', 'async function settlePachinkoAwards');
for (const marker of ['ball.rerollCount', ':reroll:', 'board.reverseSlots.has(slot)', 'board.id', 'ball.lastRerollAt']) {
  if (!serverPachinkoReroll.includes(marker)) fail(`Repeatable server Pachinko rerolls are missing: ${marker}`);
}
if (serverPachinkoReroll.includes('!ball.reversed')) fail('Server Pachinko rerolls are still limited to one hit');
const browserPachinkoSync = contentBlock(index, 'function syncPachinkoBoardSnapshot', 'function hashPachinkoSeed', 'browser Pachinko board synchronization');
for (const marker of ['pachinkoServerClockOffsetMs', 'pachinkoSyncedBoard', 'currentPachinkoBoardState', 'receivedAt']) {
  if (!browserPachinkoSync.includes(marker)) fail(`Browser Pachinko board synchronization is missing: ${marker}`);
}
const browserPachinkoUpdate = contentBlock(index, 'function updatePachinko()', 'function runPachinko()', 'browser Pachinko reroll loop');
if (!browserPachinkoUpdate.includes('ball.rerollCount') || browserPachinkoUpdate.includes('!ball.reversed')) {
  fail('Browser Pachinko rerolls must remain repeatable');
}
for (const marker of ['#pachinkoPanel.active', 'grid-template-rows: minmax(0, 1fr) auto;', 'grid-auto-rows: max-content;', 'overflow-y: auto;']) {
  if (!index.includes(marker)) fail(`Fixed Pachinko feed viewport is missing: ${marker}`);
}

const artGalleryMarkup = contentBlock(index, 'class="art-gallery-shell"', 'id="gallery-modal"', 'art gallery directory');
for (const marker of ['class="art-gallery-main"', 'id="artwork-count"', 'id="artist-count"']) {
  if (!artGalleryMarkup.includes(marker)) fail(`Art gallery directory shell is missing: ${marker}`);
}
const artGalleryRenderer = contentBlock(index, 'function renderCommissionsList()', 'function ensureArtHoverPreview()', 'art gallery card renderer');
for (const marker of ["document.createElement('button')", "media.className = 'art-card-media'", "image.className = 'art-card-image'", "loading = index < 8 ? 'eager' : 'lazy'"]) {
  if (!artGalleryRenderer.includes(marker)) fail(`Art gallery image-card renderer is missing: ${marker}`);
}
for (const marker of [
  "commissionItem.addEventListener('pointerenter'",
  'function ensureArtHoverPreview()',
  'function positionArtHoverPreview(',
  '<dialog id="gallery-modal"',
  'galleryModal.showModal()',
  'if (galleryModal.open) galleryModal.close()',
  "widget?.classList.add('art-viewer-open')",
  'window.closeArtGalleryViewer',
  'z-index: 21000',
  '#gallery-modal::backdrop',
  'function populateGalleryFilterOptions()',
  'grid-auto-rows: 136px;',
  'Select artwork to open'
]) {
  if (!index.includes(marker)) fail(`Art gallery usability regression guard is missing: ${marker}`);
}
for (const removedMarker of ['function preloadImageForPreview', '.image-preview-item', 'widget.appendChild(galleryModal)']) {
  if (index.includes(removedMarker)) fail(`Obsolete art gallery preview code returned: ${removedMarker}`);
}

const navigationDirectory = contentBlock(index, 'id="integrationsDirectory"', 'data-legal-panel="mobs2r"', 'About integrations directory');
for (const marker of [
  'https://illicit.page/',
  'https://crab.quest/',
  'https://resupply.locker/',
  'https://vandambash.com/',
  'https://vandamebash.com/'
]) {
  if (!navigationDirectory.includes(marker)) fail(`Compact navigation directory is missing: ${marker}`);
}
if (index.includes('#integrationsDirectory .section:first-child .section-item:not(:first-child)')) {
  fail('Navigation directory links must not be collapsed to a single row');
}
if (index.includes('#integrationsDirectory .section:not(:first-child)')) {
  fail('Navigation directory groups must not be hidden');
}
for (const marker of [
  'https://treason.eu/',
  'https://guns.lol/',
  'https://www.google.com/s2/favicons?domain_url=https%3A%2F%2Fsnksrv.com&sz=64',
  '#integrationsDirectory .section > div:last-child',
  '#integrationsDirectory #expandedDependencyList',
  'repeat(auto-fit, minmax(250px, 1fr))',
  '#integrationsDirectory .section:not(:last-child) > div:last-child',
  'function navigationVanityLabel(value)',
  'organizeNavigationDependencies(container)',
  'NAVIGATION_AUTH_HOSTS',
  'NAVIGATION_EXTERNAL_HOSTS',
  'function refreshNavigationStatuses()',
  'loadNavigationIntegrationStatus',
  '<span class="item-status disabled">Disabled</span>'
]) {
  if (!index.includes(marker)) fail(`Full compact navigation directory is missing: ${marker}`);
}
for (const obsoleteNavigationGroup of ['NAVIGATION_DEPENDENCY_GROUPS', 'navigation-dependency-group', 'navigation-dependency-title', 'navigation-dependency-grid']) {
  if (index.includes(obsoleteNavigationGroup)) fail(`Services & Integrations must remain one flat section: ${obsoleteNavigationGroup}`);
}
const staticNavigationPills = [...navigationDirectory.matchAll(/class="item-status(?: [^"]*)?">([^<]+)<\/span>/g)]
  .map(match => match[1].trim());
const unexpectedNavigationPills = staticNavigationPills.filter(label => !['Active', 'Disabled', 'Former'].includes(label));
if (unexpectedNavigationPills.length) {
  fail(`Navigation status pills must only use Active, Disabled, or Former: ${[...new Set(unexpectedNavigationPills)].join(', ')}`);
}
if (index.includes('</div><span class="item-status">${escapeHtml(dependency.status)}</span></div>')) {
  fail('Navigation dependency categories must not render inside status pills');
}

const responsiveShell = contentBlock(index, '/* Responsive application shell.', '/* Every destination is icon-only;', 'responsive application shell');
for (const marker of ['width: 100%;', 'max-width: none;', 'height: 100%;', 'max-height: none !important;']) {
  if (!responsiveShell.includes(marker)) fail(`Responsive application shell is missing: ${marker}`);
}
for (const obsoleteLimit of ['width: min(900px, 100%);', 'width: min(900px, calc(100vw - 20px))']) {
  if (index.includes(obsoleteLimit)) fail(`Obsolete fixed shell limit returned: ${obsoleteLimit}`);
}
for (const marker of ['--embed-shell-pad:', 'max(var(--embed-shell-pad), env(safe-area-inset-left))']) {
  if (!index.includes(marker)) fail(`Embedded shell breathing room is missing: ${marker}`);
}

for (const marker of [
  'ROULETTE_LOGICAL_WIDTH',
  'ROULETTE_LOGICAL_HEIGHT',
  'function prepareRouletteCanvas(canvas)',
  'window.devicePixelRatio',
  'ctx.setTransform(metrics.scaleX, 0, 0, metrics.scaleY, 0, 0)'
]) {
  if (!index.includes(marker)) fail(`High-density Roulette canvas support is missing: ${marker}`);
}

const typingLoadoutBlock = contentBlock(index, 'function applyTypingRunnerLoadout()', 'function renderTypingRaceSession(', 'typing cosmetic loadout');
for (const marker of [
  "shell.style.removeProperty('background')",
  'prompt.style.background = typingFeltBackground(getEquippedFeltId())'
]) {
  if (!typingLoadoutBlock.includes(marker)) fail(`Typing felt containment is missing: ${marker}`);
}
if (typingLoadoutBlock.includes('shell.style.background = typingFeltBackground')) {
  fail('Typing felt must remain inside the typing prompt instead of covering the Arcade shell');
}

const gameDatabaseBlock = contentBlock(index, 'const gameDB = {', 'const gameLibraryIds = [', 'game database');
for (const marker of ["super_animal_royale: {", "steamId: '843380'", "profileBonus: 'sar'"]) {
  if (!gameDatabaseBlock.includes(marker)) fail(`Super Animal Royale game entry is missing: ${marker}`);
}
const gameLibraryBlock = contentBlock(index, 'const gameLibraryIds = [', 'const csgoOnlyServers = []', 'game library');
for (const marker of ["'super_animal_royale'", "'minecraft'", "'gta_iii'", "'gta_vice_city'", "'gta_san_andreas'", "'wardogs'", "'osu'", "'eve_online'", 'aria-label="Open ${escapeHtml(game.name)}"', 'library-card-copy']) {
  if (!gameLibraryBlock.includes(marker)) fail(`Game library artwork tile is missing: ${marker}`);
}
if (!gameLibraryBlock.includes('librarySearch')) fail('Game library search is missing');

const salvageQuoteRoute = sourceBlock("app.post('/api/inventory/salvage/quote'", "app.post('/api/inventory/salvage/commit'");
const salvageCommitRoute = sourceBlock("app.post('/api/inventory/salvage/commit'", "app.post('/api/inventory/workshop/craft'");
const salvageRowsHelper = sourceBlock('async function inventorySalvageRows', "app.get('/api/inventory/overview'");
if (!/signInventoryQuote/.test(salvageQuoteRoute) || !/expiresAt/.test(salvageQuoteRoute)) {
  fail('Inventory salvage must issue a short-lived signed quote');
}
for (const marker of ['readInventoryQuote', "confirmation || '').trim().toUpperCase()", 'Items changed after the quote']) {
  if (!salvageCommitRoute.includes(marker)) fail(`Inventory salvage commit is missing safety control: ${marker}`);
}
if (!/FOR UPDATE/.test(salvageRowsHelper) || !/lock: true/.test(salvageCommitRoute)) {
  fail('Inventory salvage commit must lock the quoted item rows before revalidation');
}
const workshopRoute = sourceBlock("app.post('/api/inventory/workshop/craft'", "app.get('/api/inventory'");
if (/Math\.random/.test(workshopRoute)) fail('Workshop crafting must be deterministic');
for (const marker of ['inventory_materials', 'inventory_workshop_progress', 'pg_try_advisory_xact_lock']) {
  if (!workshopRoute.includes(marker)) fail(`Workshop crafting is missing transactional control: ${marker}`);
}
for (const marker of ['favorite boolean', 'protected boolean', 'mastery_xp bigint', 'provenance jsonb', 'CREATE TABLE IF NOT EXISTS inventory_materials', 'CREATE TABLE IF NOT EXISTS inventory_discoveries', 'CREATE TABLE IF NOT EXISTS inventory_events']) {
  if (!bootSchemaHas(marker) || !startupSql.includes(marker)) {
    fail(`Inventory schema is not mirrored in bootstrap SQL: ${marker}`);
  }
}
for (const [marker, name] of [
  ['$4::numeric >= 1', 'inventory grant float reuse'],
  ['ui.mastery_xp + $3::bigint', 'inventory mastery reuse'],
  ["ui.item_quality = 'haunted_standard' THEN $3::numeric / 2", 'inventory wear reuse']
]) {
  if (!server.includes(marker)) fail(`Server query lost its explicit PostgreSQL cast: ${name}`);
}
for (const name of ['inventory grant floats', 'inventory mastery gain', 'inventory wear gain', 'clicker earnings credit']) {
  if (!postgresParameterCheck.includes(`'${name}'`)) fail(`Live PostgreSQL checker is missing: ${name}`);
}
const inventoryMovementBlock = sourceBlock('async function moveInventoryItem', 'function getReginaParts');
if ((inventoryMovementBlock.match(/AND protected = false/g) || []).length < 2) {
  fail('Protected inventory must be blocked by both movement and consumption helpers');
}
if ((server.match(/favorite: false, protected: false/g) || []).length < 4) {
  fail('Owner-local inventory preferences must reset across auction and direct-trade ownership transfers');
}
for (const marker of ['id="inventorySearch"', 'id="inventoryMaterials"', 'id="inventoryCollections"', 'id="reviewSalvageBtn"']) {
  if (!index.includes(marker)) fail(`Inventory UI is missing progressive-disclosure surface: ${marker}`);
}
for (const marker of [
  'id="accountLoginUsername"',
  'id="accountRecoveryEmail"',
  'id="accountNewPassword"',
  'id="saveAccountCredentialsBtn"',
  'id="profileShowcaseInput"',
  'id="adultConnectionsSection"',
  'id="statusBalance"',
  'id="lockedLaunchShareCode"'
]) {
  if (!index.includes(marker)) fail(`Account or integration control is not rendered: ${marker}`);
}

const serverCatalog = parseCatalog(contentBlock(
  server,
  'const ARCADE_CATALOG = [',
  'const ARCADE_CATALOG_BY_ID',
  'server arcade catalog'
));
const browserCatalog = parseCatalog([
  contentBlock(index, 'const BALL_CATALOG = [', 'const SPINNER_RARES = [', 'browser ball catalog'),
  contentBlock(index, 'const SPINNER_RARES = [', 'const STACKABLE_UTILITY_ITEMS = [', 'browser spinner catalog'),
  contentBlock(index, 'const STACKABLE_UTILITY_ITEMS = [', 'const CRYPTO_DONATION_ITEM_IDS', 'browser utility catalog')
].join('\n'));
for (const id of serverCatalog.keys()) {
  if (!browserCatalog.has(id)) fail(`Server-only catalog item: ${id}`);
}
for (const id of browserCatalog.keys()) {
  if (!serverCatalog.has(id)) fail(`Browser-only catalog item: ${id}`);
}
const comparedCatalogFields = [
  'type', 'price', 'rarity', 'marketable', 'tradable', 'repairable', 'storeHidden',
  'spinnerOnly', 'retired', 'nightOnly', 'nightShopOnly', 'alwaysShop',
  'dailyShopOnly', 'eventShopOnly', 'profileUtility', 'cryptoDonationOnly'
];
for (const [id, serverItem] of serverCatalog) {
  const browserItem = browserCatalog.get(id);
  if (!browserItem) continue;
  for (const field of comparedCatalogFields) {
    if (serverItem[field] !== browserItem[field]) {
      fail(`${id}.${field} differs: server=${String(serverItem[field])}, browser=${String(browserItem[field])}`);
    }
  }
}

for (const [id, item] of serverCatalog) {
  if (item.type === 'idler_utility') fail(`Withdrawn Idler catalog item remains: ${id}`);
}
for (const [id, item] of browserCatalog) {
  if (item.type === 'idler_utility') fail(`Withdrawn Idler browser item remains: ${id}`);
}
for (const marker of [
  'const WEBFISHING_ITEMS_ENABLED = true',
  "require('./support/integrations/webfishing_lure/catalog.json')",
  'CREATE TABLE IF NOT EXISTS webfishing_game_sessions',
  'CREATE TABLE IF NOT EXISTS webfishing_economy_events',
  "app.post('/api/integrations/webfishing/session/start'",
  "app.post('/api/integrations/webfishing/events/commit'",
  "app.get('/api/integrations/webfishing/join/:sessionId'",
  'same_instance_lobbies_only: true',
  "profile_mode: 'cloud'",
  'native_save_slots_preserved: 4'
]) {
  const present = marker.startsWith('CREATE TABLE') ? bootSchemaHas(marker) : server.includes(marker);
  if (!present) fail(`WEBFISHING authoritative release runtime is missing: ${marker}`);
}
for (const marker of [
  'CREATE TABLE IF NOT EXISTS webfishing_game_sessions',
  'CREATE TABLE IF NOT EXISTS webfishing_economy_events',
  "profile_slot text NOT NULL DEFAULT 'cloud'",
  "UPDATE webfishing_profiles SET profile_slot = 'cloud' WHERE profile_slot IN ('slot_0', 'slot_4')"
]) {
  if (!startupSql.includes(marker)) fail(`WEBFISHING release bootstrap is missing: ${marker}`);
}
for (const marker of [
  'func _illicit_install_cloud_button()',
  'func _illicit_connect_cloud(dialog, host, import_box)',
  'func _illicit_export_progress()',
  '"/api/integrations/webfishing/cloud-save"',
  'UserSave.current_loaded_slot = -1',
  'WriteText(GetProfileCachePath(), response.Body)',
  'yield return Path.Combine(GetUserDataPath(), "illicit_webfishing_config.json")'
]) {
  if (!webfishingBridge.includes(marker)) fail(`WEBFISHING cloud bridge is missing: ${marker}`);
}
for (const forbidden of ['UserSave.current_loaded_slot == 4', 'slot == 4', 'profile_slot = 4', 'save slot 5']) {
  if (webfishingBridge.includes(forbidden) || webfishingBepInExBridge.includes(forbidden) || webfishingReadme.toLowerCase().includes(forbidden)) {
    fail(`WEBFISHING still treats cloud mode as a fifth local save: ${forbidden}`);
  }
}
for (const forbidden of ['profileSlot = "slot_0"', 'override_native_save = true']) {
  if (webfishingBepInExBridge.includes(forbidden)) fail(`BepInEx WEBFISHING bridge still overrides native saves: ${forbidden}`);
}
for (const marker of ['<option value="WEBFISHING">WEBFISHING</option>', '☁ Cloud Profile', 'Locked In-Game']) {
  if (!index.includes(marker)) fail(`WEBFISHING front-end cloud presentation is missing: ${marker}`);
}
const withdrawnInventoryBlock = contentBlock(index, 'function isWithdrawnInventoryItem', 'function webfishingCatalogFallback', 'withdrawn inventory filter');
if (withdrawnInventoryBlock.includes("startsWith('webfishing:')")) {
  fail('WEBFISHING items are still filtered out of the browser inventory and trade UI');
}
if (continuedDevSql) {
  for (const marker of [
    "profile_slot text NOT NULL DEFAULT 'cloud'",
    'CREATE TABLE IF NOT EXISTS webfishing_game_sessions',
    'CREATE TABLE IF NOT EXISTS webfishing_economy_events',
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_user_inventory_stack'
  ]) {
    if (!continuedDevSql.includes(marker)) fail(`Continued-development SQL is missing WEBFISHING/stack migration: ${marker}`);
  }
  for (const forbidden of ['webfishing_catalog_withdrawal_refund', "DELETE FROM user_inventory WHERE item_id::text LIKE 'webfishing:%'"]) {
    if (continuedDevSql.includes(forbidden)) fail(`Continued-development SQL still withdraws WEBFISHING data: ${forbidden}`);
  }
}
for (const [label, sqlSource] of [['startup SQL', startupSql], ['continued-development SQL', continuedDevSql]]) {
  if (/\bmin\s*\(\s*id\s*\)/i.test(sqlSource)) fail(`${label} uses min(id), which fails when inventory ids are UUIDs`);
}
if (/\bMIN\s*\(\s*id\s*\)/.test(server)) fail('Runtime stack repair uses MIN(id), which fails on UUID inventory schemas');
for (const forbidden of [
  "DELETE FROM user_inventory WHERE item_id::text LIKE 'webfishing:%'",
  "DELETE FROM shop_items WHERE item_id::text LIKE 'webfishing:%' OR id::text LIKE 'webfishing:%'",
  'webfishing_catalog_withdrawal_refund',
  'DELETE FROM webfishing_item_definitions'
]) {
  if (startupSql.includes(forbidden) || schemaBootstrap.includes(forbidden)) fail(`Destructive WEBFISHING withdrawal remains in bootstrap SQL: ${forbidden}`);
  if (server.includes(forbidden)) fail(`Destructive WEBFISHING withdrawal remains in runtime code: ${forbidden}`);
}
const prizeBlock = sourceBlock('function choosePrize', 'async function ensurePlayer');
if (prizeBlock.includes('webfishing:')) fail('WEBFISHING items remain in server prize drops');
const recipesBlock = sourceBlock('const INVENTORY_RECIPES', 'const INVENTORY_RARITY_VALUE');
if (recipesBlock.includes('webfishing:') || recipesBlock.includes('idler_utility') || recipesBlock.includes('crabBaitTin')) {
  fail('Withdrawn WEBFISHING or Idler items remain in workshop recipes');
}
if (index.includes('data-mini-tab="clickerPanel"') || index.includes('id="clickerPanel"')) {
  fail('Idler remains visible in the Arcade browser');
}
const thumbnailCss = index.match(/\.inventory-thumb \{\s+align-items:[\s\S]*?\.inventory-thumb \.ball-preview,/i)?.[0] || '';
if (!thumbnailCss.includes('var(--thumb-felt') || thumbnailCss.includes('--thumb-wood')) {
  fail('Inventory thumbnails must use uninterrupted felt without a wood surround');
}
const previewCss = contentBlock(
  index,
  '.inventory-inspect-stage {',
  '.inventory-preview-zap {',
  'inventory inspection preview CSS'
);
if (!previewCss.includes('var(--preview-felt') || previewCss.includes('--preview-wood')) {
  fail('Inventory inspection previews must use uninterrupted felt without a wood surround');
}
if (/radial-gradient\(circle at (?:0|50%|100%) (?:0|100%)/.test(previewCss)) {
  fail('Inventory inspection previews still render pool-table pockets');
}
const rotationBlock = sourceBlock('function currentArcadeShopItems', 'function shopPurchaseQualityForItem');
for (const marker of ['item.storeHidden !== true', 'item.spinnerOnly !== true', 'item.retired !== true']) {
  if (!rotationBlock.includes(marker)) fail(`Server shop rotation is missing exclusion: ${marker}`);
}
const purchaseBlock = sourceBlock('async function purchaseArcadeShopItem', "app.post('/api/arcade/buy'");
for (const marker of ['item.storeHidden === true', 'item.spinnerOnly === true', 'item.retired === true', 'inCurrentShop', 'requestedItemQuantity', 'quantity', 'totalPrice']) {
  if (!purchaseBlock.includes(marker)) fail(`Shop purchase validation is missing: ${marker}`);
}
for (const marker of ['data-buy-quantity=', 'shop-quantity-input', 'buyShopCardItem(btn)', 'buyMarketItem(button.dataset.buyItem, quantity)']) {
  if (!index.includes(marker)) fail(`Shop bulk-buy UI is missing: ${marker}`);
}
for (const [source, label] of [[schemaBootstrap, 'schema bootstrap'], [startupSql, 'startup SQL']]) {
  for (const marker of [
    'ADD COLUMN IF NOT EXISTS stackable boolean',
    "lower(item_id) LIKE '%scratcher'",
    'SUM(quantity)::integer AS total_quantity',
    'WHERE ui.quantity > 1 AND ui.stackable = false',
    'ux_user_inventory_stack'
  ]) {
    if (!source.includes(marker)) fail(`Stack repair is missing from ${label}: ${marker}`);
  }
}
for (const marker of [
  "const STACKABLE_INVENTORY_TYPES = new Set(['scratcher'])",
  "const STACKABLE_UTILITY_IDS = new Set(['repairKit', 'nameColorChange', 'nameFontChange'",
  'SELECT deleted_at FROM players WHERE steam_id = $1 LIMIT 1 FOR UPDATE',
  'SET quantity = quantity + $3'
]) {
  if (!server.includes(marker)) fail(`Runtime utility stacking is missing: ${marker}`);
}
for (const marker of ['function consolidateCachedInventoryStacks', 'consolidateCachedInventoryStacks(rows)']) {
  if (!index.includes(marker)) fail(`Browser utility stack consolidation is missing: ${marker}`);
}
const scratcherBlock = sourceBlock('const SCRATCHER_TIERS', 'const SEASON_STAT_FIELDS');
for (const marker of ['coinRtp', "type: 'lottery_ticket'", "itemId: 'repairKit'", 'scratcherGuide']) {
  if (!scratcherBlock.includes(marker)) fail(`Economy-only Scratcher configuration is missing: ${marker}`);
}
if (/type:\s*'item'[\s\S]{0,80}itemId:\s*'(?:gball|rubyBall|slimeBall|plasmaBall)'/.test(scratcherBlock)) {
  fail('Scratchers must not mint cosmetics');
}
const lotterySettlementBlock = sourceBlock('async function settleExpiredLotteryDraws', 'async function getOrCreateCurrentLotteryDraw');
for (const marker of ['winningNumbers', 'ticket.matches', 'LOTTERY_PRIZE_SHARES', 'rollover_amount', 'prize_amount']) {
  if (!lotterySettlementBlock.includes(marker)) fail(`Number-matching lottery settlement is missing: ${marker}`);
}
for (const marker of [
  'CREATE TABLE IF NOT EXISTS economy_treasury',
  'CREATE TABLE IF NOT EXISTS coin_bonds',
  'CREATE TABLE IF NOT EXISTS coin_gift_vouchers',
  'CREATE TABLE IF NOT EXISTS commodity_orders',
  'capture_transaction_receipt_balance'
]) {
  if (!bootSchemaHas(marker) || !startupSql.includes(marker)) fail(`Economy schema parity is missing: ${marker}`);
}
for (const marker of [
  "app.get('/api/economy/account'",
  "app.post('/api/economy/bonds'",
  "app.post('/api/economy/gifts'",
  "app.post('/api/economy/exchange'",
  "app.get('/api/commodity-market'",
  "app.get('/api/public/economy-dashboard'"
]) {
  if (!server.includes(marker)) fail(`Economy route is missing: ${marker}`);
}
for (const marker of ['id="economyDeskTitle"', 'id="commodityDeskTitle"', 'id="receiptList"', 'id="lotteryNumbers"']) {
  if (!index.includes(marker)) fail(`Economy UI is missing: ${marker}`);
}
const browserRotationBlock = contentBlock(
  index,
  'function rotatingShopItems()',
  'function renderShowcaseSelect()',
  'browser shop rotation'
);
for (const marker of ['isLiveCatalogItem(item)', 'item.spinnerOnly !== true', 'item.retired !== true']) {
  if (!browserRotationBlock.includes(marker)) fail(`Browser shop fallback is missing exclusion: ${marker}`);
}
const legacyItemsRoute = sourceBlock("app.get('/api/shop/items'", "app.post('/api/shop/buy'");
if (!legacyItemsRoute.includes('arcadeShopPayload()') || /\bshop_items\b/.test(legacyItemsRoute)) {
  fail('Legacy shop item alias must read the canonical in-memory rotation');
}
if (!/app\.post\('\/api\/arcade\/buy', requireUser, purchaseArcadeShopItem\)/.test(server)
    || !/app\.post\('\/api\/shop\/buy', requireUser, purchaseArcadeShopItem\)/.test(server)) {
  fail('Both shop purchase routes must use the same purchase handler');
}
if (/app\.(?:post|put|patch|delete)\('\/api\/private\/add-shop-item'/.test(server)) {
  fail('The obsolete database-backed private shop writer is still exposed');
}

const frontendApiReferences = [...new Set(
  [...index.matchAll(/\/api\/[A-Za-z0-9_./:-]+/g)]
    .map(match => match[0].replace(/[/.]+$/, ''))
)];
for (const reference of frontendApiReferences) {
  const hasRoute = routes.some(route => route.path === reference
    || route.path.startsWith(`${reference}/`)
    || reference.startsWith(route.path.replace(/:[^/]+/g, '')));
  if (!hasRoute) fail(`Front-end API reference has no server route: ${reference}`);
}

const browserElementReferences = [...new Set(
  [...index.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map(match => match[1])
)];
const generatedElementIds = new Set([...index.matchAll(/\b\w+\.id\s*=\s*(['"])([\w:-]+)\1/g)].map(match => match[2]));
for (const id of browserElementReferences) {
  // Rewards reuses the welcome component via cloneNode and remaps its IDs.
  if (id === 'rewardsZap' && index.includes("welcomeZap:'rewardsZap'")) continue;
  if (!index.includes(`id="${id}"`) && !generatedElementIds.has(id)) fail(`Browser code references an element that is never rendered: #${id}`);
}

for (const marker of ['class="auth-more-panel"', 'class="local-register-panel"', 'class="auth-divider"']) {
  if (!index.includes(marker)) fail(`Compact account sign-in layout is missing: ${marker}`);
}
const authButtonBlock = contentBlock(index, 'function authProviderButton', 'async function loadAuthConfig', 'OAuth button renderer');
if (!authButtonBlock.includes('<button type="button"')) {
  fail('OAuth buttons must use type="button" so settings forms cannot submit accidentally');
}
const autocompleteBlock = contentBlock(index, 'function hardenAutocomplete', 'function publicAccountLink', 'account autocomplete hardening');
for (const marker of [
  "localPasswordInput: 'current-password'",
  "localRegisterPassword: 'new-password'",
  "accountCurrentPassword: 'current-password'",
  "accountNewPassword: 'new-password'"
]) {
  if (!autocompleteBlock.includes(marker)) fail(`Account autocomplete semantics are missing: ${marker}`);
}
for (const marker of [
  'id="settingsModal" aria-hidden="true"',
  'role="region" aria-labelledby="settingsModalTitle"',
  'id="closeSettings" aria-label="Back to navigation"'
]) {
  if (!index.includes(marker)) fail(`Settings section accessibility is missing: ${marker}`);
}
const assistantDockCss = contentBlock(
  index,
  '/* Alyx is a click-only docked assistant.',
  '.directory-widget[data-theme="light"] :is(.tool-section',
  'Alyx conversation dock CSS'
);
for (const marker of [
  'bottom: calc(100% + 8px);',
  'pointer-events: none;',
  'width: min(420px, calc(100% - 16px));',
  'z-index: 2;'
]) {
  if (!assistantDockCss.includes(marker)) fail(`Alyx conversation dock behavior is missing: ${marker}`);
}
for (const marker of [
  'id="assistantToggle"',
  'id="assistantPanel" role="dialog"',
  'id="assistantTranscript" role="log"',
  'class="assistant-composer"',
  'function submitAssistantPrompt(query, explicitTopic = null)'
]) {
  if (!index.includes(marker)) fail(`Alyx conversation interface is missing: ${marker}`);
}
if (/assistant-teaser|assistant-bubble-btn|\.omerta-assistant:hover|\.omerta-assistant:focus-within/.test(index)) {
  fail('Alyx must not use hover-driven teaser or floating mascot behavior');
}
const sarFoxIconUrl = 'https://shared.akamai.steamstatic.com/community_assets/images/apps/843380/91f13a05a1c3c99d6aaa13331ae370ff39f12287.jpg';
if ((index.match(new RegExp(sarFoxIconUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length < 2) {
  fail('Super Animal Royale must use the official fox icon in both dependencies and the game library');
}
for (const marker of [
  'grid-template-rows: auto auto minmax(0, 1fr) auto;',
  'height: min(72dvh, 620px);',
  'scrollbar-gutter: stable;',
  'results.scrollTop = 0;'
]) {
  if (!index.includes(marker)) fail(`Quick Find scroll contract is missing: ${marker}`);
}
const ageModalCss = contentBlock(index, '.age-modal {', '.age-modal.active', 'age assurance modal CSS');
if (!ageModalCss.includes('z-index: 32000;')) {
  fail('Age assurance must stack above the settings modal');
}
const notificationLayerCss = contentBlock(
  index,
  '.directory-widget .tab-bar.notifications-open {',
  '.notifications-section-title {',
  'notification overlay CSS'
);
for (const marker of ['overflow: visible;', 'z-index: 28000;', '.directory-widget .tab-bar.notifications-open .hud-controls', 'z-index: 28001;']) {
  if (!notificationLayerCss.includes(marker)) fail(`Notification overlay stacking is missing: ${marker}`);
}
const notificationToggleBlock = contentBlock(
  index,
  'function toggleNotificationsMenu(forceOpen = null)',
  'function startInventoryTrade',
  'notification overlay toggle'
);
for (const marker of [
  "toggle.setAttribute('aria-expanded', String(open));",
  "menu.closest('.tab-bar')?.classList.toggle('notifications-open', open);"
]) {
  if (!notificationToggleBlock.includes(marker)) fail(`Notification overlay state synchronization is missing: ${marker}`);
}
if (!index.includes("if (tabName === 'donations') { window.location.assign('https://illicit.page/#donate'); return false; }")) {
  fail('Legacy donation routes must hand off to the corporate site');
}
for (const marker of ['id="tabDonations"', 'id="donationsView"', 'id="projectCostPie"', 'id="cryptoDonate"', 'function initializeDonationCosts(', 'function createCryptoDonationQuote(']) {
  if (index.includes(marker)) fail(`Corporate-only donation UI returned to Omerta: ${marker}`);
}
if (index.includes('prkr.fun')) fail('Retired prkr.fun domain returned to the project cost breakdown');
for (const marker of ['ChatGPT / Codex</a>', 'Supabase Free + GitHub Free', 'Future API Costs &amp; Upgrade Watchlist']) {
  if (index.includes(marker)) fail(`Removed cost item returned: ${marker}`);
}
for (const [name, sql] of [['bootstrap SQL', startupSql], ...(continuedDevSql ? [['continued-development SQL', continuedDevSql]] : [])]) {
  for (const marker of [
    "p.proname IN ('set_updated_at', 'rls_auto_enable')",
    "SET search_path = pg_catalog",
    "REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC",
    "REVOKE EXECUTE ON FUNCTION %s FROM anon",
    "REVOKE EXECUTE ON FUNCTION %s FROM authenticated"
  ]) {
    if (!sql.includes(marker)) fail(`Supabase function hardening is missing from ${name}: ${marker}`);
  }
}
const settingsEnhancer = contentBlock(
  index,
  'function enhanceSettingsSections()',
  "window.addEventListener('beforeinstallprompt'",
  'settings accordion enhancer'
);
const settingsBoundGuard = settingsEnhancer.indexOf('if (section.dataset.collapsibleBound) return;');
const settingsInitialCollapse = settingsEnhancer.indexOf("section.classList.add('collapsed');");
if (settingsBoundGuard < 0 || settingsInitialCollapse < settingsBoundGuard) {
  fail('Settings refreshes must preserve the open accordion section');
}

for (const marker of ['renderWebfishingProfilePanelLegacy', 'const steamGameIds =', 'const connectedGameIds =', 'const tournaments = new Map()']) {
  if (server.includes(marker) || index.includes(marker)) fail(`Dead launch surface returned: ${marker}`);
}
for (const [name, source] of [['server', server], ['front end', index], ['README', readme], ['bootstrap SQL', startupSql]]) {
  if (/\btournaments?\b/i.test(source)) fail(`Removed tournament feature is still advertised or initialized in the ${name}`);
}

const restrictedReadmeTerms = /18\+|NSFW|adult-session|Chaster|Lovense|PiShock|e621|keyholder|wearer|Locked Launch|chasterstrike/i;
if (restrictedReadmeTerms.test(readme)) {
  fail('The public README contains restricted integration details that belong in READEM.md');
}
for (const marker of [
  '/api/me/adult-session',
  '/api/adult-verification/didit/webhook',
  '/api/locked-launch/status',
  '/api/chasterstrike/dashboard',
  'CHASTER_CLIENT_ID',
  'DIDIT_AGE_API_KEY',
  'CS2_DEMO_RESOLVER_URL',
  'chasterstrike_demo_logs',
  'Apply Consequence'
]) {
  if (!restrictedReadme.includes(marker)) fail(`READEM.md is missing restricted integration documentation: ${marker}`);
}

const loggedCatchCount = Math.max(0, (server.match(/logEndpointError\(req,/g) || []).length - 1);
if (loggedCatchCount < 71) {
  fail(`Structured endpoint logging covers only ${loggedCatchCount} catches; expected at least 71`);
}
for (const [startMarker, endMarker, name] of [
  ["app.post('/api/game/deduct-coins'", "app.post('/api/game/send'", 'coin deduction'],
  ['async function purchaseArcadeShopItem', "app.post('/api/arcade/buy'", 'shop purchase'],
  ["app.get('/api/inventory/overview'", "app.patch('/api/inventory/:instanceId/preferences'", 'inventory overview'],
  ["app.post('/api/promos/redeem'", "app.get('/api/auction'", 'promo redemption'],
  ["app.post('/api/integrations/webfishing/events/commit'", "app.get('/api/integrations/webfishing/", 'WEBFISHING authoritative money events'],
  ["app.post('/api/private/deduct'", "app.post('/api/private/set-b1'", 'private balance deduction']
]) {
  const block = sourceBlock(startMarker, endMarker);
  if (!/logEndpointError\(req,/.test(block)) fail(`Money-path errors are still silent for ${name}`);
}
const promoRedemptionBlock = sourceBlock("app.post('/api/promos/redeem'", "app.get('/api/auction'");
for (const marker of ['promo-redeem:', '15 * 60 * 1000', 'Too many promo code attempts']) {
  if (!promoRedemptionBlock.includes(marker)) fail(`Promo redemption throttling is missing: ${marker}`);
}

if (!/http-equiv="Content-Security-Policy"/.test(index)) fail('Front end is missing a Content-Security-Policy meta tag');
if (!/crypto-js\/4\.2\.0\/crypto-js\.min\.js[\s\S]{0,300}integrity="sha512-[^"]+"/.test(index)
    || !/crypto-js\/4\.2\.0\/crypto-js\.min\.js[\s\S]{0,400}crossorigin="anonymous"/.test(index)) {
  fail('CryptoJS must be version-pinned with SRI and anonymous CORS');
}
for (const marker of ["object-src 'none'", "base-uri 'self'", 'https://fonts.googleapis.com', 'https://fonts.gstatic.com']) {
  if (!server.includes(marker)) fail(`HTTP CSP is missing directive/source: ${marker}`);
}
for (const marker of [
  "app.post('/api/music/resolve'",
  "app.get('/api/music/spotify/current'",
  "app.get('/api/radio/stations'",
  "app.put('/api/game/presence'",
  'CREATE TABLE IF NOT EXISTS user_presence'
]) {
  const present = marker.startsWith('CREATE TABLE') ? bootSchemaHas(marker) : server.includes(marker);
  if (!present) fail(`Presence integration is missing: ${marker}`);
}
if (!startupSql.includes('CREATE TABLE IF NOT EXISTS user_presence')) {
  fail('Bootstrap SQL is missing user_presence');
}
for (const marker of ['game_icon_url', 'game_started_at', 'game_earnings_enabled']) {
  if (!bootSchemaHas(marker) || !startupSql.includes(marker)) {
    fail(`Game presence schema is not mirrored in bootstrap SQL: ${marker}`);
  }
}
for (const marker of [
  "gameId === 'webfishing_lure' ? 'webfishing' : gameId",
  "normalized === 'webfishing' ? 'webfishing_lure' : normalized",
  'data-game-presence-started',
  'profile-presence-session',
  'mini-tab-icon'
]) {
  if (!index.includes(marker)) fail(`Game presence UI or route compatibility is missing: ${marker}`);
}
for (const marker of [
  "app.get('/api/integrations/downloads'",
  'const htmlIntegrationDownloadRoutes',
  "app.get('/downloads/:packageId.zip'",
  "app.get('/support/distribution'",
  "app.get('/support/embed-layers'",
  'function createStoredZip(entries)',
  'createIntegrationDownloads(__dirname)',
  'ResupplyLocker/INSTALL.md'
]) {
  if (!server.includes(marker)) fail(`Public integration download contract is missing: ${marker}`);
}
for (const marker of [
  "id: 'resupplylocker-mmm-page'",
  "id: 'resupplylocker-neocities'",
  "id: 'resupplylocker-tumblr'",
  "id: 'resupplylocker-github-pages'",
  "id: 'resupplylocker-cloudflare-pages'",
  "id: 'resupplylocker-hot-page'",
  "id: 'resupplylocker-static-host'",
  "id: 'resupplylocker-netlify'",
  "id: 'resupplylocker-gitlab-pages'",
  "id: 'resupplylocker-codeberg-pages'",
  "id: 'resupplylocker-vercel'",
  "id: 'resupplylocker-render-static'",
  "id: 'resupplylocker-firebase-hosting'",
  "id: 'resupplylocker-surge'",
  "id: 'resupplylocker-azure-static'",
  "id: 'resupplylocker-tilde'",
  "id: 'resupplylocker-nekoweb'",
  "id: 'resupplylocker-webfishing-gdweave'",
  "id: 'resupplylocker-minecraft-fabric'",
  "id: 'resupplylocker-minecraft-forge'",
  "id: 'resupplylocker-fivem'",
  "id: 'resupplylocker-redm'",
  "id: 'resupplylocker-http-lua'",
  "id: 'resupplylocker-http-node'"
]) {
  if (!integrationDownloads.includes(marker)) fail(`Split ResupplyLocker download is missing: ${marker}`);
}
if (integrationDownloads.includes("id: 'minecraft-server-kit'") || integrationDownloads.includes("id: 'fivem-redm-altv-server-kit'")) {
  fail('Combined legacy integration packages are still advertised');
}
for (const marker of ['id="tabDownloads"', 'id="downloadsView"', 'loadIntegrationDownloads', 'loadRepositoryLanguages', 'repositoryLanguageBar', 'download-card-icon', "downloads: 'downloads'"]) {
  if (!index.includes(marker)) fail(`Download directory UI is missing: ${marker}`);
}
for (const marker of [
  'id="repositoryLanguageTitle">Languages:</strong>',
  "{ name: 'PHP', percent: 0.1 }",
  "PHP: '#4F5D95'",
  'download-tab-icon',
  '.download-status.insecure',
  '.download-status.restricted',
  'download-risk-note',
  'download-example',
  'usageExample',
  '<link rel="icon" type="image/png" href="https://asset.mmm.page/7b/048955273245e39145e1fcae42b213/104lgbc.png">'
]) {
  if (!index.includes(marker)) fail(`Polished download directory UI is missing: ${marker}`);
}
for (const removedCopy of [
  'Install Resupply Locker integrations',
  'Each ResupplyLocker package contains one game and one runtime only.',
  'Built across the stack',
  'GitHub language spread',
  'Live Instances'
]) {
  if (index.includes(removedCopy)) fail(`Removed download-directory copy returned: ${removedCopy}`);
}
for (const marker of [
  "serviceFavicon('mmm.page')",
  "serviceFavicon('papermc.io')",
  "serviceFavicon('fabricmc.net')",
  "serviceFavicon('minecraftforge.net')",
  "serviceFavicon('minecraft.net')",
  "usageLanguage: 'lua'",
  "usageLanguage: 'javascript'",
  'api:add_coins(',
  'await api.add('
]) {
  if (!integrationDownloads.includes(marker)) fail(`Download icon or runnable adapter example is missing: ${marker}`);
}
const tumblrDownload = contentBlock(integrationDownloads, "id: 'resupplylocker-tumblr'", "downloadFileName: 'ResupplyLocker-Tumblr.html'", 'Tumblr relay');
for (const marker of ["status: 'test'", 'riskNote:', 'current end-to-end publishing has not been reverified']) {
  if (!tumblrDownload.includes(marker)) fail(`Tumblr relay warning is missing: ${marker}`);
}
for (const marker of ['renderStaticEmbedTemplate', "status: 'restricted'", "embedId: 'netlify'", "embedId: 'nekoweb'"]) {
  if (!integrationDownloads.includes(marker)) fail(`Generated static-host package contract is missing: ${marker}`);
}
for (const marker of ['PerformHttpRequest(', "require('./resupplylocker-api-client')", 'rewardVerifiedQuest']) {
  if (!genericHttpReadme.includes(marker)) fail(`Generic HTTP guide usage example is missing: ${marker}`);
}
for (const marker of ['download.usageExample', 'usageLanguage: download.usageLanguage', "app.get(['/index.html', '/index.php']"]) {
  if (!server.includes(marker)) fail(`Download package or PHP route support is missing: ${marker}`);
}
for (const marker of [
  'OMERTA_PHP_TITLE_CONFIG',
  "'direction' => 'right'",
  "'domain' => 'illicit.page'",
  'omerta_render_index'
]) {
  if (!phpEntrypoint.includes(marker)) fail(`PHP browser-title bootstrap is missing: ${marker}`);
}
if (index.includes('id="downloadsDirectoryLink"')) fail('Integration Downloads must live in the header, not the Navigation directory');
for (const marker of [
  "const CANONICAL_API_BASE = 'https://illicit.up.railway.app'",
  '? window.location.origin',
  "!/\\.mmm\\.page$/i.test(window.location.hostname)"
]) {
  if (!index.includes(marker)) fail(`Front-end API origin portability is missing: ${marker}`);
}
for (const marker of ['mmm.page', 'Neocities', 'Tumblr', 'GitHub Pages', 'Cloudflare Pages', 'Hot Page', 'WEBFISHING · GDWeave', 'Minecraft · Fabric', 'Minecraft · Forge / NeoForge', 'Project Zomboid', 'GitHub Release']) {
  if (!distributionGuide.includes(marker)) fail(`Distribution guide is missing destination guidance: ${marker}`);
}
for (const marker of ['EMBED_ALLOWED_ORIGINS', 'https://<site>.neocities.org', 'https://<blog>.tumblr.com', 'https://<owner>.github.io', 'https://<project>.pages.dev', 'https://<site>.hot.page', 'https://mobs2r.github.io', 'Netlify', 'GitLab Pages', 'Codeberg Pages', 'Firebase Hosting', 'Tilde Webspace', 'Some browsers partition storage']) {
  if (!embedLayerGuide.includes(marker)) fail(`Web embed setup guide is missing: ${marker}`);
}
for (const marker of ['EMBED_ALLOWED_ORIGINS', 'credentialed CORS origins', 'Neocities', 'Tumblr', 'GitHub Pages', 'Cloudflare Pages', 'Hot Page']) {
  if (!readme.includes(marker)) fail(`README web embed setup is missing: ${marker}`);
}
if (/deletes? local save/i.test(integrationReadme)) fail('WEBFISHING integration docs still claim that native saves are deleted');
for (const marker of [
  'support/integrations/webfishing_lure/gdweave/bridge/bin/',
  'support/integrations/webfishing_lure/gdweave/bridge/obj/'
]) {
  if (!gitignore.includes(marker)) fail(`Local WEBFISHING build output is not ignored: ${marker}`);
}
for (const marker of [
  'CREATE TABLE IF NOT EXISTS external_api_connections',
  'credential_cipher text',
  'external_api_connections_provider_idx'
]) {
  if (!bootSchemaHas(marker) || !startupSql.includes(marker)) {
    fail(`External API connection schema is not mirrored in bootstrap SQL: ${marker}`);
  }
}
for (const marker of [
  "app.get('/api/integrations/catalog'",
  "app.get('/api/me/api-connections', requireUser",
  "app.put('/api/me/api-connections/:provider', requireUser",
  "app.post('/api/me/api-connections/:provider/refresh', requireUser",
  "app.delete('/api/me/api-connections/:provider', requireUser",
  'Authorization: `ApeKey ${apeKey}`',
  'verifyMonkeytypeApeKey',
  'verifyOpenWeatherLocation',
  "verify: 'openweather'"
]) {
  if (!server.includes(marker)) fail(`External API connection contract is missing: ${marker}`);
}
for (const marker of [
  'id="apiConnectionsSection"',
  'function renderApiConnections',
  'function saveApiConnection',
  'id="typingExternalStats"',
  'function publicApiConnectionsHtml',
  'API keys &amp; data widgets',
  'function apiConnectionGroup',
  "favicon: 'https://www.google.com/s2/favicons?domain=guns.lol&sz=32'",
  "symbol: '🌐'"
]) {
  if (!index.includes(marker)) fail(`External API connection browser feature is missing: ${marker}`);
}
if (index.includes('profileLinksHtml') || index.includes("['Links', profileLinks]")) {
  fail('Custom website and guns.lol links returned as a separate public profile Links card');
}
if (!server.includes("us.settings->>'profileWebsite' AS profile_website")
    || !server.includes("us.settings->>'profileGuns' AS profile_guns")) {
  fail('Leaderboard rows do not expose sanitized custom profile icon links');
}
if (index.includes('syncChatEmotesBtn') || index.includes('?refresh=true')) {
  fail('Manual Steam emote sync returned; emotes must refresh only during Steam authentication');
}
if (!server.includes('await refreshSteamLoginData(accountId, user.providerUserId)')) {
  fail('Steam authentication no longer waits for the automatic emote/profile refresh');
}
for (const marker of [
  "const STEAM_EMOTE_INVENTORIES = [{ appId: '753', contextId: '6' }]",
  'const CHAT_EMOTE_LIMIT = 20000',
  'jsonb_to_recordset($2::jsonb)',
  'chat:emote-empty-refresh:'
]) {
  if (!server.includes(marker)) fail(`Large Steam Community emote inventory support is missing: ${marker}`);
}
if (index.includes('<span>Built-in</span>') || index.includes('Use SYNC to check your public Steam inventory.')) {
  fail('The chat emote picker still advertises a built-in/default emote collection');
}
if (index.includes('DEFAULT_CHAT_EMOTE_NAMES') || server.includes('DEFAULT_CHAT_EMOTE_NAMES')) {
  fail('Universal default chat emotes returned; provider ownership must be required');
}
const steamConnectionEmotes = contentBlock(
  server,
  'const STEAM_CONNECTION_CHAT_EMOTE_NAMES = [',
  'const STEAM_CONNECTION_CHAT_EMOTE_NAME_SET',
  'Steam connection emotes'
);
if (steamConnectionEmotes.includes("'b1'")) fail(':B1: must remain Steam-inventory-owned, not connection-granted');
for (const marker of [
  "scope: 'user:read:email user:read:emotes'",
  "new URL('https://api.twitch.tv/helix/chat/emotes/user')",
  "https://api.twitch.tv/helix/chat/emotes/global",
  "const entitlement = String(item.emote_type || 'global').toLowerCase()",
  'seenCursors.has(cursor)',
  "await kickEmotes.load(kickIdentity, client)",
  "['steam', 'kick', 'twitch', 'discord', ...(providerMap.get('telegram')?.state === 'ready' ? ['telegram'] : [])].map",
  'data-chat-emote-provider-filter='
]) {
  const source = marker.includes('providerMap.get') || marker === 'data-chat-emote-provider-filter=' ? index : server;
  if (!source.includes(marker)) fail(`Provider-owned chat emote contract is missing: ${marker}`);
}
for (const marker of [
  "app.get('/api/chat/dm-contacts', requireUser",
  "app.post('/api/chat/dm-threads', requireUser",
  'CREATE TABLE IF NOT EXISTS chat_dm_threads'
]) {
  const present = marker.startsWith('CREATE TABLE') ? bootSchemaHas(marker) : server.includes(marker);
  if (!present) fail(`Persistent DM contact support is missing: ${marker}`);
}
if (!startupSql.includes('CREATE TABLE IF NOT EXISTS chat_dm_threads')) {
  fail('Persistent DM contact schema is not mirrored in bootstrap SQL');
}
for (const marker of [
  'id="communityChatDmContacts"',
  'function loadCommunityChatDmContacts',
  'data-chat-dm-contact=',
  'chat-emote-provider-tab',
  'CHAT_EMOTE_RENDER_BATCH = 240',
  'function filterCommunityChatEmotes(',
  'function chatEmoteInsertion('
]) {
  if (!index.includes(marker)) fail(`DM contact or provider-emote browser UI is missing: ${marker}`);
}

const broadRateLimitBlock = sourceBlock('const apiLimiter =', 'let dbConnected =');
for (const marker of [
  "windowMs: 60 * 1000, max: 600",
  "name: 'strict-game', windowMs: 60 * 1000, max: 60"
]) {
  if (!broadRateLimitBlock.includes(marker)) fail(`Usable broad API rate-limit policy is missing: ${marker}`);
}

const databaseReconnectBlock = sourceBlock('let dbReconnectAttempts = 0', 'const ECONOMY_MIN_AMOUNT');
for (const marker of ['if (dbReconnectTimer) return', "resumeDatabaseBootstrap('reconnect')", "console.error('Database connection failed:', err.message);", 'scheduleDbReconnect();']) {
  if (!databaseReconnectBlock.includes(marker)) fail(`Persistent database recovery is missing: ${marker}`);
}
const healthRouteBlock = sourceBlock('function applicationHealthSnapshot()', 'function sendWidgetHtml');
for (const marker of ["app.get('/health'", 'res.status(200).json(health.payload)', "app.get('/ready'", 'health.applicationReady ? 200 : 503']) {
  if (!healthRouteBlock.includes(marker)) fail(`Railway liveness/readiness split is missing: ${marker}`);
}

const directoryDependenciesBlock = contentBlock(
  index,
  'const DIRECTORY_DEPENDENCIES = Object.freeze([',
  'function updateDirectoryDependencies()',
  'canonical dependency directory'
);
for (const forbidden of [
  'developer.spotify.com', 'developers.soundcloud.com', 'developers.google.com',
  'developer.apple.com', 'developers.deezer.com', 'dev.twitch.tv', 'docs.kick.com',
  'developers.facebook.com', 'developer.x.com', 'store.steampowered.com/app/3146520'
]) {
  if (directoryDependenciesBlock.includes(forbidden)) fail(`Dependency directory still links a developer or duplicate page: ${forbidden}`);
}
for (const marker of [
  "url: 'https://dropbox.com/'",
  '<span class="item-name">${escapeHtml(navigationVanityLabel(dependency.url))}</span>',
  "url.pathname.replace(/\\/+$/, '')",
  'const renderedUrls = new Set(preservedRows.map(row => normalizedDirectoryUrl(row.href)).filter(Boolean))',
  'renderedUrls.has(url)',
  'renderedUrls.add(url)'
]) {
  if (!directoryDependenciesBlock.includes(marker)) fail(`Canonical dependency-link rendering is missing: ${marker}`);
}

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const absolute = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(absolute) : [absolute];
  });
}

const runtimeSources = [
  server,
  ...walk(path.join(root, 'support'))
    .filter(file => /\.(?:js|cjs)$/.test(file))
    .filter(file => path.basename(file) !== 'audit-endpoints.js')
    .map(file => fs.readFileSync(file, 'utf8'))
].join('\n');
for (const dependency of Object.keys(packageJson.dependencies || {})) {
  const single = `require('${dependency}')`;
  const double = `require("${dependency}")`;
  // Browser-only packages can be resolved to local static assets without executing their DOM code in Node.
  const resolvedSingle = `require.resolve('${dependency}')`;
  const resolvedDouble = `require.resolve("${dependency}")`;
  const resolvedSubpaths = [`require.resolve('${dependency}/`, `require.resolve("${dependency}/`];
  if (![single,double,resolvedSingle,resolvedDouble,...resolvedSubpaths].some(marker=>runtimeSources.includes(marker))) fail(`Unused dependency: ${dependency}`);
}

if (failures.length) {
  console.error('Endpoint audit failed:');
  failures.forEach(message => console.error(`- ${message}`));
  process.exitCode = 1;
} else {
  const apiRoutes = routes.filter(route => route.path.startsWith('/api/')).length;
  console.log(`Endpoint audit ok: ${apiRoutes} API routes, ${frontendApiReferences.length} front-end references, and ${serverCatalog.size} synchronized catalog items.`);
}
