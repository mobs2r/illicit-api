'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const serverPath = path.join(root, 'server.js');
const indexPath = path.join(root, 'index.html');
const packagePath = path.join(root, 'package.json');
const server = fs.readFileSync(serverPath, 'utf8');
const index = fs.readFileSync(indexPath, 'utf8');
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

const routes = [];
for (let index = 0; index < lines.length; index += 1) {
  const match = lines[index].match(/^\s*app\.(get|post|put|patch|delete|options)\(\s*(['"`])([^'"`]+)\2\s*,(.*)$/);
  if (!match) continue;
  routes.push({
    line: index + 1,
    method: match[1].toUpperCase(),
    path: match[3],
    handlers: match[4]
  });
}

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

const authenticatedHandler = /\brequire(?:User|AdultAccess|ChatModerator|WebfishingToken|ApiKey)\b/;
const intentionallyPublicMutations = new Set([
  'POST /api/ai-opinion',
  'POST /api/auth/register',
  'POST /api/auth/local',
  'POST /api/locked-launch/bridge/:id/events',
  'POST /api/logout',
  'POST /api/game/pachinko-score',
  'POST /api/integrations/webfishing/steam-auth'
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
      && !['/api/integrations/webfishing/steam-auth', '/api/integrations/webfishing/public-balance/:steamId'].includes(route.path)
      && !/\brequireWebfishingToken\b/.test(route.handlers)) {
    fail(`WEBFISHING route lacks scoped-token middleware: ${key} (line ${route.line})`);
  }
  const adultRoute = route.path.startsWith('/api/chasterstrike')
    || route.path === '/api/chaster/locks'
    || (route.path.startsWith('/api/locked-launch/') && !route.path.startsWith('/api/locked-launch/bridge/'));
  if (adultRoute && !/\brequireAdultAccess\b/.test(route.handlers)) {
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

if ((server.match(/req\.query\.token/g) || []).length !== 1) {
  fail('Query-string tokens must be limited to the one-time game bridge compatibility path');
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
if (!/app\.post\('\/api\/auth\/link-ticket', requireUser/.test(server) || !/consumeAuthLinkTicket/.test(server)) {
  fail('OAuth account linking must issue and consume authenticated one-time tickets');
}
const adultMiddlewareBlock = sourceBlock('async function requireAdultAccess', 'async function fetchJsonWithTimeout');
if (!/requestHasAdultAccess/.test(adultMiddlewareBlock)) {
  fail('Adult middleware must require a fresh signed browser-session proof');
}
const adultSessionRoute = sourceBlock("app.post('/api/me/adult-session'", "app.delete('/api/me/adult-session'");
if (!/signAdultSessionProof/.test(adultSessionRoute) || !/adultBirthdateIs18/.test(adultSessionRoute)) {
  fail('Adult session establishment must validate age and issue a signed session proof');
}

const publicAuthBlock = sourceBlock('function publicAuthConfigSnapshot()', 'const AI_OPINION_SITE_SUMMARY');
if (!/ADULT_AUTH_PROVIDER_NAMES/.test(publicAuthBlock) || !/delete snapshot\.providers/.test(publicAuthBlock)) {
  fail('Public auth configuration must remove adult-only providers');
}
const authConfigRoute = sourceBlock("app.get('/api/auth/config'", "app.get('/api/ai-opinion/config'");
if (!/publicAuthConfigSnapshot\(\)/.test(authConfigRoute)) fail('Public auth endpoint must use the SFW provider snapshot');
const accountRoute = sourceBlock("app.get('/api/me'", "app.post('/api/me/refresh-b1'");
if (!/requestHasAdultAccess/.test(accountRoute) || !/\.\.\.\(hasAdultAccess \?/.test(accountRoute)) {
  fail('Account payload must omit adult connection fields without verified access');
}
const leaderboardRoute = sourceBlock("app.get('/api/public/leaderboard'", "app.get('/api/public/pachinko-leaderboard'");
if (!/\.\.\.\(includeAdultConnections \?/.test(leaderboardRoute)) {
  fail('SFW leaderboard payload must omit adult-only field names');
}

const publicWebfishingRoute = sourceBlock("app.get('/api/integrations/webfishing/public-balance/:steamId'", "app.post('/api/integrations/webfishing/presence'");
for (const forbidden of ['SAVEPOINT', 'ensureWebfishingProfile(', 'ensureWebfishingDefaultItems(']) {
  if (publicWebfishingRoute.includes(forbidden)) fail(`Public WEBFISHING balance route must remain read-only (found ${forbidden})`);
}
if (!/webfishingProfilePayload/.test(publicWebfishingRoute) || !/catch \(payloadErr\)/.test(publicWebfishingRoute)) {
  fail('Public WEBFISHING balance must retain its balance-only fallback');
}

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
  if (!server.includes(marker) || !fs.readFileSync(path.join(root, 'support', 'start-up.sql'), 'utf8').includes(marker)) {
    fail(`Inventory schema is not mirrored in bootstrap SQL: ${marker}`);
  }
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

for (const marker of ['renderWebfishingProfilePanelLegacy', 'const steamGameIds =', 'const connectedGameIds =', 'const tournaments = new Map()']) {
  if (server.includes(marker) || index.includes(marker)) fail(`Dead launch surface returned: ${marker}`);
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
  if (!runtimeSources.includes(single) && !runtimeSources.includes(double)) fail(`Unused dependency: ${dependency}`);
}

if (failures.length) {
  console.error('Endpoint audit failed:');
  failures.forEach(message => console.error(`- ${message}`));
  process.exitCode = 1;
} else {
  const apiRoutes = routes.filter(route => route.path.startsWith('/api/')).length;
  console.log(`Endpoint audit ok: ${apiRoutes} API routes and ${frontendApiReferences.length} front-end references; no duplicates, orphaned references, or unguarded mutations.`);
}
