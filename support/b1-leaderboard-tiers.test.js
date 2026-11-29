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

const SERVER_FUNCTIONS = [
  'b1CollectorPublicRow', 'b1CollectorsPublicSummary', 'b1LeaderboardTier', 'buildB1LeaderboardPage', 'b1LeaderboardPayload', 'b1IndexedCollectorRow',
  'chasterstrikeLeaderboardExcludedSteamIds', 'b1PublicAvatar', 'b1PublicDisplayName', 'b1PublicCollector', 'b1AssertPublicJson', 'partitionB1Owners',
  'emptyB1LeaderboardSnapshot', 'pageCachedB1Leaderboard', 'loadCachedB1Leaderboard', 'b1ChasterstrikeMemberExists', 'buildB1LeaderboardSnapshot', 'loadB1CollectorsPublicPayload'
];
const registry = [{ steamId: '76561198000000001', name: 'Curated', avatar: 'https://avatars.fastly.steamstatic.com/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa_full.jpg' }];

function serverContext(overrides = {}) {
  const context = vm.createContext({
    Date, Number, Math, String, Map, Set, console, JSON, process: { env: {} },
    B1_COLLECTORS: registry, B1_COLLECTOR_STEAM_IDS: registry.map(row => row.steamId),
    B1_COLLECTOR_COUNT_STALE_MS: 86400000, b1CollectorRegistryRefresh: null, dbConnected: true,
    B1_LEADERBOARD_MIN_LISTED: 2, B1_LEADERBOARD_GOLD_ABOVE: 100, B1_LEADERBOARD_DIAMOND_ABOVE: 1000,
    B1_LEADERBOARD_PAGE_DEFAULT: 100, B1_LEADERBOARD_PAGE_MAX: 250,
    B1_LEADERBOARD_CACHE_MS: 8 * 60 * 1000,
    b1LeaderboardCache: { snapshot: null, expiresAt: 0 },
    b1LeaderboardFlight: null,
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

test('public payload names only opted-in Chaster-Strike users and aggregates everyone else', async () => {
  const now = new Date().toISOString();
  const indexed = [
    { steam_inventory_id: '76561198000000010', indexed_b1_count: 1200, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success', account_id: 'acct-10', username: 'Diamond Hands', b1_leaderboard_opt_in: true, chasterstrike_member: true },
    { steam_inventory_id: '76561198000000011', indexed_b1_count: 150, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success', username: 'Hidden Gold' },
    { steam_inventory_id: '76561198000000012', indexed_b1_count: 1, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success', username: 'Single One' },
    { steam_inventory_id: '76561198000000013', indexed_b1_count: 1, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success', username: 'Single Two' },
    { steam_inventory_id: '76561198000000014', indexed_b1_count: 80, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success', account_id: 'acct-14', username: 'Opted Out', hide_from_leaderboard: true, b1_leaderboard_opt_in: true, chasterstrike_member: true }
  ];
  const context = serverContext({
    pool: { query: async () => ({ rows: [{ steam_inventory_id: registry[0].steamId, sort_order: 1, cache_b1_count: 5, cache_b1_last_synced: now, username: 'Curated Secret' }] }) },
    loadB1IndexedOwnerRows: async () => indexed
  });
  const data = await context.loadB1CollectorsPublicPayload({ limit: 100, offset: 0 });
  const json = JSON.stringify(data);
  assert.deepEqual(plain(data.collectors.map(row => [row.display_name, row.b1_tier, row.rank, row.b1_count])), [
    ['Diamond Hands', 'diamond', 1, 1200]
  ]);
  assert.equal(data.collectors[0].steam_id, undefined);
  assert.equal(data.collectors[0].steam_profile_url, undefined);
  assert.equal(data.singles, 2);
  assert.equal(data.other_owners, 2);
  assert.equal(data.summary.other_owners, 2);
  assert.equal(data.summary.indexed, 1 + 2 + 2);
  assert.equal(data.summary.gold, 0);
  assert.equal(data.summary.diamond, 1);
  assert.equal(data.summary.total_b1, 1200 + 150 + 5 + 2);
  assert.doesNotMatch(json, /7656119\d{10}/);
  assert.doesNotMatch(json, /steamcommunity\.com/i);
  assert.doesNotMatch(json, /Hidden Gold|Curated Secret|Opted Out|Single One/);
});

test('exclude list drops the owner from names and anonymous aggregates', async () => {
  const now = new Date().toISOString();
  const excluded = '76561198000000077';
  const context = serverContext({
    process: { env: { CHASTERSTRIKE_LEADERBOARD_EXCLUDE_STEAMIDS: `${excluded}, not-a-steamid` } },
    loadB1IndexedOwnerRows: async () => [
      { steam_inventory_id: excluded, indexed_b1_count: 4000, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success', account_id: 'owner', username: 'Site Owner', b1_leaderboard_opt_in: true, chasterstrike_member: true },
      { steam_inventory_id: '76561198000000078', indexed_b1_count: 12, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success', account_id: 'member', username: 'Listed Fan', b1_leaderboard_opt_in: true, chasterstrike_member: true }
    ]
  });
  const data = await context.loadB1CollectorsPublicPayload();
  const json = JSON.stringify(data);
  assert.deepEqual(plain(data.collectors.map(row => row.display_name)), ['Listed Fan']);
  assert.equal(data.other_owners, 0);
  assert.equal(data.singles, 0);
  assert.doesNotMatch(json, /76561198000000077|Site Owner|steamcommunity/i);
});

test('a cache hit does not query the database or Steam again', async () => {
  const now = new Date().toISOString();
  let queries = 0;
  let steamLookups = 0;
  const context = serverContext({
    pool: { query: async () => { queries += 1; return { rows: [] }; } },
    loadB1IndexedOwnerRows: async () => {
      queries += 1;
      return [{ steam_inventory_id: '76561198000000021', indexed_b1_count: 9, indexed_b1_last_synced: now, indexed_b1_sync_status: 'success', account_id: 'acct', b1_leaderboard_opt_in: true, chasterstrike_member: true }];
    },
    loadB1IndexedSteamProfiles: async () => { steamLookups += 1; return new Map([['76561198000000021', { username: 'Cached Name', avatar: 'https://avatars.fastly.steamstatic.com/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb_full.jpg' }]]); }
  });
  const first = await context.loadB1CollectorsPublicPayload();
  const second = await context.loadB1CollectorsPublicPayload();
  assert.equal(first.collectors[0].display_name, 'Cached Name');
  assert.equal(second.collectors[0].display_name, 'Cached Name');
  assert.equal(queries, 2);
  assert.equal(steamLookups, 1);
  assert.doesNotMatch(JSON.stringify(second), /76561198000000021|steamcommunity/i);
});

test('concurrent anonymous requests share one leaderboard rebuild', async () => {
  let queries = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const context = serverContext({
    pool: { query: async () => { queries += 1; await gate; return { rows: [] }; } },
    loadB1IndexedOwnerRows: async () => { queries += 1; return []; }
  });
  const first = context.loadB1CollectorsPublicPayload();
  const second = context.loadB1CollectorsPublicPayload();
  release();
  const [left, right] = await Promise.all([first, second]);
  assert.equal(queries, 2);
  assert.equal(left.collectors.length, 0);
  assert.equal(right.other_owners, 0);
});

test('an unavailable index does not name the curated registry', async () => {
  const context = serverContext({
    pool: { query: async () => ({ rows: [{ steam_inventory_id: registry[0].steamId, sort_order: 1, cache_b1_count: 9, cache_b1_last_synced: new Date().toISOString(), username: 'Curated' }] }) },
    loadB1IndexedOwnerRows: async () => { throw new Error('relation missing'); },
    console: { warn() {} }
  });
  const data = await context.loadB1CollectorsPublicPayload();
  assert.equal(data.collectors.length, 0);
  assert.equal(data.other_owners, 1);
  assert.equal(data.stale, true);
  assert.equal(data.singles, 0);
  assert.doesNotMatch(JSON.stringify(data), /7656119\d{10}|steamcommunity|Curated/);
});

test('an opted-in member with a linked Steam account is named and a non-member is not', async () => {
  const now = new Date().toISOString();
  const linkedSteam = '76561198000000031';
  const { b1ChasterstrikeMemberExists: memberSqlFor } = serverContext();
  const memberSql = memberSqlFor('latest.steam_inventory_id');
  const curatedMemberSql = memberSqlFor('collector_ids.steam_inventory_id');
  for (const sql of [memberSql, curatedMemberSql]) {
    assert.match(sql, /sc\.steam_id = (?:latest|collector_ids)\.steam_inventory_id/);
    assert.match(sql, /si\.steam_id = (?:latest|collector_ids)\.steam_inventory_id/);
    assert.match(sql, /es\.chaster_user_id IN \([\s\S]*chasterstrike_steam_identities ident[\s\S]*ident\.steam_id = (?:latest|collector_ids)\.steam_inventory_id/);
    assert.match(sql, /sc\.account_id IN \([\s\S]*chasterstrike_principals linked/);
    assert.match(sql, /es\.account_id IN \([\s\S]*chasterstrike_principals linked/);
    assert.match(sql, /ai\.provider = 'steam'[\s\S]*ai\.provider_user_id = (?:latest|collector_ids)\.steam_inventory_id/);
    assert.match(sql, /si\.steam_id IN \([\s\S]*ai\.account_id = p\.steam_id/);
    assert.match(sql, /cp\.omerta_account_id = p\.steam_id/);
    assert.doesNotMatch(sql, /sc\.account_id = p\.steam_id/);
    assert.doesNotMatch(sql, /es\.account_id = p\.steam_id/);
    assert.doesNotMatch(sql, /si\.steam_id = p\.steam_id/);
    assert.doesNotMatch(sql, /(?:chaster_user_id|omerta_account_id|account_id) = (?:latest|collector_ids)\.steam_inventory_id/);
    assert.doesNotMatch(sql, /chaster_user_id = p\.steam_id/);
  }
  assert.match(extract(server, 'loadB1IndexedOwnerRows'), /b1ChasterstrikeMemberExists\('latest\.steam_inventory_id'\)/);
  assert.match(extract(server, 'buildB1LeaderboardSnapshot'), /b1ChasterstrikeMemberExists\('collector_ids\.steam_inventory_id'\)/);
  const linksLikeWithLike = curatedMemberSql.includes('sc.steam_id = collector_ids.steam_inventory_id')
    && curatedMemberSql.includes('es.chaster_user_id IN')
    && !/sc\.account_id = p\.steam_id/.test(curatedMemberSql)
    && !/es\.account_id = p\.steam_id/.test(curatedMemberSql);
  const context = serverContext({
    pool: { query: async () => ({ rows: [{
      steam_inventory_id: linkedSteam,
      sort_order: 1,
      account_id: 'chaster:linked-user',
      username: 'Linked Member',
      b1_leaderboard_opt_in: true,
      chasterstrike_member: linksLikeWithLike,
      cache_b1_count: 12,
      cache_b1_last_synced: now,
      cache_b1_sync_status: 'success'
    }] }) },
    loadB1IndexedOwnerRows: async () => [{
      steam_inventory_id: '76561198000000032',
      indexed_b1_count: 40,
      indexed_b1_last_synced: now,
      indexed_b1_sync_status: 'success',
      account_id: 'local-stranger',
      username: 'Not A Member',
      b1_leaderboard_opt_in: true,
      chasterstrike_member: false
    }]
  });
  const data = await context.loadB1CollectorsPublicPayload();
  const json = JSON.stringify(data);
  assert.deepEqual(plain(data.collectors.map(row => row.display_name)), ['Linked Member']);
  assert.equal(data.collectors[0].steam_id, undefined);
  assert.equal(data.other_owners, 1);
  assert.equal(data.singles, 0);
  assert.doesNotMatch(json, /7656119\d{10}|steamcommunity|chaster:linked-user|Not A Member/i);
});

test('index query is read-only, reuses settings json, and honours opt-out, opt-in, and the exclude list', () => {
  const sql = extract(server, 'loadB1IndexedOwnerRows');
  const env = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');
  assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE)\b/);
  assert.match(sql, /FROM b1_inventory_cache c/);
  assert.match(sql, /FROM players p/);
  assert.match(sql, /COALESCE\(p\.hide_from_leaderboard, false\) = false/);
  assert.match(sql, /p\.deleted_at IS NULL/);
  assert.match(sql, /latest\.account_id IS NULL OR p\.steam_id IS NOT NULL/);
  assert.match(sql, /NOT \(owner_rows\.steam_inventory_id = ANY\(\$1::text\[\]\)\)/);
  assert.match(sql, /NOT \(latest\.steam_inventory_id = ANY\(\$2::text\[\]\)\)/);
  assert.match(sql, /latest\.b1_count >= 1/);
  assert.match(sql, /b1LeaderboardVisible/);
  assert.match(sql, /b1ChasterstrikeMemberExists\('latest\.steam_inventory_id'\)/);
  assert.match(extract(server, 'b1ChasterstrikeMemberExists'), /chasterstrike_principals/);
  assert.match(sql, /user_settings/);
  assert.doesNotMatch(sql, /ADD COLUMN|CREATE TABLE/);
  assert.match(server, /CHASTERSTRIKE_LEADERBOARD_EXCLUDE_STEAMIDS/);
  assert.match(env, /CHASTERSTRIKE_LEADERBOARD_EXCLUDE_STEAMIDS=/);
  assert.match(env, /Alyx's SteamID/);
  assert.doesNotMatch(server, /CHASTERSTRIKE_LEADERBOARD_EXCLUDE_STEAMIDS\s*=\s*['"]7656119/);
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
  assert.match(markup, /class="b1-collector-row b1-tier-diamond" data-b1-rank="1" data-b1-tier="diamond"/);
  assert.match(markup, /class="b1-collector-row b1-tier-gold" data-b1-rank="2" data-b1-tier="gold"/);
  assert.match(markup, /class="b1-collector-row" data-b1-rank="3">/);
  assert.doesNotMatch(markup, /data-b1-steam-id|steamcommunity\.com|7656119/);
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

test('rendered ?b1 HTML shows display names only', () => {
  const container = { innerHTML: '', querySelector() { return null; } };
  const steamId = '76561198000000042';
  const escapeHtml = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const context = {
    b1CollectorsPage: { has_more: false },
    b1CollectorsSingles: 1,
    b1CollectorsOtherOwners: 3,
    document: { getElementById: id => id === 'b1CollectorsList' ? container : null },
    updateB1CollectorSummary() {},
    b1CollectorFilteredRows: () => [{
      steam_id: steamId,
      steam_profile_url: `https://steamcommunity.com/profiles/${steamId}`,
      account_id: steamId,
      display_name: 'Visible Fan',
      avatar: `https://steamcommunity.com/profiles/${steamId}`,
      b1_count: 12,
      b1_tier: 'standard',
      rank: 1
    }],
    b1CollectorHasCount: collector => collector.b1_count !== null && Number.isFinite(Number(collector.b1_count)),
    escapeHtml,
    styledProfileNameHtml: name => escapeHtml(name),
    B1_COLLECTOR_AVATAR_FALLBACK: 'https://avatars.fastly.steamstatic.com/fef49e7fa7e1997310d705b2a6158ff8dc1cdfeb_full.jpg'
  };
  context.b1CollectorNameLinkHtml = htmlHelper('b1CollectorNameLinkHtml', context);
  context.b1CollectorFooterHtml = htmlHelper('b1CollectorFooterHtml', context);
  context.b1CollectorBindFooter = () => {};
  htmlHelper('renderB1Collectors', context)();
  const markup = container.innerHTML;
  assert.match(markup, /Visible Fan/);
  assert.match(markup, /3 other owners/);
  assert.doesNotMatch(markup, /7656119\d{10}/);
  assert.doesNotMatch(markup, /steamcommunity\.com/i);
  assert.doesNotMatch(markup, /<a\b|href=/i);
});

test('Steam display-name lookups are batched, cached, and rate limited', async () => {
  let calls = 0;
  const ids = ['76561198000000031', '76561198000000032'];
  const context = vm.createContext({
    Date, Map, console,
    b1IndexedProfileCache: new Map(),
    b1IndexedSteamLookupFlight: null,
    b1IndexedSteamLookupNotBefore: 0,
    B1_STEAM_LOOKUP_MIN_INTERVAL_MS: 60000,
    B1_INDEXED_PROFILE_CACHE_MS: 600000,
    fetchSteamProfileSummaries: async steamIds => {
      calls += 1;
      assert.equal(JSON.stringify(steamIds), JSON.stringify(ids));
      return new Map(steamIds.map(id => [id, { username: 'Persona' }]));
    }
  });
  vm.runInContext(extract(server, 'loadB1IndexedSteamProfiles'), context);
  const first = await context.loadB1IndexedSteamProfiles(ids);
  const second = await context.loadB1IndexedSteamProfiles(ids);
  const third = await context.loadB1IndexedSteamProfiles(['76561198000000033']);
  assert.equal(calls, 1);
  assert.equal(first.size, 2);
  assert.equal(second.size, 2);
  assert.equal(third.size, 0);
});

test('a finished inventory scan does not keep the cached board refreshing', () => {
  const context = serverContext();
  const snapshot = context.emptyB1LeaderboardSnapshot({
    refreshing: true,
    otherOwners: 7,
    singles: 0,
    anonymousB1: 4397,
    summary: {
      registered: 0, steam_profiles_loaded: 0, claimed: 0, counted: 0, total_b1: 4397,
      last_b1_sync: null, steam_profiles_refreshed_at: null, steam_profiles_stale: false,
      indexed: 7, singles: 0, other_owners: 7, gold: 0, diamond: 0,
      thresholds: { listed_min: 2, gold_above: 100, diamond_above: 1000 }
    }
  });
  assert.equal(context.pageCachedB1Leaderboard(snapshot).refreshing, false);
  context.b1CollectorRegistryRefresh = Promise.resolve({ counts: {}, errors: {} });
  assert.equal(context.pageCachedB1Leaderboard(snapshot).refreshing, true);
  context.b1CollectorRegistryRefresh = null;
  assert.equal(context.pageCachedB1Leaderboard(snapshot).refreshing, false);
});

test('the live anonymous ?b1 payload shows owner totals instead of a filter miss', () => {
  const nodes = {};
  const make = () => ({ textContent: '', innerHTML: '', value: '', querySelector() { return null; } });
  for (const id of ['b1CollectorsList', 'b1CollectorSearch', 'b1CollectorScope', 'b1CollectorSort', 'b1RegisteredCount', 'b1ClaimedCount', 'b1RegistryTotal']) nodes[id] = make();
  nodes.b1CollectorScope.value = 'all';
  nodes.b1CollectorSort.value = 'count';
  const context = {
    b1CollectorsData: [],
    b1CollectorsSummary: {},
    b1CollectorsSingles: 0,
    b1CollectorsOtherOwners: 0,
    b1CollectorsPage: { has_more: false, next_offset: null },
    document: { getElementById: id => nodes[id] || null },
    Number, Math, String
  };
  const payload = {
    collectors: [],
    summary: {
      registered: 0, steam_profiles_loaded: 0, claimed: 0, counted: 0, total_b1: 4397,
      indexed: 7, singles: 0, other_owners: 7, gold: 0, diamond: 0
    },
    singles: 0,
    other_owners: 7,
    page: { offset: 0, limit: 100, total: 0, has_more: false, next_offset: null },
    stale: false,
    refreshing: true
  };
  context.b1CollectorHasCount = collector => collector.b1_count !== null && collector.b1_count !== undefined && Number.isFinite(Number(collector.b1_count));
  htmlHelper('b1CollectorApplyPayload', context)(payload);
  context.updateB1CollectorSummary = htmlHelper('updateB1CollectorSummary', context);
  context.b1CollectorFilteredRows = htmlHelper('b1CollectorFilteredRows', context);
  context.b1CollectorFooterHtml = htmlHelper('b1CollectorFooterHtml', context);
  context.b1CollectorBindFooter = () => {};
  htmlHelper('renderB1Collectors', context)();
  assert.equal(nodes.b1RegisteredCount.textContent, '7');
  assert.equal(nodes.b1ClaimedCount.textContent, '7');
  assert.match(nodes.b1RegistryTotal.textContent, /4[,.]?397/);
  assert.match(nodes.b1CollectorsList.innerHTML, /No public names yet\./);
  assert.match(nodes.b1CollectorsList.innerHTML, /7 other owners/);
  assert.match(nodes.b1CollectorsList.innerHTML, /&amp; 0 singles in your area\.\.\./);
  assert.doesNotMatch(nodes.b1CollectorsList.innerHTML, /match these filters/);
  nodes.b1CollectorSearch.value = 'nobody';
  htmlHelper('renderB1Collectors', context)();
  assert.match(nodes.b1CollectorsList.innerHTML, /No collectors match these filters\./);
});

test('a background poll keeps a settled anonymous board on screen', async () => {
  const container = { innerHTML: '<div class="b1-collector-empty">No public names yet.</div>', querySelector() { return null; } };
  const seen = [];
  const context = {
    b1CollectorsRequest: null,
    b1CollectorsData: [],
    b1CollectorsPage: { next_offset: null },
    b1CollectorsSummary: {},
    b1CollectorsSingles: 0,
    b1CollectorsOtherOwners: 7,
    B1_COLLECTORS_PAGE_SIZE: 100,
    API_BASE: '',
    Math, Number, String,
    document: { getElementById: () => container },
    fetch: async () => ({
      ok: true,
      json: async () => ({ collectors: [], summary: { indexed: 7, singles: 0, other_owners: 7, total_b1: 4397, registered: 0 }, singles: 0, other_owners: 7, page: { has_more: false }, refreshing: false })
    }),
    b1CollectorApplyPayload() {},
    renderB1Collectors() { seen.push(container.innerHTML); },
    scheduleB1CollectorPoll() {}
  };
  await htmlHelper('loadB1Collectors', context)({ poll: true });
  assert.equal(seen.length, 1);
  assert.match(container.innerHTML, /No public names yet/);
  assert.doesNotMatch(seen.join('\n'), /Loading B1 leaderboard/);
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
