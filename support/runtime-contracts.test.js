'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function extract(source, name, indent = '') {
  const start = source.search(new RegExp(`^${indent}(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, name);
  const end = source.indexOf(`\n${indent}}`, start);
  assert.ok(end > start, name);
  return source.slice(start, end + indent.length + 2);
}

function collectors(connected) {
  const registry = [{ steamId: '76561198000000001', name: 'First' }, { steamId: '76561198000000002', name: 'Second' }];
  const queries = [];
  const context = vm.createContext({
    Date, B1_COLLECTORS: registry, B1_COLLECTOR_STEAM_IDS: registry.map(r => r.steamId),
    B1_COLLECTOR_COUNT_STALE_MS: 86400000, dbConnected: connected, b1CollectorRegistryRefresh: null,
    sanitizeProfileNameColor(value) {
      const match = String(value || '').trim().match(/^#?([0-9a-f]{6})$/i);
      return match ? `#${match[1].toUpperCase()}` : '';
    },
    sanitizeProfileNameFont(value) {
      const font = String(value || '').trim().replace(/\s+/g, ' ');
      return font.toLowerCase() === 'pixelify sans' ? 'Pixelify Sans' : '';
    },
    loadB1CollectorSteamProfiles: async () => ({ profiles: new Map([[registry[1].steamId, { username: 'Unclaimed Steam User' }]]), stale: false }),
    queueB1CollectorRegistryRefresh() {},
    B1_LEADERBOARD_MIN_LISTED: 2, B1_LEADERBOARD_GOLD_ABOVE: 100, B1_LEADERBOARD_DIAMOND_ABOVE: 1000,
    B1_LEADERBOARD_PAGE_DEFAULT: 100, B1_LEADERBOARD_PAGE_MAX: 250,
    loadB1IndexedOwnerRows: async () => [],
    loadB1IndexedSteamProfiles: async () => new Map(),
    console,
    pool: { query: async (sql, args) => {
      queries.push({ sql, args });
      return { rows: [{ steam_inventory_id: registry[0].steamId, account_id: 'claimed-account', username: 'Club Name', avatar: 'https://illicit.example/avatar.jpg', sort_order: 1,
        profile_name_color: ' aa00ff ', profile_name_font: '  pixelify   sans ' },
        { steam_inventory_id: registry[1].steamId, sort_order: 2, cache_b1_count: 7, cache_b1_last_synced: new Date().toISOString() }] };
    } }
  });
  vm.runInContext(['b1CollectorPublicRow', 'b1CollectorsPublicSummary', 'b1LeaderboardTier', 'buildB1LeaderboardPage', 'b1LeaderboardPayload', 'b1IndexedCollectorRow', 'loadB1CollectorsPublicPayload'].map(name => extract(server, name)).join('\n'), context);
  return { load: () => context.loadB1CollectorsPublicPayload(), queries };
}

test('collector payload includes unclaimed Steam profiles and cached counts without creating accounts', async () => {
  const h = collectors(true);
  const data = await h.load();
  assert.equal(data.collectors.length, 2);
  const byId = id => data.collectors.find(row => row.steam_id === id);
  const first = byId('76561198000000001');
  const second = byId('76561198000000002');
  assert.equal(first.claimed, true);
  assert.equal(first.avatar, null);
  assert.equal(Object.hasOwn(first, 'illicit_avatar'), false);
  assert.equal(first.profile_name_color, '#AA00FF');
  assert.equal(first.profile_name_font, 'Pixelify Sans');
  assert.equal(second.claimed, false);
  assert.equal(second.profile_name_color, '');
  assert.equal(second.profile_name_font, '');
  assert.equal(second.account_id, null);
  assert.equal(second.username, 'Unclaimed Steam User');
  assert.equal(second.b1_count, 7);
  assert.equal(second.steam_profile_url, 'https://steamcommunity.com/profiles/76561198000000002');
  assert.equal(data.summary.claimed, 1);
  assert.equal(h.queries.length, 1);
  assert.ok(h.queries[0].sql.includes('LEFT JOIN LATERAL'));
  assert.ok(h.queries[0].sql.includes("us.settings->>'profileNameColor'"));
  assert.ok(h.queries[0].sql.includes("us.settings->>'profileNameFont'"));
  assert.ok(h.queries[0].sql.includes('LEFT JOIN user_settings us'));
  assert.ok(!/INSERT|UPDATE|DELETE/.test(h.queries[0].sql));
});

test('database-offline collector fallback preserves the complete registry as unclaimed', async () => {
  const h = collectors(false);
  const data = await h.load();
  assert.equal(data.collectors.length, 2);
  assert.ok(data.collectors.every(row => row.claimed === false && row.account_id === null));
  assert.equal(data.collectors[1].username, 'Unclaimed Steam User');
  assert.equal(h.queries.length, 0);
});

test('dependency rendering deduplicates preserved links and removes adult links on mode exit', () => {
  let adult = false, markup = '';
  const container = {
    parentElement: { querySelectorAll: () => [{ href: 'https://example.com/' }] },
    querySelectorAll: selector => selector.includes('data-directory-generated') ? [{ remove() { markup = ''; } }] : [],
    insertAdjacentHTML(_position, value) { markup += value; }
  };
  const context = vm.createContext({
    URL, document: { getElementById: () => container }, canViewAdultContent: () => adult,
    DIRECTORY_DEPENDENCIES: [{ url: 'https://example.com/' }, { url: 'https://other.example/' }, { url: 'https://other.example/' }],
    RESTRICTED_DIRECTORY_DEPENDENCIES: [{ url: 'https://adult.example/', restricted: true }],
    escapeHtml: value => String(value), navigationVanityLabel: value => value, organizeNavigationDependencies() {}
  });
  vm.runInContext(['normalizedDirectoryUrl', 'renderExpandedDependencies'].map(name => extract(html, name, '    ')).join('\n'), context);
  context.renderExpandedDependencies();
  assert.equal((markup.match(/<a href=/g) || []).length, 1);
  assert.ok(!markup.includes('adult.example'));
  adult = true;
  context.renderExpandedDependencies();
  assert.equal((markup.match(/<a href=/g) || []).length, 2);
  assert.ok(markup.includes('data-adult-dependency'));
  adult = false;
  context.renderExpandedDependencies();
  assert.equal((markup.match(/<a href=/g) || []).length, 1);
  assert.ok(!markup.includes('adult.example'));
});
