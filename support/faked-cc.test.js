'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'faked-cc', 'app.js'), 'utf8');

function mountBilling(fetchImpl) {
  const copied = [];
  let nextUuid = 1234;
  class Element {
    constructor(tag = 'div') {
      this.tag = tag;
      this.children = [];
      this.hidden = true;
      this.textContent = '';
      this.className = '';
      this.handlers = new Map();
      this.options = this.children;
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; this.options = this.children; }
    addEventListener(type, handler) { this.handlers.set(type, handler); }
    querySelector(selector) { return selector === 'button' ? this.button : null; }
    scrollIntoView() {}
  }
  const elements = new Map();
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement(tag) { return new Element(tag); }
  };
  document.getElementById('billingServerForm').button = new Element('button');
  document.getElementById('billingCheckoutForm').button = new Element('button');
  const window = { confirm: () => true };
  vm.runInNewContext(source, { window, document, fetch: fetchImpl, navigator: { clipboard: { writeText: async value => { copied.push(value); } } }, crypto: { randomUUID: () => `test-uuid-${nextUuid++}` }, Intl, Date, BigInt, console });
  return { billing: window.OmertaBilling, elements, copied, element: id => document.getElementById(`billing${id.charAt(0).toUpperCase()}${id.slice(1)}`) };
}

const response = body => ({ ok: true, json: async () => body });

test('embedded billing keeps checkout closed and clears private server data on sign-out', async () => {
  const calls = [];
  const { billing, element } = mountBilling(async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/api/me')) return response({ username: 'operator' });
    if (url.endsWith('/api/me/commerce/servers')) return response({ servers: [{ id: 's1', display_name: 'Test server', pro_until: null }] });
    if (url.endsWith('/api/me/commerce/orders')) return response({ orders: [] });
    if (url.endsWith('/api/commerce/products')) return response({ products: [], checkoutEnabled: false, availableChains: [] });
    throw new Error(`Unexpected URL ${url}`);
  });
  await billing.open({ token: 'private-token', apiBase: 'https://api.example' });
  assert.equal(element('accountContent').hidden, false);
  assert.equal(element('signedOut').hidden, true);
  assert.equal(element('serverCount').textContent, '1');
  assert.equal(element('activeCount').textContent, '0');
  assert.equal(element('checkoutForm').hidden, true);
  assert.equal(calls.every(call => call.url.startsWith('https://api.example/')), true);
  assert.equal(calls.every(call => call.options.headers.Authorization === 'Bearer private-token'), true);

  billing.close();
  assert.equal(element('accountContent').hidden, true);
  assert.equal(element('servers').children.length, 0);
  assert.equal(element('orders').children.length, 0);
  assert.equal(element('activeCount').textContent, '0');
  await billing.open({ apiBase: 'https://api.example' });
  assert.equal(element('signedOut').hidden, false);
  assert.equal(element('accountContent').hidden, true);
});

test('a late response cannot redraw another account after leaving billing', async () => {
  let releaseServers;
  const serversPending = new Promise(resolve => { releaseServers = resolve; });
  const { billing, element } = mountBilling(async url => {
    if (url.endsWith('/api/me')) return response({ username: 'operator' });
    if (url.endsWith('/api/me/commerce/servers')) return serversPending;
    if (url.endsWith('/api/me/commerce/orders')) return response({ orders: [] });
    if (url.endsWith('/api/commerce/products')) return response({ products: [], checkoutEnabled: false, availableChains: [] });
    throw new Error(`Unexpected URL ${url}`);
  });
  const opening = billing.open({ token: 'old-token', apiBase: 'https://api.example' });
  await Promise.resolve();
  await Promise.resolve();
  billing.close();
  releaseServers(response({ servers: [{ id: 'old', display_name: 'Private old server' }] }));
  await opening;
  assert.equal(element('accountContent').hidden, true);
  assert.equal(element('servers').children.length, 0);
});

test('temporary identity failure offers a retry without exposing account data', async () => {
  let unavailable = true;
  const { billing, element } = mountBilling(async url => {
    if (url.endsWith('/api/me')) return unavailable
      ? { ok: false, status: 503, json: async () => ({ error: 'Identity service unavailable' }) }
      : response({ username: 'operator' });
    if (url.endsWith('/api/me/commerce/servers')) return response({ servers: [] });
    if (url.endsWith('/api/me/commerce/orders')) return response({ orders: [] });
    if (url.endsWith('/api/commerce/products')) return response({ products: [], checkoutEnabled: false, availableChains: [] });
    throw new Error(`Unexpected URL ${url}`);
  });
  await billing.open({ token: 'private-token' });
  assert.equal(element('unavailable').hidden, false);
  assert.equal(element('accountContent').hidden, true);
  assert.equal(element('servers').children.length, 0);
  unavailable = false;
  await element('retryBtn').handlers.get('click')();
  assert.equal(element('unavailable').hidden, true);
  assert.equal(element('accountContent').hidden, false);
});

