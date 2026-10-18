'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const product = require('./deployed-product');
const { applyProductSignInPolicy, recoveryEmail, recoverySms } = require('./product-messages');
const { skinHtml, manifestDocument } = require('./product-skin');
const { getWorldForkProfile } = require('./world-fork-profiles');

const root = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

test('the deployed product is one fork and does not trust the other worlds', () => {
  assert.ok(['vandambash', 'vandamebash'].includes(product.id));
  assert.equal(product.canonicalOrigin, `https://${product.domain}`);
  assert.equal(product.sessionCookieName, `${product.id}.sid`);
  assert.equal(product.sessionTokenCookie, `${product.id}_session_token`);
  assert.notEqual(product.sessionCookieName, 'connect.sid');
  assert.equal(getWorldForkProfile(product.id).accountNamespace, product.id);
  assert.deepEqual(getWorldForkProfile(product.id).primaryAuth, product.signInProviders);
  if (product.id === 'vandambash') {
    assert.deepEqual(product.locales, ['ru']);
    assert.equal(product.defaultLocale, 'ru');
    assert.deepEqual(product.signInProviders, ['steam', 'vk', 'yandex', 'telegram']);
  }
  if (product.id === 'vandamebash') {
    assert.deepEqual(product.locales, ['uk', 'en']);
    assert.equal(product.defaultLocale, 'uk');
    assert.deepEqual(product.signInProviders, ['steam', 'google', 'discord', 'telegram']);
    assert.equal(product.signInProviders.includes('vk') || product.signInProviders.includes('yandex'), false);
  }
});

test('sign-in credentials for a provider outside this product stay disabled', () => {
  const snapshot = {
    providers: {
      steam: { enabled: true },
      vk: { enabled: true },
      yandex: { enabled: true },
      google: { enabled: true },
      discord: { enabled: true },
      telegram: { enabled: true },
      wallet: { enabled: true },
      local: { enabled: true }
    }
  };
  applyProductSignInPolicy(snapshot, product);
  for (const id of product.signInProviders) assert.equal(snapshot.providers[id].enabled, true, id);
  for (const id of ['vk', 'yandex', 'google', 'discord', 'wallet', 'telegram', 'steam']) {
    if (!product.signInProviders.includes(id)) assert.equal(snapshot.providers[id].enabled, false, id);
  }
  assert.equal(snapshot.providers.local.enabled, true);
  assert.equal(snapshot.product.id, product.id);
});

test('served HTML, mail, and the manifest use this product and its language', () => {
  const html = skinHtml(index, product);
  assert.match(html, new RegExp(`<html lang="${product.htmlLang}">`));
  assert.match(html, new RegExp(`<title>${product.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</title>`));
  assert.match(html, new RegExp(`<link rel="canonical" href="${product.canonicalOrigin}/">`));
  assert.match(html, new RegExp(`const CANONICAL_API_BASE = '${product.canonicalOrigin}'`));
  assert.doesNotMatch(html, /https:\/\/omerta\.chat/);
  assert.doesNotMatch(html, /https:\/\/illicit\.up\.railway\.app/);
  assert.match(html, new RegExp(`window.${product.mark}_PHP_TITLE_CONFIG`));
  if (product.locales.length > 1) {
    for (const locale of product.locales) {
      assert.match(html, new RegExp(`hreflang="${locale}"`));
    }
    assert.match(html, /hreflang="x-default"/);
  }
  assert.match(html, /class="welcome-mark-name">/);
  assert.match(html, /Welcome to Omerta Chat!/);
  assert.doesNotMatch(html, /id="tabFurry"/);
  assert.doesNotMatch(html, /id="tabDonations"/);
  assert.doesNotMatch(html, /id="assistantToggle"/);
  assert.doesNotMatch(html, /id="furryView"/);
  assert.doesNotMatch(html, /id="donationsView"/);
  assert.doesNotMatch(html, /id="mascotGuideSetting"/);
  assert.doesNotMatch(html, /id: 'furry'/);
  assert.doesNotMatch(html, /id: 'donations'/);
  assert.match(html, /id="chatToggleBtn"/);
  assert.match(html, /id="chatHeader"/);
  assert.match(html, /id="billingView"/);
  assert.match(html, /id="profilesView"/);
  assert.match(html, /id="inventoryView"/);
  assert.match(html, /id="marketView"/);
  assert.doesNotMatch(html, /id="tabInfo"/);
  assert.doesNotMatch(html, /id="infoView"/);
  assert.doesNotMatch(html, /id: 'info'/);
  assert.doesNotMatch(html, /Who is mobs2r/);
  assert.doesNotMatch(html, /Privacy Policy/);
  assert.doesNotMatch(html, /\bAlyx\b/);
  assert.doesNotMatch(html, /Lepine/i);
  assert.match(html, /104lgbc\.png/);
  assert.doesNotMatch(html, /l0aryR\.png/);
  assert.doesNotMatch(html, /class="zap-logo"[^>]*>⚡</);
  assert.match(html, /id="product-marks"/);
  assert.doesNotMatch(html, /id="product-game-icons"/);
  assert.match(html, /getElementById\('furryView'\)\?\.style\?\.setProperty\('display','none'\)/);
  assert.doesNotMatch(html, /getElementById\('furryView'\)\?\.style\.display/);
  assert.match(html, new RegExp(`class="omerta-welcome-art"`));
  const mail = recoveryEmail(product, { resetUrl: 'https://example.test/reset', safeUrl: 'https://example.test/reset', minutes: 30 });
  assert.match(mail.subject, new RegExp(product.name));
  assert.doesNotMatch(`${mail.subject}\n${mail.text}\n${mail.html}`, /OMERTA/);
  assert.match(recoverySms(product, '123456', 30), new RegExp(product.name));
  const manifest = manifestDocument(product);
  assert.equal(manifest.lang, product.htmlLang);
  assert.equal(manifest.short_name, product.name);
  assert.equal(manifest.id, `${product.canonicalOrigin}/`);
});

test('the server isolates cookies, database claim, and the product sign-in list', () => {
  assert.match(server, /name: deployedProduct\.sessionCookieName/);
  assert.match(server, /claimProductDatabase/);
  assert.match(server, /applyProductSignInPolicy/);
  assert.match(server, /\/auth\/telegram\/callback/);
  assert.doesNotMatch(server, /'https:\/\/omerta\.chat'/);
  assert.doesNotMatch(server, /'https:\/\/www\.omerta\.chat'/);
});
