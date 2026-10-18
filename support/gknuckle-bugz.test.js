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
  assert.match(fs.readFileSync(path.join(__dirname, 'schema-bootstrap.js'), 'utf8'), /20261010170000_gknuckle_wishes\.sql/);
});

test('the MiLL shows the bank as the fewest roaches and pays their value once', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = server.indexOf('const GKNUCKLE_ROACH_TIERS');
  const end = server.indexOf('async function gknuckleWallet(');
  const tiers = vm.runInNewContext(server.slice(start, end) + ';gknuckleRoachTiers');
  assert.deepEqual({ ...tiers(999) }, { xenium: 49, silver: 3, gold: 4, loose: 0 });
  assert.deepEqual({ ...tiers(0) }, { xenium: 0, silver: 0, gold: 0, loose: 0 });
  assert.deepEqual({ ...tiers(28) }, { xenium: 1, silver: 1, gold: 3, loose: 0 });
  const mill = server.slice(server.indexOf("app.post('/api/private/gknuckle/mill'"));
  assert.match(mill, /pg_advisory_xact_lock\(hashtextextended\(\$1, 0\)\)', \[eventId\]/);
  assert.ok(mill.indexOf('value > wallet.bugz') < mill.indexOf('gknuckle_bugz = gknuckle_bugz - $2'), 'the bank is checked before it is debited');
  assert.match(mill, /gknuckle_bugz = gknuckle_bugz - \$2, balance = balance \+ \$2/);
  assert.match(mill, /'gknuckle_mill'/);
  assert.match(server, /\['item', 'perk', 'boost', 'curse'\]\.includes\(kind\)/);
});

test('odds votes debit COiNS once per request and are summed over a rolling window', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const migration = fs.readFileSync(path.join(__dirname, '..', 'supabase/migrations/20261010170000_gknuckle_wishes.sql'), 'utf8');
  const vote = server.slice(server.indexOf("app.post('/api/private/gknuckle/odds/vote'"));
  assert.match(vote, /pg_advisory_xact_lock\(hashtextextended\(\$1, 0\)\)', \[requestId\]/);
  assert.ok(vote.indexOf('wallet.balance < coins') < vote.indexOf('balance = balance - $2'), 'the balance is checked before the debit');
  assert.match(vote, /'gknuckle_odds_vote'/);
  assert.match(server, /SUM\(direction \* coins\)::float AS net/);
  assert.match(server, /created_at > NOW\(\) - make_interval\(days => \$1\)/);
  assert.match(migration, /direction smallint NOT NULL CHECK \(direction IN \(-1, 1\)\)/);
});
