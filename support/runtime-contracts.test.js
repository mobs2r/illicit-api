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
    loadB1CollectorSteamProfiles: async () => ({ profiles: new Map([[registry[1].steamId, { username: 'Unclaimed Steam User' }]]), stale: false }),
    queueB1CollectorRegistryRefresh() {},
    pool: { query: async (sql, args) => {
      queries.push({ sql, args });
      return { rows: [{ steam_inventory_id: registry[0].steamId, account_id: 'claimed-account', username: 'Club Name', sort_order: 1 },
        { steam_inventory_id: registry[1].steamId, sort_order: 2, cache_b1_count: 7, cache_b1_last_synced: new Date().toISOString() }] };
    } }
  });
  vm.runInContext(['b1CollectorPublicRow', 'b1CollectorsPublicSummary', 'loadB1CollectorsPublicPayload'].map(name => extract(server, name)).join('\n'), context);
  return { load: () => context.loadB1CollectorsPublicPayload(), queries };
}

test('collector payload includes unclaimed Steam profiles and cached counts without creating accounts', async () => {
  const h = collectors(true);
  const data = await h.load();
  assert.equal(data.collectors.length, 2);
  assert.equal(data.collectors[0].claimed, true);
  assert.equal(data.collectors[1].claimed, false);
  assert.equal(data.collectors[1].account_id, null);
  assert.equal(data.collectors[1].username, 'Unclaimed Steam User');
  assert.equal(data.collectors[1].b1_count, 7);
  assert.equal(data.collectors[1].steam_profile_url, 'https://steamcommunity.com/profiles/76561198000000002');
  assert.equal(data.summary.claimed, 1);
  assert.equal(h.queries.length, 1);
  assert.ok(h.queries[0].sql.includes('LEFT JOIN LATERAL'));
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
