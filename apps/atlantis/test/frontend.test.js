'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const catalog = require('../public/catalog');

const publicPath = name => path.join(__dirname, '../public', name);
const html = fs.readFileSync(publicPath('index.html'), 'utf8');

// This fixture checks browser behavior, not CSS layout. It uses the real HTML's
// IDs and navigation controls so missing elements fail instead of being invented.
class Element {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    this.dataset = Object.fromEntries(Object.entries(attrs).filter(([key]) => key.startsWith('data-')).map(([key, value]) => [key.slice(5), value]));
    this.id = attrs.id;
    this.value = attrs.value || '';
    this.className = attrs.class || '';
    this.disabled = Object.hasOwn(attrs, 'disabled');
    this.hidden = Object.hasOwn(attrs, 'hidden');
    this.textContent = '';
    this.children = [];
    this.listeners = new Map();
    const classes = new Set(this.className.split(/\s+/).filter(Boolean));
    this.classList = {
      contains: value => classes.has(value),
      toggle(value) { if (classes.has(value)) { classes.delete(value); return false; } classes.add(value); return true; }
    };
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attrs[name] = value; }
  getAttribute(name) { return this.attrs[name]; }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(name, callback) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(callback);
  }
  async emit(name, details = {}) {
    const event = { preventDefault() {}, ...details };
    await Promise.all((this.listeners.get(name) || []).map(callback => callback(event)));
  }
  focus() { this.focused = true; }
  scrollIntoView() { this.scrolled = true; }
  getContext() {
    return new Proxy({}, {
      get: (target, key) => target[key] || (() => {}),
      set: (target, key, value) => { target[key] = value; return true; }
    });
  }
}

function fixture({ hash = '', storedTheme = null, storageBlocked = false, mode = 'local' } = {}) {
  const navRanges = [...html.matchAll(/<nav\b[^>]*>[\s\S]*?<\/nav>/g)].map(match => [match.index, match.index + match[0].length]);
  const insideNav = node => navRanges.some(([start,end]) => node.position > start && node.position < end);
  const nodes = [...html.matchAll(/<([a-z][\w-]*)\b([^>]*)>/gi)].map(match => {
    const attrs = Object.fromEntries([...match[2].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(attr => [attr[1], attr[2] ?? '']));
    return { element: new Element(match[1], attrs), position: match.index };
  });
  const elements = new Map(nodes.filter(node => node.element.id).map(node => [node.element.id, node.element]));
  const get = id => elements.get(id) || null;
  const views = nodes.map(node => node.element).filter(element => element.className.split(/\s+/).includes('view'));
  const buttons = nodes.filter(node => Object.hasOwn(node.element.dataset, 'view'));
  const nav = buttons.filter(insideNav).map(node => node.element);
  const shortcuts = buttons.filter(node => !insideNav(node)).map(node => node.element);
  const browser = new Element('window');
  const requests = [];
  const historyEntries = [];
  const stored = new Map(storedTheme ? [['atlantis.theme', storedTheme]] : []);
  const context = {
    console, URL, performance,
    fetch: async (...args) => { requests.push(args); if (mode === 'local') throw new Error('Local files must not request account services'); return { ok:true, json:async()=>args[0] === '/api/config' ? {product:'atlantis',origin:'https://atlantis.test',embedOrigins:['https://mobs2r.neocities.org']} : { account:null, catalog, providers:['steam'], csrf:'test' } }; },
    setInterval: () => 0,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    location: { protocol: mode === 'local' ? 'file:' : 'https:', origin:'https://atlantis.test', hash },
    localStorage: {
      getItem(key) { if (storageBlocked) throw new Error('Storage blocked'); return stored.get(key) || null; },
      setItem(key, value) { if (storageBlocked) throw new Error('Storage blocked'); stored.set(key, value); }
    },
    document: {
      documentElement: new Element('html'),
      getElementById: get,
      createElement: tag => new Element(tag),
      querySelectorAll(selector) {
        if (selector === '.view') return views;
        if (selector === 'nav [data-view]') return nav;
        if (selector === '[data-view]') return buttons.map(node => node.element);
        throw new Error(`Fixture does not implement selector: ${selector}`);
      }
    },
    addEventListener: browser.addEventListener.bind(browser)
  };
  context.history = { pushState(_state, _title, nextHash) { historyEntries.push(nextHash); context.location.hash = nextHash; } };
  context.window = context; context.self = context; context.top = mode === 'embed' ? {} : context; context.parent = { postMessage() {} };
  get('itemType').value = 'all';
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(publicPath('catalog.js'), 'utf8'), context, { filename: 'catalog.js' });
  vm.runInContext(fs.readFileSync(publicPath('item-art.js'), 'utf8'), context, { filename: 'item-art.js' });
  vm.runInContext(fs.readFileSync(publicPath('app.js'), 'utf8'), context, { filename: 'app.js' });
  return { get, nav, shortcuts, views, context, requests, historyEntries, stored, browser };
}