test('an expired session clears private billing state even if one request succeeds', async () => {
  const { billing, element } = mountBilling(async url => {
    if (url.endsWith('/api/me')) return response({ username: 'operator' });
    if (url.endsWith('/api/me/commerce/servers')) return response({ servers: [{ id: 's1', display_name: 'Private server' }] });
    if (url.endsWith('/api/me/commerce/orders')) return { ok: false, status: 401, json: async () => ({ error: 'Session expired' }) };
    throw new Error(`Unexpected URL ${url}`);
  });
  await billing.open({ token: 'expired-token' });
  assert.equal(element('signedOut').hidden, false);
  assert.equal(element('accountContent').hidden, true);
  assert.equal(element('servers').children.length, 0);
  assert.equal(element('serverCount').textContent, '0');
});

test('revoked servers never appear as active or offer credential rotation', async () => {
  const { billing, element } = mountBilling(async url => {
    if (url.endsWith('/api/me')) return response({ username: 'operator' });
    if (url.endsWith('/api/me/commerce/servers')) return response({ servers: [{ id: 's1', display_name: 'Retired server',
      revoked_at: '2026-09-19T00:00:00Z', pro_until: '2099-01-01T00:00:00Z' }] });
    if (url.endsWith('/api/me/commerce/orders')) return response({ orders: [] });
    if (url.endsWith('/api/commerce/products')) return response({ products: [], checkoutEnabled: false, availableChains: [] });
    throw new Error(`Unexpected URL ${url}`);
  });
  await billing.open({ token: 'private-token' });
  const card = element('servers').children[0];
  assert.equal(card.children[0].children[1].textContent, 'Revoked');
  assert.equal(card.children.some(child => child.tag === 'button'), false);
  assert.equal(element('activeCount').textContent, '0');
});

test('partial billing failures keep available data visible and refresh recovers', async () => {
  let failOrders = true;
  const { billing, element } = mountBilling(async url => {
    if (url.endsWith('/api/me')) return response({ username: 'operator' });
    if (url.endsWith('/api/me/commerce/servers')) return response({ servers: [{ id: 's1', display_name: 'Live server', pro_until: '2099-01-01T00:00:00Z' }] });
    if (url.endsWith('/api/me/commerce/orders')) return failOrders
      ? { ok: false, status: 503, json: async () => ({ error: 'Temporary outage' }) }
      : response({ orders: [{ id: 'o1', status: 'pending', chain: 'eth', price_cents: 500, scope_id: 's1',
        recipient_address: '0x1234', expected_atomic: '1234567890000000000', expires_at: '2099-01-01T00:00:00Z' }] });
    if (url.endsWith('/api/commerce/products')) return response({ products: [], checkoutEnabled: false, availableChains: [] });
    throw new Error(`Unexpected URL ${url}`);
  });
  await billing.open({ token: 'private-token', apiBase: 'https://api.example' });
  assert.equal(element('accountContent').hidden, false);
  assert.equal(element('serverCount').textContent, '1');
  assert.equal(element('activeCount').textContent, '1');
  assert.equal(element('openQuoteCount').textContent, '—');
  assert.match(element('message').textContent, /could not be refreshed/i);

  failOrders = false;
  await element('refreshBtn').handlers.get('click')();
  assert.equal(element('openQuoteCount').textContent, '1');
  assert.equal(element('orders').children.length, 1);
  assert.equal(element('refreshBtn').disabled, false);
});

test('pending quotes offer copy controls without carrying values into another session', async () => {
  const { billing, element, copied } = mountBilling(async url => {
    if (url.endsWith('/api/me')) return response({ username: 'operator' });
    if (url.endsWith('/api/me/commerce/servers')) return response({ servers: [] });
    if (url.endsWith('/api/me/commerce/orders')) return response({ orders: [{ id: 'o1', status: 'pending', chain: 'eth', price_cents: 500, scope_id: 's1',
      recipient_address: '0x1234', expected_atomic: '1234567890000000000', expires_at: '2099-01-01T00:00:00Z' }] });
    if (url.endsWith('/api/commerce/products')) return response({ products: [], checkoutEnabled: false, availableChains: [] });
    throw new Error(`Unexpected URL ${url}`);
  });
  await billing.open({ token: 'private-token' });
  const quote = element('orders').children[0].children.find(child => child.className === 'billing-quote');
  const amountButton = quote.children[0].children[1];
  const addressButton = quote.children[1].children[1];
  await amountButton.handlers.get('click')();
  await addressButton.handlers.get('click')();
  assert.deepEqual(copied, ['1.234567890000000000', '0x1234']);
  billing.close();
  await addressButton.handlers.get('click')();
  assert.equal(copied.length, 2);
  assert.equal(element('receiptAmount').textContent, '');
});

