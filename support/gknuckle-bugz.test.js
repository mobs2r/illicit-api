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
