const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const address = '0x1111111111111111111111111111111111111111';
    await page.addInitScript(() => {
      localStorage.setItem('crabcoin_token', 'local-fixture');
      localStorage.setItem('omerta_settings', JSON.stringify({ cryptoAvatar: 'eth-mainnet:0x2222222222222222222222222222222222222222:1' }));
    });
    await page.route('https://**/*', route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/api/me') return route.fulfill({ json: { steamId: '76561198000000000', username: 'Test account', balance: 1, identities: [{ provider: 'wallet', providerUserId: address, walletApp: 'metamask', displayOnProfile: false }] } });
      if (pathname === '/api/auth/config') return route.fulfill({ json: { providers: { steam: { enabled: true }, wallet: { enabled: true }, kakao: { enabled: false } } } });
      if (pathname === '/api/me/backpack/nfts') return route.fulfill({ json: { items: [{ key: 'eth-mainnet:0x2222222222222222222222222222222222222222:1', name: 'Test NFT', networkLabel: 'Ethereum', marketplaceUrl: 'https://opensea.io', onSiteTradable: false }], wallets: [{ address, name: 'MetaMask' }], address, configured: true, partial: false, nextCursor: null } });
      if (pathname === '/api/me/backpack/steam') return route.fulfill({ json: { items: [], accounts: ['76561198000000000'], steamId: '76561198000000000', nextCursor: null } });
      return route.abort();
    });
    await page.goto(pathToFileURL(process.env.FRONTEND_HTML || path.resolve(__dirname, '../index.html')).href, { waitUntil: 'domcontentloaded' });
    await page.locator('#settingsToggle').click();
    await page.locator('[data-settings-page="profile"]').click();
    await page.locator('#settingsTagline').fill('One editor everywhere');
    await page.locator('[data-settings-page="connections"]').click();
    await page.locator('#steamAccountSection [data-link-provider="wallet"]').waitFor();
    assert.equal(await page.locator('#steamAccountSection [data-link-provider="wallet"]').isEnabled(), true);
    assert.equal(await page.locator('#profileIdentitySettings').isVisible(), false);
    await page.locator('[data-settings-page="profile"]').click();
    assert.equal(await page.locator('#settingsTagline').inputValue(), 'One editor everywhere');
    await page.locator('[data-settings-page="upcoming"]').click();
    assert.equal(await page.locator('#settingsUpcomingProviders').getByText('Kakao', { exact: true }).isVisible(), true);
    await page.locator('[data-settings-page="profile"]').click();
    assert.equal(await page.locator('#settingsNftMore').isVisible(), false);
    await page.locator('#settingsNftAvatar').selectOption('');
    await page.locator('#settingsNftWallet').selectOption(address);
    await page.waitForResponse(response => new URL(response.url()).pathname === '/api/me/backpack/nfts');
    assert.equal(await page.locator('#settingsNftAvatar').inputValue(), '');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const bounds = await page.locator('#settingsModal .settings-panel').boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 901);
      const overflow = await page.locator('#settingsModal .settings-body').evaluate(element => element.scrollWidth - element.clientWidth);
      assert.ok(overflow <= 1, `Settings overflow: ${overflow}`);
      await page.locator('#saveSettings').scrollIntoViewIfNeeded();
      assert.equal(await page.locator('#saveSettings').isVisible(), true);
      if (process.env.QA_OUTPUT_DIR) await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, `settings-${width}.png`) });
    }
    await page.evaluate(() => document.getElementById('themeToggle').click());
    assert.equal(await page.locator('#settingsTagline').isVisible(), true);
    if (process.env.QA_OUTPUT_DIR) await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, 'settings-light.png') });
    await page.locator('#closeSettings').click();
    await page.locator('#tabInventory').click();
    await page.locator('[data-backpack-page="nfts"]').click();
    await page.getByText('Test NFT', { exact: true }).waitFor();
    assert.equal(await page.locator('#inventoryGrid').isVisible(), false);
    await page.locator('[data-backpack-page="native"]').click();
    assert.equal(await page.locator('#externalBackpack').isVisible(), false);
    await page.locator('[data-backpack-page="nfts"]').click();
    await page.getByText('Test NFT', { exact: true }).waitFor();
    await page.locator('#settingsToggle').click();
    await page.locator('[data-settings-page="connections"]').click();
    await page.locator('#logoutFromModal').click();
    await page.locator('#logoutFromModal').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#externalInventoryGrid').textContent(), '');
    assert.equal(await page.locator('#externalBackpack').isVisible(), false);
    assert.deepEqual(errors, []);
    console.log('Account workspace: desktop/mobile bounds, shared edits, wallets, coming soon and backpack separation passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
