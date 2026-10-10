'use strict';
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
const { withItemVisibility } = require('./asset-safety');
(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' }) });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const id = '76561198000000000';
    const key = 'apechain-mainnet:0xca76944acbc4675f566d062d658bfadf6f469ca7:6792';
    const asset = { key, name: 'Collection artwork', networkLabel: 'ApeChain', imageUrl: 'https://nft-cdn.alchemy.com/art.png', defaultHidden: true, spamReasons: ['unverified'] };
    let settings = { shownExternalItems: [], hiddenExternalItems: [] }, writes = 0;
    await page.addInitScript(() => localStorage.setItem('crabcoin_token', 'fixture'));
    await page.route('https://**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'portfolio.test' && url.pathname === '/') return route.fulfill({ path: process.env.FRONTEND_HTML || path.resolve(__dirname, '../index.html'), contentType: 'text/html' });
      if (url.pathname === '/community-qol.js') return route.fulfill({ path: path.resolve(__dirname, 'community-qol-client.js'), contentType: 'text/javascript' });
      if (url.pathname === '/community-pages.css') return route.fulfill({ path: path.resolve(__dirname, '../community-pages.css'), contentType: 'text/css' });
      if (url.pathname === '/api/me') return route.fulfill({ json: { steamId: id, uid: 1, username: 'Fixture', balance: 1 } });
      if (url.pathname === '/api/settings') {
        if (route.request().method() === 'POST') { writes++; settings = route.request().postDataJSON().settings; }
        return route.fulfill({ json: { success: true, settings } });
      }
      if (url.pathname.startsWith('/api/public/profile/')) return route.fulfill({ json: { player: { steam_id: id, uid: 1, username: 'Fixture' }, privacy: {}, inventory: [], crypto: { configured: true, nfts: withItemVisibility({ items: [asset] }, settings).items, balances: [] } } });
      if (url.pathname === '/api/chat/safety') return route.fulfill({ json: { blocked: [], reported: [] } });
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
      return route.abort();
    });
    await page.goto('https://portfolio.test/?id=' + id, { waitUntil: 'domcontentloaded' });
    await page.locator('#publicProfilePanel .crypto-hidden > summary').click();
    await page.locator('#publicProfilePanel .crypto-nft > summary').click();
    const button = page.locator('[data-crypto-visibility]');
    await button.click();
    await page.getByText('Hidden assets (0)', { exact: true }).waitFor();
    assert.equal(writes, 1);
    assert.ok(settings.shownExternalItems.includes(key));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('Hidden assets (0)', { exact: true }).waitFor();
    assert.equal(await page.locator('.crypto-profile > .crypto-nft-grid .crypto-nft').count(), 1);
    assert.deepEqual(errors, []);
    console.log('Real profile route: unhide persists across reload.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
