'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const dev = require('./codcity-developer');
const catalog = require('./codcity-items');
const owner = '76561199041513241', env = { CODCITY_DEVELOPER_ACCOUNT_IDS: owner };
test('only an explicitly configured immutable account gets developer access', () => {
  assert.equal(dev.developerAccount(owner, env), true);
  for (const id of ['mobs2r', '1', '', null, { name: 'mobs2r', is_admin: true }, owner + '0']) assert.equal(dev.developerAccount(id, env), false);
  assert.equal(dev.developerAccount(owner, {}), false);
});
test('complete developer locker is stable, account-bound and never mints economic items', () => {
  const rows = dev.developerRows(owner, catalog.DEVELOPER_ITEMS);
  assert.equal(rows.length, catalog.ITEMS.length + 1);
  assert.equal(new Set(rows.map(r => r.instance_id)).size, rows.length);
  for (const row of rows) {
    assert.match(row.instance_id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(row.tradable, false); assert.equal(row.marketable, false); assert.equal(row.salvageable, false);
    assert.equal(dev.developerItem(owner, row.instance_id, catalog.DEVELOPER_ITEMS).id, row.item_id);
    assert.equal(dev.developerItem('someone-else', row.instance_id, catalog.DEVELOPER_ITEMS), null);
  }
  assert.equal(catalog.ITEMS.includes(catalog.DEVELOPER_CAPE), false);
  assert.equal(catalog.getItem(catalog.DEVELOPER_CAPE.id), catalog.DEVELOPER_CAPE);
  assert.equal(catalog.shopRotation().items.some(i => i.item_id === catalog.DEVELOPER_CAPE.id), false);
  assert.equal(dev.developerGrant(true, 100).expiresAt, 60100);
  assert.equal(dev.developerGrant(false, 100).expiresAt, 0);
});
test('actual locker queries revoke virtual items and equipped developer capes when disabled or banned', async () => {
  const source = fs.readFileSync(require.resolve('../server'), 'utf8');
  let active = true, allowed = true;
  const cape = catalog.DEVELOPER_CAPE, instance = dev.developerInstance(owner, cape.id);
  const db = { query: async sql => ({ rows: sql.startsWith('SELECT 1 FROM players') ? active ? [{}] : []
    : sql.startsWith('SELECT slot, item_id, instance_id') ? [{ slot: 'cape', item_id: cape.id, instance_id: instance }, { slot: 'character', item_id: cape.id, instance_id: instance }]
    : [] }) };
  const context = vm.createContext({ pool: db, codcityItems: catalog, accessRole: async () => null, codcityDeveloper: { ...dev, developerAccount: id => allowed && dev.developerAccount(id, env) } });
  vm.runInContext(source.slice(source.indexOf('async function codcityDeveloperEnabled('), source.indexOf('function codcityLockerItem(')), context);
  assert.equal((await context.codcityItemRowsQuery(db, owner)).rows.length, catalog.DEVELOPER_ITEMS.length);
  assert.equal((await context.codcityLoadoutRowsQuery(db, owner)).rows.length, 1);
  active = false;
  assert.equal((await context.codcityItemRowsQuery(db, owner)).rows.length, 0);
  assert.equal((await context.codcityLoadoutRowsQuery(db, owner)).rows.length, 0);
  active = true; allowed = false;
  assert.equal((await context.codcityItemRowsQuery(db, owner)).rows.length, 0);
  assert.match(source, /app\.get\('\/api\/integrations\/codcity\/developer\/:linkId', requireCodcityKey/);
  const ownerContext = vm.createContext({ pool: db, codcityItems: catalog, accessRole: async () => 'owner', codcityDeveloper: dev });
  vm.runInContext(source.slice(source.indexOf('async function codcityDeveloperEnabled('), source.indexOf('function codcityLockerItem(')), ownerContext);
  active = true;
  assert.equal(await ownerContext.codcityDeveloperEnabled('76561198000000099', db), true);
  active = false;
  assert.equal(await ownerContext.codcityDeveloperEnabled(owner, db), false);
});
test('actual equip handler accepts only authorized, account-bound instances in the right slot', async () => {
  const source = fs.readFileSync(require.resolve('../server'), 'utf8');
  const writes = []; let enabled = true;
  const context = vm.createContext({ codcityItems: catalog, codcityDeveloper: dev,
    setNoStore() {}, cleanAuctionId: value => /^[0-9a-f-]{36}$/.test(value) ? value : null,
    ensureAuthSchemaReady: async () => {}, codcityDeveloperEnabled: async id => enabled && id === owner,
    pool: { query: async (sql, args) => { if (sql.includes('INSERT INTO codcity_loadout')) writes.push(args); return { rows: [] }; } },
    clearPublicProfileCache() {}, loadCodcityLocker: async () => ({}), logEndpointError() {} });
  vm.runInContext(source.slice(source.indexOf('async function equipCodcityItem('), source.indexOf("app.post('/api/me/codcity/equip'")), context);
  const instance = dev.developerInstance(owner, catalog.DEVELOPER_CAPE.id);
  async function equip(id, slot = 'cape') {
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await context.equipCodcityItem({ steamId: id, body: { slot, instance_id: instance } }, res); return res;
  }
  assert.equal((await equip(owner)).code, 200); assert.equal(writes.length, 1);
  assert.equal(writes[0][2], catalog.DEVELOPER_CAPE.id);
  assert.equal((await equip(owner, 'character')).code, 400);
  assert.equal((await equip('attacker')).code, 404);
  enabled = false; assert.equal((await equip(owner)).code, 404);
  assert.equal(writes.length, 1);
});
