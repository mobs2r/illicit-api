const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

test('Omerta privacy settings expose the Mushrum Cloud toggle and operator view', () => {
  const privacy = html.slice(html.indexOf('id="profilePrivacySettings"'), html.indexOf('id="preferencesSettings"'));
  assert.match(privacy, /id="mushrumCloudShare"/);
  assert.match(privacy, /id="mushrumCloudOperatorView"/);
  assert.match(privacy, /id="mushrumCloudAppealSend"/);
  assert.match(privacy, /id="mushrumCloudDisputeSend"/);
  assert.match(privacy, /id="mushrumCloudConsole" hidden/);
  assert.match(privacy, /Open Mushrum Cloud console/);
  assert.match(privacy, /not an automatic ban/);
  assert.match(privacy, /same no-data response/);
  assert.match(privacy, /This stays off until you turn it on/);
  assert.match(html, /loadMushrumCloudPanel\(/);
  assert.match(html, /\/api\/mushrum\/sharing/);
  assert.match(html, /\/api\/mushrum\/appeal/);
  assert.match(html, /\/api\/mushrum\/dispute/);
  assert.match(html, /\/api\/mushrum\/admin\/access/);
  assert.match(html, /\/api\/mushrum\/admin\/session/);
  assert.match(html, /What operators can see: no data/);
  assert.match(privacy, /Operators only see a band, a score range, review status, and whether a global ban is active/);
  assert.doesNotMatch(privacy, /lastUpdated|when that was updated/);
  const renderer = html.slice(html.indexOf('function renderMushrumOperatorView'), html.indexOf('async function loadMushrumCloudPanel'));
  assert.doesNotMatch(renderer, /lastUpdated|updated \$\{/);
  assert.doesNotMatch(privacy, /resolve_account/);
});

test('Omerta proxies consent to Mushrum without creating an Illicit ID', () => {
  const block = server.slice(server.indexOf('async function requireSignedIn'), server.indexOf("app.get('/api/friends'"));
  assert.match(block, /app\.get\('\/api\/mushrum\/sharing'/);
  assert.match(block, /app\.put\('\/api\/mushrum\/sharing'/);
  assert.match(block, /app\.get\('\/api\/mushrum\/operator-view'/);
  assert.match(block, /app\.post\('\/api\/mushrum\/appeal'/);
  assert.match(block, /app\.post\('\/api\/mushrum\/dispute'/);
  assert.match(block, /app\.get\('\/api\/mushrum\/admin\/access'/);
  assert.match(block, /app\.post\('\/api\/mushrum\/admin\/session'/);
  assert.match(block, /allowed: result\.payload\?\.allowed === true/);
  assert.match(block, /Bearer cs_omerta\./);
  assert.match(block, /productAccountId/);
  assert.doesNotMatch(block, /resolve_account|core\.accounts/);
  assert.match(block, /mushrumCloud must be true or false/);
  assert.match(block, /rateLimit\('mushrum:' \+ req\.steamId, 60000, 20\)/);
  assert.match(block, /AbortSignal\.timeout\(5000\)/);
  const proxy = server.slice(server.indexOf('async function mushrumConsent'), server.indexOf("app.get('/api/friends'"));
  assert.doesNotMatch(proxy, /CREATE TABLE|readFileSync|pool\.query/);
});

test('Omerta boot does not execute the Mushrum Cloud migration', () => {
  const ready = server.slice(server.indexOf('async function ensureAuthSchemaReady'), server.indexOf('async function verifyAccountIdColumnTypes'));
  assert.doesNotMatch(server, /async function prepareAuthSchema/);
  assert.doesNotMatch(ready, /readFileSync|applySqlFile|CREATE TABLE/);
  assert.doesNotMatch(server, /20261018160000_mushrum_cloud|mushrum-cloud\.sql/);
  const bootstrap = fs.readFileSync(path.join(root, 'support/schema-bootstrap.js'), 'utf8');
  const call = bootstrap.slice(bootstrap.indexOf('await applyMigrationFiles(['), bootstrap.indexOf(']);', bootstrap.indexOf('await applyMigrationFiles([')));
  assert.match(call, /20261018160000_mushrum_cloud\.sql/);
});
