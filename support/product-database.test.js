'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { claimProductDatabase } = require('./product-database');

function db(script) {
  const calls = [];
  return {
    calls,
    query: async (sql, args) => {
      calls.push({ sql, args });
      return script.shift()(sql, args);
    }
  };
}

const product = { id: 'vandambash' };

test('an empty migrated database is claimed for this product only', async () => {
  const client = db([
    () => ({ rows: [{ players: 'players', marker: null }] }),
    () => ({ rows: [{ n: 0 }] }),
    () => ({ rows: [] }),
    () => ({ rows: [] })
  ]);
  assert.deepEqual(await claimProductDatabase(client, product), { state: 'claimed' });
  assert.match(client.calls.at(-1).sql, /INSERT INTO product_installation/);
  assert.deepEqual(client.calls.at(-1).args, ['vandambash']);
});

test('a database that already has players and no marker is refused', async () => {
  const client = db([
    () => ({ rows: [{ players: 'players', marker: null }] }),
    () => ({ rows: [{ n: 4 }] })
  ]);
  await assert.rejects(claimProductDatabase(client, product), { code: 'FOREIGN_WORLD' });
  assert.equal(client.calls.some(call => /INSERT|CREATE TABLE/.test(call.sql)), false);
});

test('a marker for another product is refused and a matching marker is reused', async () => {
  const foreign = db([
    () => ({ rows: [{ players: 'players', marker: 'product_installation' }] }),
    () => ({ rows: [{ product_id: 'omerta' }] })
  ]);
  await assert.rejects(claimProductDatabase(foreign, product), { code: 'FOREIGN_WORLD' });
  const owned = db([
    () => ({ rows: [{ players: 'players', marker: 'product_installation' }] }),
    () => ({ rows: [{ product_id: 'vandambash' }] })
  ]);
  assert.deepEqual(await claimProductDatabase(owned, product), { state: 'ready' });
});

test('a database without the player schema is not claimed or modified', async () => {
  const client = db([() => ({ rows: [{ players: null, marker: null }] })]);
  assert.deepEqual(await claimProductDatabase(client, product), { state: 'unmigrated' });
  assert.equal(client.calls.length, 1);
});
