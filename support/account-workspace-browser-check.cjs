const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' }) });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const address = '0x1111111111111111111111111111111111111111';
    let signedIn = true;
    let nftRequests = 0;
    const nftKey = 'eth-mainnet:0x2222222222222222222222222222222222222222:1';
    let savedSettings = { cryptoAvatar: nftKey, avatarSource: 'steam', hiddenExternalItems: [] };
    let failSave = false;
    await page.addInitScript(() => {
      localStorage.setItem('crabcoin_token', 'local-fixture');
      localStorage.setItem('omerta_settings', JSON.stringify({ cryptoAvatar: 'eth-mainnet:0x2222222222222222222222222222222222222222:1' }));
    });
    await page.route('https://**/*', route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/community-pages.css') return route.fulfill({ contentType: 'text/css', body: require('node:fs').readFileSync(path.resolve(__dirname, '../community-pages.css'), 'utf8') });
      if (new URL(route.request().url()).hostname === 'nft-cdn.alchemy.com') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#7caeea"/></svg>' });
      if (new URL(route.request().url()).hostname === 'account-workspace.test' && ['/', '/chaster-strike'].includes(pathname)) {
        const body = require('node:fs').readFileSync(process.env.FRONTEND_HTML || path.resolve(__dirname, '../index.html'), 'utf8').replace('function publicCryptoProfileHtml', 'window.__qaCryptoProfile = publicCryptoProfileHtml; function publicCryptoProfileHtml');
        return route.fulfill({ body, contentType: 'text/html' });
      }
      if (pathname === '/api/logout') { signedIn = false; return route.fulfill({ json: { success: true } }); }
      if (pathname === '/api/me') return route.fulfill(signedIn ? { json: { steamId: '76561198000000000', username: 'Test account', balance: 1, identities: [{ provider: 'wallet', providerUserId: address, walletApp: 'metamask', displayOnProfile: false }] } } : { status: 401, json: { error: 'Sign in' } });
      if (pathname === '/api/auth/config') return route.fulfill({ json: { providers: { steam: { enabled: true }, google: { enabled: true }, wallet: { enabled: true }, kakao: { enabled: false } } } });
      if (pathname === '/api/settings') {
        if (route.request().method() === 'POST') {
          if (failSave) return route.fulfill({ status: 503, json: { error: 'Fixture save failure' } });
          savedSettings = route.request().postDataJSON().settings;
        }
        return route.fulfill({ json: { success: true, settings: savedSettings } });
      }
      if (pathname === '/api/me/backpack/nfts') { nftRequests++; return route.fulfill({ json: { items: [{ key: nftKey, name: 'Test NFT', networkLabel: 'Ethereum', imageUrl: 'https://nft-cdn.alchemy.com/fixture.png', marketplaceUrl: 'https://opensea.io', onSiteTradable: false, hidden: savedSettings.hiddenExternalItems?.includes(nftKey) }], networks: require('./crypto-profile').DEFAULT_NETWORKS.map(id => ({ id, name: require('./crypto-profile').NETWORK_LABELS[id] })), wallets: [{ address, name: 'MetaMask' }], address, configured: true, partial: false, nextCursor: null } }); }
      if (pathname === '/api/me/backpack/wax' || pathname === '/api/me/backpack/solana') return route.fulfill({ json: { items: [{ key: 'wax:atomicassets:1', name: 'Public NFT', networkLabel: 'Watch only', imageUrl: 'https://nft-cdn.alchemy.com/fixture.png', marketplaceUrl: 'https://wax.atomichub.io', onSiteTradable: false }], configured: true, watchOnly: true, partial: false, nextCursor: null } });
      if (pathname === '/api/me/backpack/steam/apps') return route.fulfill({ json: { apps: [{ appId: '730', name: 'Counter-Strike 2', count: 2, contexts: [{ id: '2', name: 'Backpack' }] }, { appId: '753', name: 'Steam', count: 4, contexts: [{ id: '6', name: 'Community' }, { id: '7', name: 'Rewards' }] }], accounts: ['76561198000000000'], steamId: '76561198000000000' } });
      if (pathname === '/api/me/backpack/steam') return route.fulfill({ json: { items: [{ key: 'steam:76561198000000000:730:2:1', name: '★ Knife', nameColor: '#8847ff', tradable: true, marketable: true, type: 'Knife', tags: [{ category: 'Type', categoryName: 'Type', value: 'Knife', name: 'Knife' }], inspectUrl: 'steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20S76561198000000000A1D123', inventoryUrl: 'https://steamcommunity.com' }, { key: 'steam:76561198000000000:730:2:2', name: 'AK-47', type: 'Rifle', tradable: false, marketable: false }], accounts: ['76561198000000000'], steamId: '76561198000000000', nextCursor: null } });
      if (pathname === '/api/integrations/downloads') return route.fulfill({ json: { packages: ['ready', 'test', 'restricted', 'developer'].map(status => ({ status, title: `${status} package`, game: 'Fixture', summary: 'Package summary', installTarget: 'index.html', steps: ['Upload'], format: 'html', downloadUrl: '/fixture-download', guideUrl: '/fixture-guide' })) } });
      return route.abort();
    });
    await page.goto('https://account-workspace.test/?nav', { waitUntil: 'domcontentloaded' });
    await page.locator('#settingsToggle').click();
    assert.equal(await page.locator('#dynamicContent > #settingsView > #settingsModal').count(), 1);
    assert.equal(await page.locator('#settingsModal').evaluate(element => getComputedStyle(element).position), 'static');
    assert.equal(await page.locator('#navigationView').isVisible(), false);
    assert.equal(await page.locator('#currentViewTitle').textContent(), 'Settings');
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
    assert.equal(await page.locator('#settingsUpcomingProviders').getByText('Microsoft', { exact: true }).isVisible(), true);
    assert.doesNotMatch(await page.locator('#settingsUpcomingProviders').textContent(), /Not added yet|Not available yet|Planned · not connected|Google|YouTube|Entra/);
    await page.locator('[data-settings-page="profile"]').click();
    assert.equal(await page.locator('#settingsNftMore').isVisible(), false);
    assert.equal(await page.locator('#settingsNftAvatar').count(), 0);
    assert.equal(await page.locator('#avatarSource').inputValue(), `nft:${nftKey}`);
    const optionThemes = await page.locator('#avatarSource option').first().evaluate(option => {
      const original = document.body.classList.contains('omerta-light-mode');
      const results = [false, true].map(light => {
        document.body.classList.toggle('omerta-light-mode', light);
        const style = getComputedStyle(option);
        return { color: style.color, background: style.backgroundColor };
      });
      document.body.classList.toggle('omerta-light-mode', original);
      return results;
    });
    assert.deepEqual(optionThemes, [
      { color: 'rgb(255, 248, 243)', background: 'rgb(32, 27, 26)' },
      { color: 'rgb(48, 37, 31)', background: 'rgb(255, 250, 245)' }
    ]);
    await page.locator('#avatarSource').selectOption('steam');
    await Promise.all([page.waitForResponse(response => new URL(response.url()).pathname === '/api/me/backpack/nfts'), page.locator('#settingsNftWallet').selectOption(address)]);
    assert.equal(await page.locator('#avatarSource').inputValue(), 'steam');
    assert.equal(await page.locator('#avatarNftOptions option').count(), 1);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const bounds = await page.locator('#settingsModal .settings-panel').boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 901);
      const overflow = await page.locator('#settingsModal .settings-body').evaluate(element => element.scrollWidth - element.clientWidth);
      assert.ok(overflow <= 1, `Settings overflow: ${overflow}`);
      const avatarBounds = await page.locator('#avatarSource').boundingBox();
      const walletBounds = await page.locator('#settingsNftWallet').boundingBox();
      assert.ok(avatarBounds.y + avatarBounds.height <= walletBounds.y, 'Avatar and wallet selector must not overlap');
      await page.locator('#saveSettings').scrollIntoViewIfNeeded();
      assert.equal(await page.locator('#saveSettings').isVisible(), true);
      if (process.env.QA_OUTPUT_DIR) await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, `settings-${width}.png`) });
    }
    await page.evaluate(() => document.getElementById('themeToggle').click());
    assert.equal(await page.locator('#settingsTagline').isVisible(), true);
    if (process.env.QA_OUTPUT_DIR) await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, 'settings-light.png') });
    await page.locator('#closeSettings').click();
    assert.equal(await page.locator('#navigationView').isVisible(), true);
    await page.locator('#tabInventory').click();
    await page.locator('[data-backpack-page="nfts"]').click();
    await page.getByText('Test NFT', { exact: true }).waitFor();
    assert.equal(await page.locator('#inventoryGrid').isVisible(), false);
    assert.equal(await page.locator('[data-backpack-page="wax"]').count(), 0);
    assert.equal(await page.locator('#nftBackpackNetwork option').count(), require('./crypto-profile').DEFAULT_NETWORKS.length + 3);
    const saveResponse = () => page.waitForResponse(response => new URL(response.url()).pathname === '/api/settings' && response.request().method() === 'POST');
    await Promise.all([saveResponse(), page.locator('[data-hide-external]').click()]);
    await page.locator('#externalInventoryGrid .external-asset').waitFor({ state: 'hidden' });
    assert.deepEqual(savedSettings.hiddenExternalItems, [nftKey]);
    assert.equal(savedSettings.cryptoAvatar, '');
    await page.locator('#externalVisibility').selectOption('hidden');
    assert.equal(await page.locator('#externalInventoryGrid h4').textContent(), '—');
    assert.equal(await page.locator('#externalInventoryGrid img').count(), 1, 'owner still receives blurred artwork');
    assert.match(await page.locator('#externalInventoryGrid .external-artwork').evaluate(el => getComputedStyle(el).filter), /blur/);
    assert.doesNotMatch(await page.locator('#externalInventoryGrid').innerHTML(), /Test NFT/);
    assert.equal(await page.locator('[data-nft-avatar]').isVisible(), false);
    await page.locator('[data-hide-external]').click();
    await page.locator('#hiddenInventoryPreview').waitFor();
    assert.equal(await page.locator('#hiddenInventoryPreview h3').textContent(), 'Test NFT');
    assert.equal(await page.locator('#hiddenPreviewQuestion').textContent(), 'Are you sure you want to un-hide this NFT?');
    await page.locator('#hiddenInventoryPreview [value="cancel"]').click();
    assert.deepEqual(savedSettings.hiddenExternalItems, [nftKey], 'preview cancel never writes visibility');
    await page.locator('[data-hide-external]').click();
    await Promise.all([saveResponse(), page.locator('#hiddenInventoryPreview [value="confirm"]').click()]);
    await page.locator('#externalInventoryGrid .external-asset').waitFor({ state: 'hidden' });
    await page.locator('#externalVisibility').selectOption('visible');
    failSave = true;
    await Promise.all([saveResponse(), page.locator('[data-hide-external]').click()]);
    await page.locator('[data-hide-external]:not([disabled])').waitFor();
    assert.equal(await page.getByText('Test NFT', { exact: true }).isVisible(), true);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('omerta_settings')).hiddenExternalItems), []);
    failSave = false;
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await page.locator('#externalBackpack').evaluate(el => el.scrollWidth - el.clientWidth <= 1));
      if (process.env.QA_OUTPUT_DIR) await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, `inventory-nft-${width}.png`) });
    }
    await page.locator('[data-backpack-page="steam"]').click();
    await page.locator('[data-steam-app="730"]').waitFor();
    await page.getByText('★ Knife', { exact: true }).waitFor();
    assert.equal(await page.locator('[data-steam-app]').count(), 2);
    assert.equal(await page.locator('#steamBackpackGame option').count(), 4);
    assert.equal(await page.locator('#steamBackpackApp').isVisible(), false);
    assert.equal(await page.locator('#externalInventoryGrid h4').first().evaluate(el => getComputedStyle(el).color), 'rgb(136, 71, 255)');
    assert.match(await page.getByRole('link', { name: 'Inspect in CS2' }).getAttribute('href'), /^steam:\/\/rungame\/730/);
    await page.locator('.inventory-extra-filters summary').click();
    await page.locator('#externalStateFilter').selectOption('tradable');
    assert.equal(await page.locator('#externalInventoryGrid .external-asset:visible').count(), 1);
    await page.locator('#externalStateFilter').selectOption('');
    await page.locator('#externalSearch').fill('AK');
    assert.equal(await page.locator('#externalInventoryGrid .external-asset:visible h4').textContent(), 'AK-47');
    await page.locator('#externalSearch').fill('');
    await page.locator('#externalSort').selectOption('name-desc');
    assert.equal(await page.locator('#externalInventoryGrid .external-asset').count(), 2);
    await page.locator('#steamBackpackGame').selectOption('753:7');
    await page.locator('#externalInventoryGrid .external-asset').first().waitFor();
    assert.equal(await page.locator('#steamBackpackContext').inputValue(), '7');
    assert.equal(await page.locator('[data-steam-app="753"]').getAttribute('aria-pressed'), 'true');
    if (process.env.QA_OUTPUT_DIR) await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, 'inventory-steam-mobile.png') });
    await page.locator('#tabDownloads').click();
    await page.getByText('ready package', { exact: true }).waitFor();
    assert.equal(await page.locator('#integrationDownloadGrid .download-card').count(), 1);
    await page.locator('#tabInventory').click();
    await page.locator('[data-backpack-page="nfts"]').click();
    await page.getByText('Test NFT', { exact: true }).waitFor();
    for (const network of ['wax', 'solana']) {
      await page.locator('#nftBackpackNetwork').selectOption(network);
      await page.locator('#externalBackpackOwner').fill(network === 'wax' ? 'test.wam' : '11111111111111111111111111111111');
      await page.locator('#reloadExternalBackpack').click();
      await page.getByText('Public NFT', { exact: true }).waitFor();
      assert.equal(await page.locator('[data-nft-avatar]').count(), 0);
      assert.match(await page.locator('#externalInventoryStatus').textContent(), /ownership is not linked/);
    }
    await page.locator('[data-backpack-page="native"]').click();
    assert.equal(await page.locator('#externalBackpack').isVisible(), false);
    const spamKey = 'eth-mainnet:0x3333333333333333333333333333333333333333:7';
    await page.evaluate(({ nftKey, spamKey }) => {
      const root = document.createElement('div');
      root.id = 'portfolioQa';
      root.style.cssText = 'position:fixed;inset:12px;z-index:999999;background:#151211;color:#eee;overflow:auto;padding:12px;box-sizing:border-box';
      const profile = { configured: true, balances: [
        { key: 'token:eth-mainnet:native', name: 'Ethereum', symbol: 'ETH', networkLabel: 'Ethereum', priceUsd: 2800.50, usdValue: 4200.75, balance: '1.5', change24h: 2.47, imageUrl: 'https://nft-cdn.alchemy.com/token.png' },
        { key: 'token:base-mainnet:native', name: 'Ethereum', symbol: 'ETH', networkLabel: 'Base', priceUsd: 2800.50, usdValue: 560.10, balance: '.2', change24h: -1.08, imageUrl: 'https://broken.invalid/token.png' },
        { key: 'token:opt-mainnet:0x4444444444444444444444444444444444444444', name: 'WAR', symbol: 'WAR', networkLabel: 'Optimism', balance: '1', defaultHidden: true, hidden: true, spamReasons: ['unpriced'] }
      ], nfts: [
        { key: nftKey, name: 'Nexus Companion', networkLabel: 'Ethereum', collection: 'Reviewed collectible', hidden: false, marketplaceUrl: 'https://opensea.io/item/ethereum/0x2222222222222222222222222222222222222222/1' },
        { key: spamKey, name: 'USDT Voucher', networkLabel: 'Ethereum', defaultHidden: true, hidden: true, spamReasons: ['scam-promotion'], imageUrl: 'https://nft-cdn.alchemy.com/spam.png' }
      ] };
      root.innerHTML = window.__qaCryptoProfile(profile, true);
      document.body.append(root);
      window.portfolioQaProfile = profile;
    }, { nftKey, spamKey });
    assert.equal(await page.locator('#portfolioQa img[src*="spam"]').count(), 1, 'hidden NFT artwork remains blurred for the owner');
    assert.doesNotMatch(await page.locator('#portfolioQa .crypto-nft-hidden').innerHTML(), /USDT Voucher/);
    assert.equal(await page.getByText('Hidden assets (2)', { exact: true }).count(), 1);
    await page.waitForFunction(() => document.querySelector('#portfolioQa .crypto-token-icon img')?.naturalWidth > 0);
    await page.locator('#portfolioQa .crypto-token-icon img[src*="broken.invalid"]').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#portfolioQa .crypto-token-icon').nth(1).textContent(), 'ETH');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.locator('#portfolioQa').evaluate(root => root.scrollWidth - root.clientWidth);
      assert.ok(overflow <= 1, `Portfolio overflow at ${width}: ${overflow}`);
      if (process.env.QA_OUTPUT_DIR) await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, `portfolio-${width}.png`) });
    }
    await page.locator('#portfolioQa .crypto-hidden > summary').click();
    const spamButton = page.locator('#portfolioQa [data-crypto-visibility="' + spamKey + '"]');
    failSave = true;
    await spamButton.click();
    await Promise.all([saveResponse(), page.locator('#hiddenInventoryPreview [value="confirm"]').click()]);
    await spamButton.waitFor();
    await page.waitForFunction(key => !document.querySelector('[data-crypto-visibility="' + key + '"]').disabled, spamKey);
    assert.ok(!savedSettings.shownExternalItems?.includes(spamKey), 'failed unhide must roll back');
    failSave = false;
    await spamButton.click();
    await Promise.all([saveResponse(), page.locator('#hiddenInventoryPreview [value="confirm"]').click()]);
    await page.getByText('Hidden assets (1)', { exact: true }).waitFor();
    assert.ok(savedSettings.shownExternalItems.includes(spamKey));
    assert.equal(await page.locator('#portfolioQa img[src*="spam"]').count(), 2, 'artwork appears only after explicit unhide');
    const publicMarkup = await page.evaluate(() => window.__qaCryptoProfile({ ...window.portfolioQaProfile, nfts: window.portfolioQaProfile.nfts.map(item => ({ ...item, hidden: true })) }, false));
    assert.doesNotMatch(publicMarkup, /USDT Voucher|WAR|Hidden assets|data-crypto-visibility/);
    await page.locator('#portfolioQa').evaluate(root => root.remove());
    await page.locator('[data-backpack-page="nfts"]').click();
    await page.getByText('Test NFT', { exact: true }).waitFor();
    await page.locator('#settingsToggle').click();
    await page.locator('[data-settings-page="connections"]').click();
    await page.locator('#logoutFromModal').click();
    await page.locator('#logoutFromModal').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#externalInventoryGrid').textContent(), '');
    assert.equal(await page.locator('#externalBackpack').isVisible(), false);
    assert.equal(await page.locator('#settingsView').isVisible(), true);
    for (const id of ['profileIdentitySettings', 'profilePrivacySettings', 'apiConnectionsSection', 'securitySettings', 'upcomingSettings']) assert.equal(await page.locator(`#${id}`).isVisible(), false, `${id} must be hidden after sign-out`);
    for (const section of ['profile', 'privacy', 'security', 'upcoming']) assert.equal(await page.locator(`[data-settings-page="${section}"]`).isVisible(), false);
    assert.equal(await page.locator('#settingsUpcomingProviders').textContent(), '');
    assert.equal(await page.locator('#steamAccountSection [data-auth-provider="google"]').isVisible(), true);
    const requestsBefore = nftRequests;
    await page.locator('#tabNavigation').click();
    assert.equal(await page.locator('#settingsView').isVisible(), false);
    await page.locator('#settingsToggle').click();
    assert.equal(await page.locator('#localLoginInput').isVisible(), true);
    assert.equal(await page.locator('#saveSettings').isVisible(), false);
    await page.locator('[data-settings-page="preferences"]').click();
    assert.equal(await page.locator('#preferencesSettings').isVisible(), true);
    assert.equal(await page.locator('#saveSettings').isVisible(), true);
    assert.equal(nftRequests, requestsBefore, 'Guest settings must not request account collectibles');
    await page.goto('https://account-workspace.test/?settings', { waitUntil: 'domcontentloaded' });
    await page.locator('#localLoginInput').waitFor();
    assert.equal(await page.locator('#settingsView').isVisible(), true);
    assert.equal(await page.locator('#navigationView').isVisible(), false);
    assert.equal(await page.locator('#currentViewTitle').textContent(), 'Settings');
    assert.deepEqual(errors, []);
    let restrictedRequests = 0;
    page.on('request', request => { if (/\/api\/(chasterstrike|locked-launch|chaster\/locks)/.test(request.url())) restrictedRequests++; });
    for (const route of ['?chaster-strike', 'chaster-strike']) {
      await page.goto('https://account-workspace.test/' + route, { waitUntil: 'domcontentloaded' });
      await page.locator('#gameDetailContent').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#serverSection').isVisible(), false);
      assert.equal(await page.locator('.chasterstrike-shell, #strikeOpenSettings, #lockedLaunchPanel').count(), 0);
      assert.equal(await page.locator('#serverList').textContent(), '');
      assert.equal(await page.locator('#serverSectionTitle').textContent(), '');
    }
    assert.equal(restrictedRequests, 0, 'SFW deep links must not fetch adult game data');
    console.log('Account workspace: in-window routing, desktop/mobile bounds, shared edits, connection labels, guest visibility and backpack separation passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