test('a gated checkout quote displays exact transfer details and clears them on exit', async () => {
  const calls = [];
  const { billing, element, copied } = mountBilling(async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/api/me')) return response({ username: 'operator' });
    if (url.endsWith('/api/me/commerce/servers')) return response({ servers: [{ id: 's1', display_name: 'Test server', pro_until: null }] });
    if (url.endsWith('/api/me/commerce/orders')) return response({ orders: [] });
    if (url.endsWith('/api/commerce/products')) return response({ products: [{ offer_id: 'offer-1', price_cents: 500, currency: 'USD', access_days: 30 }],
      checkoutEnabled: true, availableChains: ['eth'] });
    if (url.endsWith('/api/me/commerce/checkouts')) return response({ chain: 'eth', exactAmount: '0.001234', symbol: 'ETH',
      address: '0xabc', expiresAt: '2099-01-01T00:00:00Z' });
    throw new Error(`Unexpected URL ${url}`);
  });
  await billing.open({ token: 'private-token' });
  assert.equal(element('checkoutForm').hidden, false);
  element('checkoutServer').value = 's1';
  element('checkoutChain').value = 'eth';
  await element('checkoutForm').handlers.get('submit')({ preventDefault() {} });
  const checkout = calls.find(call => call.url.endsWith('/api/me/commerce/checkouts'));
  assert.deepEqual(JSON.parse(checkout.options.body), { offerId: 'offer-1', serverId: 's1', chain: 'eth', idempotencyKey: 'test-uuid-1234' });
  assert.equal(element('receipt').hidden, false);
  assert.equal(element('receiptAmount').textContent, '0.001234 ETH');
  await element('copyAmount').handlers.get('click')();
  await element('copyAddress').handlers.get('click')();
  assert.deepEqual(copied, ['0.001234', '0xabc']);
  billing.close();
  assert.equal(element('receipt').hidden, true);
  assert.equal(element('receiptAddress').textContent, '');
  assert.equal(element('checkoutForm').hidden, true);
});

test('checkout retry reuses its key and restores the persisted quote after a lost response', async () => {
  const submissions = [];
  const { billing, element } = mountBilling(async (url, options) => {
    if (url.endsWith('/api/me')) return response({ username: 'operator' });
    if (url.endsWith('/api/me/commerce/servers')) return response({ servers: [{ id: 's1', display_name: 'Test server' }] });
    if (url.endsWith('/api/me/commerce/orders')) return response({ orders: [] });
    if (url.endsWith('/api/commerce/products')) return response({ products: [{ offer_id: 'offer-1', price_cents: 500, access_days: 30 }],
      checkoutEnabled: true, availableChains: ['eth'] });
    if (url.endsWith('/api/me/commerce/checkouts')) {
      submissions.push(JSON.parse(options.body));
      if (submissions.length === 1) throw new Error('Connection lost after checkout creation');
      return response({ chain: 'eth', exactAmount: '0.001234', symbol: 'ETH', address: '0xabc',
        expiresAt: '2099-01-01T00:00:00Z', alreadyCreated: true });
    }
    throw new Error(`Unexpected URL ${url}`);
  });
  await billing.open({ token: 'private-token' });
  element('checkoutServer').value = 's1';
  element('checkoutChain').value = 'eth';
  await element('checkoutForm').handlers.get('submit')({ preventDefault() {} });
  assert.match(element('message').textContent, /Connection lost/);
  await element('checkoutForm').handlers.get('submit')({ preventDefault() {} });
  assert.deepEqual(submissions[0], submissions[1]);
  assert.equal(element('receiptAmount').textContent, '0.001234 ETH');
  assert.match(element('message').textContent, /existing quote is restored/);
});

test('an expired checkout conflict clears its receipt and starts a fresh key on the next attempt', async () => {
  const submissions = [];
  const { billing, element } = mountBilling(async (url, options) => {
    if (url.endsWith('/api/me')) return response({ username: 'operator' });
    if (url.endsWith('/api/me/commerce/servers')) return response({ servers: [{ id: 's1', display_name: 'Test server' }] });
    if (url.endsWith('/api/me/commerce/orders')) return response({ orders: [] });
    if (url.endsWith('/api/commerce/products')) return response({ products: [{ offer_id: 'offer-1', price_cents: 500, access_days: 30 }],
      checkoutEnabled: true, availableChains: ['eth'] });
    if (url.endsWith('/api/me/commerce/checkouts')) {
      submissions.push(JSON.parse(options.body));
      return submissions.length === 1
        ? { ok: false, status: 409, json: async () => ({ error: 'That checkout quote is no longer payable.' }) }
        : response({ chain: 'eth', exactAmount: '0.001234', symbol: 'ETH', address: '0xabc', expiresAt: '2099-01-01T00:00:00Z' });
    }
    throw new Error(`Unexpected URL ${url}`);
  });
  await billing.open({ token: 'private-token' });
  element('checkoutServer').value = 's1';
  element('checkoutChain').value = 'eth';
  await element('checkoutForm').handlers.get('submit')({ preventDefault() {} });
  assert.equal(element('receipt').hidden, true);
  await element('checkoutForm').handlers.get('submit')({ preventDefault() {} });
  assert.notEqual(submissions[0].idempotencyKey, submissions[1].idempotencyKey);
  assert.equal(element('receipt').hidden, false);
});
