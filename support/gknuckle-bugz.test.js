'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { BUGZ_CAP, boundedInteger, planBugzCashIn } = require('./gknuckle-bugz');

test('BUGZ cash-in stays under the three-digit cap', () => {
  assert.deepEqual(planBugzCashIn(200, 50), {
    before: 200,
    after: 250,
    deposited: 50,
    overflow: 0,
    coinsAwarded: 0
  });
});

test('BUGZ overflow converts one-for-one into COiNS', () => {
  assert.deepEqual(planBugzCashIn(990, 25), {
    before: 990,
    after: BUGZ_CAP,
    deposited: 9,
    overflow: 16,
    coinsAwarded: 16
  });
});

test('a full BUGZ bank converts the entire cash-in into COiNS', () => {
  assert.deepEqual(planBugzCashIn(BUGZ_CAP, BUGZ_CAP), {
    before: BUGZ_CAP,
    after: BUGZ_CAP,
    deposited: 0,
    overflow: BUGZ_CAP,
    coinsAwarded: BUGZ_CAP
  });
});

test('BUGZ values must be bounded whole numbers', () => {
  assert.throws(() => boundedInteger(-1), /whole number/);
  assert.throws(() => boundedInteger(1000), /whole number/);
  assert.throws(() => planBugzCashIn(0, 1.5), /whole number/);
});

test('gKnuckle wishes debit COiNS once per request and refund only pending wishes', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const migration = fs.readFileSync(path.join(__dirname, '..', 'supabase/migrations/20261010170000_gknuckle_wishes.sql'), 'utf8');
  const buy = server.slice(server.indexOf("app.post('/api/private/gknuckle/wishes', requireApiKey"), server.indexOf("app.post('/api/private/gknuckle/wishes/:wishId/redeem'"));
  assert.match(buy, /pg_advisory_xact_lock\(hashtextextended\(\$1, 0\)\)', \[requestId\]/);
  assert.match(buy, /SELECT \* FROM gknuckle_wishes WHERE request_id = \$1/);
  assert.match(buy, /gknuckleWallet\(client, steamId, \{ lock: true \}\)/);
  assert.ok(buy.indexOf('wallet.balance < cost') < buy.indexOf('UPDATE players SET balance = balance - $2'), 'balance is checked before the debit');
  assert.match(buy, /'gknuckle_wish'/);
  const cancel = server.slice(server.indexOf("app.post('/api/private/gknuckle/wishes/:wishId/cancel'"));
  assert.match(cancel, /FOR UPDATE/);
  assert.ok(cancel.indexOf("status !== 'pending'") < cancel.indexOf('balance = balance + $2'), 'only pending wishes are refunded');
  assert.match(migration, /request_id text NOT NULL UNIQUE/);
  assert.match(migration, /status IN \('pending', 'redeemed', 'cancelled'\)/);
  assert.match(server, /20261010170000_gknuckle_wishes\.sql/);
});

test('the MiLL grinds banked ROACHES into COiNS once per event and never below zero', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const migration = fs.readFileSync(path.join(__dirname, '..', 'supabase/migrations/20261010170000_gknuckle_wishes.sql'), 'utf8');
  const mill = server.slice(server.indexOf("app.post('/api/private/gknuckle/mill'"));
  assert.match(mill, /pg_advisory_xact_lock\(hashtextextended\(\$1, 0\)\)', \[eventId\]/);
  assert.ok(mill.indexOf('n > wallet.roaches[tier]') < mill.indexOf('UPDATE players SET'), 'every tier bank is checked before it is debited');
  assert.match(mill, /'mill', \$4/);
  assert.match(server, /silver: \{ column: 'gknuckle_roach_silver', coins: 5 \}/);
  assert.match(server, /gold: \{ column: 'gknuckle_roach_gold', coins: 3 \}/);
  assert.match(server, /normal: \{ column: 'gknuckle_bugz', coins: 0 \}/);
  assert.match(mill, /Plain roaches have no value at the MiLL/);
  assert.match(server, /xenium: \{ column: 'gknuckle_roach_xenium', coins: 20 \}/);
  assert.match(migration, /gknuckle_roach_gold integer NOT NULL DEFAULT 0 CHECK \(gknuckle_roach_gold BETWEEN 0 AND 999\)/);
  assert.match(mill, /'gknuckle_mill'/);
  assert.match(server, /\['item', 'perk', 'boost', 'curse'\]\.includes\(kind\)/);
  assert.match(migration, /CHECK \(kind IN \('cash_in', 'save', 'mill'\)\)/);
  assert.match(migration, /CHECK \(kind IN \('item', 'perk', 'boost', 'curse'\)\)/);
});
