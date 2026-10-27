'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extract(source, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, name);
  const end = source.indexOf('\n}', start);
  assert.ok(end > start, name);
  return source.slice(start, end + 2);
}

function htmlHelper(name, context = {}) {
  const start = Math.max(html.indexOf('    function ' + name + '('), html.indexOf('    async function ' + name + '('));
  assert.ok(start >= 0, name);
  const end = html.indexOf('\n    function ', start + 1);
  return vm.runInNewContext(html.slice(start, end) + ';' + name, context);
}

const SERVER_FUNCTIONS = ['b1CollectorPublicRow', 'b1CollectorsPublicSummary', 'b1LeaderboardTier', 'buildB1LeaderboardPage', 'b1LeaderboardPayload', 'b1IndexedCollectorRow', 'loadB1CollectorsPublicPayload'];
const registry = [{ steamId: '76561198000000001', name: 'Curated' }];

function serverContext(overrides = {}) {
  const context = vm.createContext({
    Date, Number, Math, String, Map, Set, console,
    B1_COLLECTORS: registry, B1_COLLECTOR_STEAM_IDS: registry.map(row => row.steamId),
    B1_COLLECTOR_COUNT_STALE_MS: 86400000, b1CollectorRegistryRefresh: null, dbConnected: true,
    B1_LEADERBOARD_MIN_LISTED: 2, B1_LEADERBOARD_GOLD_ABOVE: 100, B1_LEADERBOARD_DIAMOND_ABOVE: 1000,
    B1_LEADERBOARD_PAGE_DEFAULT: 100, B1_LEADERBOARD_PAGE_MAX: 250,
    sanitizeProfileNameColor: () => '', sanitizeProfileNameFont: () => '',
    loadB1CollectorSteamProfiles: async () => ({ profiles: new Map(), stale: false }),
    queueB1CollectorRegistryRefresh() {},
    loadB1IndexedOwnerRows: async () => [],
    loadB1IndexedSteamProfiles: async () => new Map(),
    pool: { query: async () => ({ rows: [] }) },
    ...overrides
  });
  vm.runInContext(SERVER_FUNCTIONS.map(name => extract(server, name)).join('\n'), context);
  return context;
}

const plain = value => JSON.parse(JSON.stringify(value));
const row = (id, count, extra = {}) => ({ steam_id: String(id), b1_count: count, registry_order: 0, ...extra });

test('tiers use strictly-greater-than thresholds: gold over 100, diamond over 1000', () => {
  const { b1LeaderboardTier: tier } = serverContext();
  assert.equal(tier(2), 'standard');
  assert.equal(tier(100), 'standard');
  assert.equal(tier(101), 'gold');
  assert.equal(tier(1000), 'gold');
  assert.equal(tier(1001), 'diamond');
  assert.equal(tier(null), null);
  assert.equal(tier(undefined), null);
});

test('board lists 2+ owners, folds exactly-one owners into singles and drops zero counts', () => {
  const { buildB1LeaderboardPage } = serverContext();
  const board = buildB1LeaderboardPage([
    row('a', 1), row('b', 2), row('c', 1500), row('d', 0), row('e', 101), row('f', 1), row('g', null), row('h', 100)
  ]);
  assert.deepEqual(plain(board.collectors.map(r => r.steam_id)), ['c', 'e', 'h', 'b', 'g']);
  assert.deepEqual(plain(board.collectors.map(r => r.rank)), [1, 2, 3, 4, 5]);
  assert.deepEqual(plain(board.collectors.map(r => r.b1_tier)), ['diamond', 'gold', 'standard', 'standard', null]);
  assert.equal(board.singles, 2);
  assert.equal(board.tiers.gold, 1);
  assert.equal(board.tiers.diamond, 1);
  assert.equal(board.page.total, 5);
  assert.equal(board.page.has_more, false);
});

