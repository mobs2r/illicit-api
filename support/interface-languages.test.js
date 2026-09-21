'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'interface-languages.js'), 'utf8');

test('language changes update static interface text and attributes, but not chat content', () => {
  const headingText = { nodeType: 3, nodeValue: 'Donations' };
  const menuText = { nodeType: 3, nodeValue: '⚠️ Danger Zone' };
  const chatText = { nodeType: 3, nodeValue: 'Music' };
  const heading = { childNodes: [headingText], isConnected: true, closest: () => null, getAttribute: () => null };
  const menu = { childNodes: [menuText], isConnected: true, closest: () => null, getAttribute: () => null };
  const chat = { childNodes: [chatText], isConnected: true, closest: () => true, getAttribute: () => null };
  const buttonAttributes = { title: 'Settings' };
  const button = {
    childNodes: [], isConnected: true, closest: () => null,
    getAttribute: name => buttonAttributes[name] || null,
    setAttribute: (name, value) => { buttonAttributes[name] = value; }
  };
  const document = {
    readyState: 'complete', documentElement: {}, body: {},
    querySelectorAll: query => query === 'body *' ? [heading, menu, chat, button] : [],
    getElementById: () => null
  };
  const window = { dispatchEvent() {} };
  class MutationObserver { observe() {} disconnect() {} }
  vm.runInNewContext(source, {
    window, document, MutationObserver, CustomEvent: class {},
    navigator: { language: 'en-US' }, localStorage: { getItem: () => null, setItem() {} }
  });
  window.OmertaI18n.setLanguage('uk-UA');
  assert.equal(document.documentElement.lang, 'uk');
  assert.equal(headingText.nodeValue, 'Пожертви');
  assert.equal(menuText.nodeValue, '⚠️ Небезпечна зона');
  assert.equal(buttonAttributes.title, 'Налаштування');
  assert.equal(chatText.nodeValue, 'Music');
  window.OmertaI18n.setLanguage('en');
  assert.equal(headingText.nodeValue, 'Donations');
  assert.equal(menuText.nodeValue, '⚠️ Danger Zone');
  assert.equal(buttonAttributes.title, 'Settings');
});
