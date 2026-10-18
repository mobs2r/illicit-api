'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, 'interface-languages.js'), 'utf8');

function boot(product, { language = 'en-US', search = '', stored = null } = {}) {
  const document = {
    readyState: 'complete', documentElement: {}, body: {},
    querySelectorAll: () => [],
    getElementById: () => null
  };
  const storage = new Map();
  if (stored) storage.set(product?.languageStorageKey || 'omerta_language', stored);
  const window = {
    PRODUCT_WORLD: product,
    location: { search },
    dispatchEvent() {}
  };
  class MutationObserver { observe() {} disconnect() {} }
  vm.runInNewContext(source, {
    window, document, MutationObserver, CustomEvent: class {}, URLSearchParams,
    navigator: { language },
    localStorage: { getItem: key => storage.get(key) || null, setItem(key, value) { storage.set(key, value); } },
    requestAnimationFrame: callback => callback()
  });
  return { window, document };
}

test('a Russian-only product ignores the browser language and an English request', () => {
  const { window, document } = boot({
    defaultLocale: 'ru', locales: ['ru'], languageStorageKey: 'vandambash_language',
    phrases: { ru: { 'Welcome to Omerta Chat!': 'Добро пожаловать в Vandambash!' } }
  }, { language: 'en-US', search: '?lang=en' });
  assert.equal(window.OmertaI18n.getLocale(), 'ru');
  assert.equal(document.documentElement.lang, 'ru');
  assert.deepEqual(Object.keys(window.OmertaI18n.languages), ['ru']);
  assert.equal(window.OmertaI18n.t('Donations'), 'Пожертвования');
  assert.equal(window.OmertaI18n.t('Welcome to Omerta Chat!'), 'Добро пожаловать в Vandambash!');
  window.OmertaI18n.setLanguage('en');
  assert.equal(window.OmertaI18n.getLocale(), 'ru');
});

test('Ukrainian is the default and English remains available as a toggle', () => {
  const { window, document } = boot({
    defaultLocale: 'uk', locales: ['uk', 'en'], languageStorageKey: 'vandamebash_language'
  }, { language: 'ru-RU' });
  assert.equal(window.OmertaI18n.getLocale(), 'uk');
  assert.equal(document.documentElement.lang, 'uk');
  assert.equal(window.OmertaI18n.t('Donations'), 'Пожертви');
  window.OmertaI18n.setLanguage('en');
  assert.equal(window.OmertaI18n.getLocale(), 'en');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(window.OmertaI18n.t('Donations'), 'Donations');
  const fromQuery = boot({
    defaultLocale: 'uk', locales: ['uk', 'en'], languageStorageKey: 'vandamebash_language'
  }, { search: '?lang=en' });
  assert.equal(fromQuery.window.OmertaI18n.getLocale(), 'en');
  window.OmertaI18n.setLanguage('de');
  assert.equal(window.OmertaI18n.getLocale(), 'uk');
});

test('the welcome line follows Ukrainian and English', () => {
  const { window } = boot({
    defaultLocale: 'uk', locales: ['uk', 'en'], languageStorageKey: 'vandamebash_language',
    phrases: {
      uk: { 'Welcome to Omerta Chat!': 'Ласкаво просимо до Vandamebash!' },
      en: { 'Welcome to Omerta Chat!': 'Welcome to Vandamebash!' }
    }
  }, { language: 'uk-UA' });
  assert.equal(window.OmertaI18n.t('Welcome to Omerta Chat!'), 'Ласкаво просимо до Vandamebash!');
  window.OmertaI18n.setLanguage('en');
  assert.equal(window.OmertaI18n.getLocale(), 'en');
  assert.equal(window.OmertaI18n.t('Welcome to Omerta Chat!'), 'Welcome to Vandamebash!');
});
