'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dailyQuote, CATALOG } = require('../economy');
test('first claim is fixed at 100 coins', () => {
  assert.deepEqual(dailyQuote(null, 0, new Date('2026-09-09T23:59:59Z')), { available:true, day:'2026-09-09', streak:1, streakBonusBps:0, coins:100 });
});
test('same UTC day and future claims cannot pay twice', () => {
  for (const day of ['2026-09-09','2026-09-10']) assert.equal(dailyQuote(day, 4, new Date('2026-09-09')).available, false);
});
test('consecutive UTC days increase the streak at midnight', () => {
  const quote = dailyQuote('2026-09-09', 1, new Date('2026-09-10T00:00:00Z'));
  assert.equal(quote.streak, 2); assert.equal(quote.coins,101);
});
test('missed days reset the streak without changing a balance', () => {
  const quote = dailyQuote('2026-09-07', 25, new Date('2026-09-09'));
  assert.equal(quote.streak,1); assert.equal(quote.coins,100);
});
test('streak continues beyond the proposed 30 percent bonus ceiling', () => {
  const quote = dailyQuote('2026-09-08', 400, new Date('2026-09-09'));
  assert.equal(quote.streak,401); assert.equal(quote.coins,130);
});
test('leap day and year boundaries work', () => {
  for (const [previous,current] of [['2028-02-29','2028-03-01'],['2026-12-31','2027-01-01']]) assert.equal(dailyQuote(previous, 1, new Date(current)).streak,2);
  assert.throws(()=>dailyQuote(null,0,new Date('invalid')));
});
test('catalog has immutable unique items with positive fixed prices', () => {
  assert.equal(new Set(CATALOG.map(item=>item.id)).size,CATALOG.length);
  for (const item of CATALOG) { assert.ok(Object.isFrozen(item)); assert.ok(Number.isSafeInteger(item.price) && item.price>0); }
});