test('direct file entry uses relative assets in dependency order', () => {
  assert.match(html, /href="\.\/style\.css"/);
  const scripts = [...html.matchAll(/<script\b[^>]*src="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(scripts, ['./catalog.js', './item-art.js', './app.js']);
});

test('local file catalog works with no requests, auth links, fake balance or purchases', async () => {
  const f = fixture();
  assert.equal(f.requests.length, 0);
  assert.equal(f.get('serviceStatus').textContent, 'Local File');
  assert.match(f.get('account').textContent, /local file/i);
  assert.equal(f.get('providers').children.length, 0);
  assert.equal(f.get('claim').disabled, true);
  assert.equal(f.get('logout').hidden, true);
  assert.match(f.get('balance').textContent, /load after server sign-in/i);
  assert.equal(f.get('streakCount').textContent, '—');
  assert.equal(f.get('streakBonus').textContent, '—');
  assert.deepEqual(f.get('items').children.map(item => item.dataset.item), catalog.map(item => item.id));
  for (const card of f.get('items').children) {
    const button = card.children.at(-1);
    assert.equal(button.disabled, true);
    assert.equal(button.textContent, 'Collect');
    await button.emit('click'); // Even a synthetic click cannot submit locally.
  }
  await f.get('claim').emit('click');
  await f.get('logout').emit('click');
  assert.equal(f.requests.length, 0);
  assert.ok(f.get('passage').textContent.length > 30);
  assert.equal(f.get('poolScore').textContent, '0 / 6 potted');
});

test('catalog search, type filter and empty state stay synchronized', async () => {
  const f = fixture();
  f.get('itemSearch').value = '  TIDAL  ';
  await f.get('itemSearch').emit('input');
  assert.deepEqual(f.get('items').children.map(item => item.dataset.item), ['tidal']);
  assert.equal(f.get('itemCount').textContent, '1 of 85 Items');
  f.get('itemType').value = 'badge';
  await f.get('itemType').emit('change');
  assert.equal(f.get('itemCount').textContent, '0 of 85 Items');
  assert.equal(f.get('items').children[0].textContent, 'No items match your search.');
  f.get('itemSearch').value = '';
  await f.get('itemSearch').emit('input');
  assert.deepEqual(f.get('items').children.map(item => item.dataset.item), ['navigator', 'trident']);
  f.get('itemType').value = 'ball';
  await f.get('itemType').emit('change');
  assert.equal(f.get('items').children.length, 23);
  assert.ok(f.get('items').children.every(item => item.dataset.slot === 'ball'));
  assert.equal(f.requests.length, 0);
});

test('shortcut navigation and browser history update views, titles and only nav active states', async () => {
  const f = fixture({ hash: '#collection' });
  assert.equal(f.get('collection').hidden, false);
  assert.equal(f.get('viewTitle').textContent, 'Collection');
  assert.equal(f.context.document.title, 'Collection · Atlantis Chat');
  const shortcut = f.shortcuts.find(button => button.dataset.view === 'pool');
  assert.ok(shortcut, 'real HTML exposes a Pool shortcut');
  await shortcut.emit('click');
  assert.deepEqual(f.historyEntries, ['#pool']);
  assert.equal(f.get('pool').hidden, false);
  assert.equal(f.get('collection').hidden, true);
  assert.equal(f.get('main').focused, true);
  assert.equal(f.get('viewTitle').textContent, 'Pool');
  assert.equal(f.nav.find(button => button.dataset.view === 'pool').getAttribute('aria-current'), 'page');
  assert.ok(f.shortcuts.every(button => !button.getAttribute('aria-current')));
  f.context.location.hash = '#collection';
  await f.browser.emit('popstate');
  assert.equal(f.get('collection').hidden, false);
  assert.equal(f.context.document.title, 'Collection · Atlantis Chat');
  f.context.location.hash = '#missing-view';
  await f.browser.emit('hashchange');
  assert.equal(f.get('home').hidden, false);
  assert.equal(f.views.filter(view => !view.hidden).length, 1);
});

test('theme and expand controls expose their actual accessible state', async () => {
  const f = fixture({ storedTheme: 'light' });
  assert.equal(f.context.document.documentElement.dataset.theme, 'light');
  assert.equal(f.get('theme').getAttribute('aria-label'), 'Switch to Dark Mode');
  await f.get('theme').emit('click');
  assert.equal(f.context.document.documentElement.dataset.theme, 'dark');
  assert.equal(f.get('theme').title, 'Switch to Light Mode');
  assert.equal(f.stored.get('atlantis.theme'), 'dark');
  await f.get('maximize').emit('click');
  assert.equal(f.context.document.documentElement.classList.contains('expanded'), true);
  assert.equal(f.get('maximize').getAttribute('aria-pressed'), 'true');
  assert.equal(f.get('maximize').getAttribute('aria-label'), 'Restore Window');
  await f.get('maximize').emit('click');
  assert.equal(f.context.document.documentElement.classList.contains('expanded'), false);
  assert.equal(f.get('maximize').getAttribute('aria-pressed'), 'false');
  assert.equal(f.get('maximize').getAttribute('aria-label'), 'Expand Window');
});

test('familiar collection routes preserve real filters and a read-only wiki', async () => {
  const f = fixture();
  await f.nav.find(button => button.dataset.view === 'inventory').emit('click');
  assert.equal(f.get('collection').hidden, false);
  assert.equal(f.get('itemOwned').value, 'owned');
  await f.nav.find(button => button.dataset.view === 'wiki').emit('click');
  assert.equal(f.get('collectionTitle').textContent, 'Item Wiki');
  assert.equal(f.get('itemOwned').value, 'all');
  assert.ok(f.get('items').children.every(card => !card.children.some(child => child.tagName === 'BUTTON')));
  await f.nav.find(button => button.dataset.view === 'account').emit('click');
  assert.equal(f.get('account').scrolled, true);
});

test('blocked local storage does not prevent rendering or theme switching', async () => {
  const f = fixture({ storageBlocked: true });
  assert.equal(f.get('items').children.length, 85);
  assert.equal(f.context.document.documentElement.dataset.theme, 'dark');
  await f.get('theme').emit('click');
  assert.equal(f.context.document.documentElement.dataset.theme, 'light');
  assert.equal(f.requests.length, 0);
});

test('guest iframe never requests account cookies or submits mutations', async () => {
  const f=fixture({mode:'embed',storageBlocked:true,hash:'#collection'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.get('items').children.length,85);
  assert.equal(f.get('serviceStatus').textContent,'Guest Embed');
  assert.equal(f.get('embedNotice').hidden,false);
  assert.match(f.get('account').textContent,/own tab/);
  assert.equal(f.get('providers').children[0].target,'_blank');
  assert.equal(f.get('providers').children[0].rel,'noopener');
  assert.equal(f.requests.length,1); assert.equal(f.requests[0][0],'/api/config');
  assert.equal(f.requests[0][1].credentials,'omit');
  await f.get('claim').emit('click');
  await f.get('items').children[0].children.at(-1).emit('click');
  assert.equal(f.requests.length,1);
});

test('online account loadout and owned filter reflect server equipment without altering ownership', async () => {
  const f=fixture({mode:'online'}); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.get('providers').children[0].href,'/auth/steam');
  vm.runInContext(`session.account={display_name:'Navigator',coins:500,streak:1,inventory:['navigator','pool2'],equipment:{badge:'navigator',ball:'pool2'},daily:{available:true,coins:101,streakBonusBps:100}};renderSession();`,f.context);
  assert.equal(f.get('profileBadge').children.length,1);
  f.get('itemOwned').value='owned';await f.get('itemOwned').emit('change');
  assert.equal(f.get('items').children.length,2);
  assert.ok(f.get('items').children.every(c=>c.dataset.equipped==='true' && c.children.at(-1).textContent==='Unequip'));
  assert.equal(f.get('loadout').children.length,6);
  f.get('itemOwned').value='all';f.get('itemSort').value='low';await f.get('itemSort').emit('change');
  assert.equal(f.get('items').children[0].dataset.item,'pool1');
});
