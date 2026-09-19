'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'faked-cc', 'app.js'), 'utf8');

function mountBilling(fetchImpl) {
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
  vm.runInNewContext(source, { window, document, fetch: fetchImpl, navigator: { clipboard: { writeText: async () => {} } }, crypto: { randomUUID: () => 'test-uuid-1234' }, Intl, Date, BigInt, console });
  return { billing: window.OmertaBilling, elements, element: id => document.getElementById(`billing${id.charAt(0).toUpperCase()}${id.slice(1)}`) };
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
  assert.equal(element('checkoutForm').hidden, true);
  assert.equal(calls.every(call => call.url.startsWith('https://api.example/')), true);
  assert.equal(calls.every(call => call.options.headers.Authorization === 'Bearer private-token'), true);

  billing.close();
  assert.equal(element('accountContent').hidden, true);
  assert.equal(element('servers').children.length, 0);
  assert.equal(element('orders').children.length, 0);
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
