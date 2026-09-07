'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function source(name) {
  const start = html.search(new RegExp(`    (?:async )?function ${name}\\(`));
  assert.notEqual(start, -1, `Missing ${name}`);
  const rest = html.slice(start + 1);
  const end = rest.search(/\n    (?:async )?function /);
  return html.slice(start, start + 1 + end);
}

test('two rotation cards for one item use their own quantities', () => {
  const bought = [];
  const context = vm.createContext({ updateShopCardPurchase() {}, buyMarketItem: (id, qty) => bought.push([id, qty]) });
  vm.runInContext(source('buyShopCardItem'), context);
  const button = quantity => ({
    disabled: false,
    dataset: { buyItem: 'crabBall' },
    closest: () => ({ querySelector: () => ({ value: String(quantity) }) })
  });
  context.buyShopCardItem(button(2));
  context.buyShopCardItem(button(7));
  assert.deepEqual(bought, [['crabBall', 2], ['crabBall', 7]]);
});

function purchaseContext(fetch) {
  const context = vm.createContext({
    shopPurchasePending: null,
    requireSignedIn: () => true,
    getCatalogItem: id => ({ id, name: 'Crab Ball', price: 10 }),
    accountBalanceSnapshot: () => 500,
    hasSpendableBalance: () => true,
    currentUser: { id: 'test', balance: 500 },
    ECONOMY_MIN_AMOUNT: 0.1,
    API_BASE: 'https://api.example.test',
    getSessionToken: () => 'test-session',
    fetch,
    refreshShopPurchaseState() {},
    setPachinkoBalance() {},
    refreshServerInventory: async () => {},
    showToast() {},
    updateStatusBar() {},
    renderEconomyDesk() {},
    renderInventory() {},
    renderAuction() {},
    qualityParts: () => ({ base: 'standard', haunted: false }),
    confettiBurst() {}
  });
  vm.runInContext(source('buyMarketItem'), context);
  return context;
}

test('pending purchase prevents repeat and concurrent submissions, then unlocks', async () => {
  let resolve;
  let requests = 0;
  const response = new Promise(done => { resolve = done; });
  const context = purchaseContext(() => { requests++; return response; });
  const first = context.buyMarketItem('crabBall', 2);
  await context.buyMarketItem('crabBall', 2);
  await context.buyMarketItem('otherBall', 1);
  assert.equal(requests, 1);
  assert.equal(context.shopPurchasePending, 'crabBall');
  resolve({ ok: true, json: async () => ({ new_balance: 480 }) });
  await first;
  assert.equal(context.shopPurchasePending, null);
  assert.equal(context.currentUser.balance, 480);
});

test('failure releases pending state and permits a deliberate retry', async () => {
  let requests = 0;
  const context = purchaseContext(async () => { requests++; throw new Error('Connection failed'); });
  await context.buyMarketItem('crabBall');
  assert.equal(context.shopPurchasePending, null);
  await context.buyMarketItem('crabBall');
  assert.equal(requests, 2);
});

test('unknown catalog fallback cannot buy a different item', async () => {
  let requests = 0;
  const context = purchaseContext(async () => { requests++; });
  context.getCatalogItem = () => ({ id: 'defaultBall', price: 10 });
  await context.buyMarketItem('missingBall');
  assert.equal(requests, 0);
});

test('purchase controls recheck the wallet, show pending state, and bound quantity', () => {
  const element = (extra = {}) => ({
    dataset: {}, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
    ...extra
  });
  const input = element({ value: '3' });
  const button = element({ dataset: { buyItem: 'nebula', shopBuyText: 'Buy' } });
  const total = element();
  const unit = element({ classList: { toggle() {} } });
  const minus = element({ dataset: { shopQuantityStep: '-1' } });
  const plus = element({ dataset: { shopQuantityStep: '1' } });
  const children = { '[data-buy-quantity]': input, '[data-buy-item]': button, '[data-shop-total]': total, '[data-shop-unit]': unit };
  const card = element({
    dataset: { marketItem: 'nebula', shopPrice: '50', shopLocked: 'false' },
    querySelector: selector => children[selector],
    querySelectorAll: () => [minus, plus]
  });
  button.closest = () => card;
  const purchases = [];
  const context = vm.createContext({ currentUser: { balance: 151 }, shopPurchasePending: null, ECONOMY_MIN_AMOUNT: 0.1 });
  context.accountBalanceSnapshot = () => context.currentUser.balance;
  context.hasSpendableBalance = amount => context.currentUser.balance - amount >= 0.1;
  context.buyMarketItem = (id, quantity) => purchases.push({ id, quantity });
  vm.runInContext(source('updateShopCardPurchase') + source('buyShopCardItem'), context);
  context.buyShopCardItem(button);
  assert.deepEqual(purchases, [{ id: 'nebula', quantity: 3 }]);
  assert.equal(total.textContent, '150 CC');
  context.currentUser.balance = 100;
  context.buyShopCardItem(button);
  assert.equal(purchases.length, 1);
  assert.equal(button.disabled, true);
  assert.match(button.title, /more CC/);
  assert.equal(card.dataset.shopAffordable, 'true', 'filter affordability describes the unit price');
  context.currentUser.balance = 49;
  context.updateShopCardPurchase(card);
  assert.equal(card.dataset.shopAffordable, 'false');
  context.currentUser.balance = 10000;
  context.shopPurchasePending = 'nebula';
  context.updateShopCardPurchase(card);
  assert.equal(button.textContent, 'Buying…');
  assert.equal(card.attributes['aria-busy'], 'true');
  assert.equal(input.disabled, true);
  assert.equal(minus.disabled, true);
  assert.equal(plus.disabled, true);
  context.shopPurchasePending = 'otherItem';
  context.updateShopCardPurchase(card);
  assert.equal(button.disabled, true);
  assert.equal(input.disabled, false, 'other item quantities stay editable while waiting');
  context.shopPurchasePending = null;
  input.value = '150';
  context.updateShopCardPurchase(card, { normalize: true });
  assert.equal(input.value, '100');
  assert.equal(plus.disabled, true);
  input.value = '1';
  context.updateShopCardPurchase(card);
  assert.equal(minus.disabled, true);
});