test('board paginates while keeping global ranks and the full singles count', () => {
  const { buildB1LeaderboardPage } = serverContext();
  const rows = Array.from({ length: 7 }, (_, i) => row(`p${i}`, 10 + i)).concat([row('s1', 1), row('s2', 1), row('s3', 1)]);
  const first = buildB1LeaderboardPage(rows, { limit: 3, offset: 0 });
  assert.deepEqual(plain(first.collectors.map(r => r.rank)), [1, 2, 3]);
  assert.equal(first.page.has_more, true);
  assert.equal(first.page.next_offset, 3);
  const last = buildB1LeaderboardPage(rows, { limit: 3, offset: 6 });
  assert.deepEqual(plain(last.collectors.map(r => r.steam_id)), ['p0']);
  assert.equal(last.collectors[0].rank, 7);
  assert.equal(last.page.has_more, false);
  assert.equal(last.page.next_offset, null);
  assert.equal(last.singles, 3);
});

test('payload merges the curated registry with indexed owners and reports singles', async () => {
  const now = new Date().toISOString();
  const indexed = [
    { steam_inventory_id: '76561198000000010', indexed_b1_count: 1200, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success', account_id: 'acct-10', username: 'Diamond Hands' },
    { steam_inventory_id: '76561198000000011', indexed_b1_count: 150, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success' },
    { steam_inventory_id: '76561198000000012', indexed_b1_count: 1, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success' },
    { steam_inventory_id: '76561198000000013', indexed_b1_count: 1, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success' }
  ];
  const context = serverContext({
    pool: { query: async () => ({ rows: [{ steam_inventory_id: registry[0].steamId, sort_order: 1, cache_b1_count: 5, cache_b1_last_synced: now }] }) },
    loadB1IndexedOwnerRows: async () => indexed,
    loadB1IndexedSteamProfiles: async ids => new Map(ids.filter(id => id === '76561198000000011').map(id => [id, { username: 'Gold Steam', avatar: 'https://steam.example/g.jpg' }]))
  });
  const data = await context.loadB1CollectorsPublicPayload({ limit: 100, offset: 0 });
  assert.deepEqual(plain(data.collectors.map(r => [r.steam_id, r.b1_tier, r.rank])), [
    ['76561198000000010', 'diamond', 1],
    ['76561198000000011', 'gold', 2],
    [registry[0].steamId, 'standard', 3]
  ]);
  assert.equal(data.collectors[0].claimed, true);
  assert.equal(data.collectors[0].illicit_username, 'Diamond Hands');
  assert.equal(data.collectors[1].claimed, false);
  assert.equal(data.collectors[1].username, 'Gold Steam');
  assert.equal(data.collectors[1].b1_count, 150);
  assert.equal(data.singles, 2);
  assert.equal(data.summary.singles, 2);
  assert.equal(data.summary.indexed, 5);
  assert.equal(data.summary.gold, 1);
  assert.equal(data.summary.diamond, 1);
  assert.equal(data.summary.total_b1, 1200 + 150 + 5 + 2);
  assert.equal(data.page.has_more, false);
});

test('an unavailable index falls back to the curated registry instead of failing', async () => {
  const context = serverContext({
    pool: { query: async () => ({ rows: [{ steam_inventory_id: registry[0].steamId, sort_order: 1 }] }) },
    loadB1IndexedOwnerRows: async () => { throw new Error('relation missing'); },
    console: { warn() {} }
  });
  const data = await context.loadB1CollectorsPublicPayload();
  assert.equal(data.collectors.length, 1);
  assert.equal(data.stale, true);
  assert.equal(data.singles, 0);
});

test('index query is read-only, needs no new schema and honours leaderboard opt-out and deletion', () => {
  const sql = extract(server, 'loadB1IndexedOwnerRows');
  assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE)\b/);
  assert.match(sql, /FROM b1_inventory_cache c/);
  assert.match(sql, /FROM players p/);
  assert.match(sql, /COALESCE\(p\.hide_from_leaderboard, false\) = false/);
  assert.match(sql, /p\.deleted_at IS NULL/);
  assert.match(sql, /latest\.account_id IS NULL OR p\.steam_id IS NOT NULL/);
  assert.match(sql, /NOT \(owner_rows\.steam_inventory_id = ANY\(\$1::text\[\]\)\)/);
  assert.match(sql, /latest\.b1_count >= 1/);
});

test('rows render gold and diamond banners and the closing singles line', () => {
  const container = { innerHTML: '', querySelector: () => null };
  const rows = [
    { steam_id: '1', claimed: false, steam_username: 'Diamond', steam_profile_url: 'https://s/1', b1_count: 1500, b1_tier: 'diamond', rank: 1 },
    { steam_id: '2', claimed: true, steam_username: 'Gold', steam_profile_url: 'https://s/2', b1_count: 101, b1_tier: 'gold', rank: 2 },
    { steam_id: '3', claimed: false, steam_username: 'Plain', steam_profile_url: 'https://s/3', b1_count: 2, b1_tier: 'standard', rank: 3 }
  ];
  const context = {
    b1CollectorsPage: { has_more: false },
    b1CollectorsSingles: 4,
    document: { getElementById: id => id === 'b1CollectorsList' ? container : null },
    updateB1CollectorSummary() {},
    b1CollectorFilteredRows: () => rows,
    b1CollectorHasCount: collector => collector.b1_count !== null && Number.isFinite(Number(collector.b1_count)),
    b1CollectorNameLinkHtml: collector => `<a>${collector.steam_username}</a>`,
    escapeHtml: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('"', '&quot;'),
    B1_COLLECTOR_AVATAR_FALLBACK: 'fallback.jpg'
  };
  context.b1CollectorFooterHtml = htmlHelper('b1CollectorFooterHtml', context);
  context.b1CollectorBindFooter = () => {};
  htmlHelper('renderB1Collectors', context)();
  const markup = container.innerHTML;
  assert.match(markup, /class="b1-collector-row b1-tier-diamond" data-b1-steam-id="1" data-b1-tier="diamond"/);
  assert.match(markup, /class="b1-collector-row b1-tier-gold" data-b1-steam-id="2" data-b1-tier="gold"/);
  assert.match(markup, /class="b1-collector-row" data-b1-steam-id="3">/);
  assert.match(markup, /<span class="b1-tier-pill diamond">Diamond<\/span>/);
  assert.match(markup, /<span class="b1-tier-pill gold">Gold<\/span>/);
  assert.match(markup, /class="b1-collector-singles" data-b1-singles="4">&amp; 4 singles in your area\.\.\.<\/div>$/);
});

test('singles line only appears once the last page is loaded', () => {
  const pending = htmlHelper('b1CollectorFooterHtml', { b1CollectorsPage: { has_more: true }, b1CollectorsSingles: 9 })();
  assert.match(pending, /data-b1-more/);
  assert.doesNotMatch(pending, /singles in your area/);
  const done = htmlHelper('b1CollectorFooterHtml', { b1CollectorsPage: { has_more: false }, b1CollectorsSingles: 0 })();
  assert.match(done, /&amp; 0 singles in your area\.\.\./);
});

test('tier banners animate and switch off under prefers-reduced-motion', () => {
  assert.match(html, /@keyframes b1GoldGlow/);
  assert.match(html, /@keyframes b1DiamondShimmer/);
  assert.match(html, /\.b1-collector-row\.b1-tier-gold \{[^}]*animation: b1GoldGlow/);
  assert.match(html, /\.b1-collector-row\.b1-tier-diamond \{[^}]*animation: b1DiamondShimmer/);
  const reduced = html.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\.b1-collector-row\.b1-tier-gold,[\s\S]*?\n    \}/);
  assert.ok(reduced, 'reduced-motion block for B1 tiers');
  assert.match(reduced[0], /animation: none !important/);
});
