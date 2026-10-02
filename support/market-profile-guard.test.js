'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('Atlantis does not request or expose cached Omerta market listings', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const start = source.indexOf('    async function refreshServerAuction(');
  const end = source.indexOf('    let selectedAuctionItem', start);
  const context = vm.createContext({ IS_ATLANTIS: true, fetch: () => { throw new Error('Unexpected network request'); }, serverAuctionCache: { listings: [{ id: 'old-omerta-listing' }] } });
  vm.runInContext(source.slice(start, end), context);
  const result = await context.refreshServerAuction();
  assert.equal(JSON.stringify(result), JSON.stringify({ listings: [], orders: [], hasMore: false }));
});
