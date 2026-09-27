'use strict';
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  try {
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    let reads = 0;
    let failureStatus = 0;
    let saved = 0;
    let setupFailure = false;
    const fixture = { selfLock: true, role: 'wearer', lock: { id: 'fixture', title: 'Self-lock' }, session: { config: { preset: 'balanced' } }, readiness: { steam: { linked: true, username: 'mobs2r', idSuffix: '3241' }, resolverConfigured: true, automationEnabled: true, matchHistoryConnected: true }, analyses: [{ playerName: 'Fixture', mapName: 'de_mirage', actionStatus: 'applied', appliedActions: [{ name: 'add_time', seconds: 180 }], appliedAt: '2026-09-27T18:00:00Z' }] };
    fixture.readiness.resolverOnline = true;
    await page.route('https://**/*', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/chasterstrike/extension/steam-connection') {
        const body = route.request().postDataJSON();
        assert.equal(body.mainToken, 'fixture-main-token');
        assert.equal(body.steamId, '76561199041513241');
        if (setupFailure) return route.fulfill({ status: 400, json: { error: 'Steam rejected these codes.' } });
        saved++;
        fixture.readiness.steamId = body.steamId;
        return route.fulfill({ json: { success: true, message: 'Steam match access verified and saved.' } });
      }
      if (url.pathname === '/api/chasterstrike/extension/session') {
        assert.equal(route.request().postDataJSON().mainToken, 'fixture-main-token');
        reads++;
        return failureStatus ? route.fulfill({ status: failureStatus, json: { error: 'Status unavailable' } }) : route.fulfill({ json: fixture });
      }
      if (url.pathname === '/') return route.fulfill({ path: path.join(__dirname, 'extension-main.html'), contentType: 'text/html' });
      const file = { 'extension.css': 'extension.css', 'main.js': 'extension-main.js' }[url.pathname.split('/').pop()];
      if (file) return route.fulfill({ path: path.join(__dirname, file), contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript' });
      return route.abort();
    });
    await page.goto('https://strike.test/#' + encodeURIComponent(JSON.stringify({ mainToken: 'fixture-main-token' })));
    await page.getByText('Ready for verified matches').waitFor();
    assert.equal(await page.locator('header, .mast, .mark').count(), 0);
    assert.deepEqual(await page.locator('body').evaluate(body => ({ color: getComputedStyle(body).backgroundColor, image: getComputedStyle(body).backgroundImage })), { color: 'rgb(47, 44, 59)', image: 'none' });
    assert.deepEqual(await page.locator('#app').evaluate(panel => ({ color: getComputedStyle(panel).backgroundColor, image: getComputedStyle(panel).backgroundImage })), { color: 'rgb(31, 29, 43)', image: 'none' });
    assert.equal(new URL(page.url()).hash, '');
    assert.match(await page.locator('.session-role').textContent(), /Self-Lock/);
    assert.match(await page.locator('.history').textContent(), /\+3 min applied/);
    assert.equal(await page.getByRole('link', { name: /Open Match Console/ }).getAttribute('href'), 'https://omerta.chat/?chaster-strike');
    assert.equal(await page.locator('footer a').filter({ hasText: 'Atlantis' }).count(), 0);
    await page.locator('#roleView').selectOption('keyholder');
    assert.match(await page.locator('#viewNote').textContent(), /does not grant/);
    await page.locator('#refreshSession').click();
    await page.waitForFunction(() => document.querySelector('#refreshSession')?.disabled === false);
    assert.equal(reads, 2);
    assert.equal(await page.locator('#roleView').inputValue(), 'keyholder');
    for (const width of [1200, 390]) {
      await page.setViewportSize({ width, height: 1100 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      const brands = await page.locator('.footer-brands').boundingBox();
      const links = await page.locator('.site-footer nav').boundingBox();
      const panel = await page.locator('#app').boundingBox();
      assert.ok(panel.width >= width - 58, 'Extension fills the available iframe width');
      assert.ok(Math.abs(brands.x - links.x) < 1 && Math.abs(brands.width - links.width) < 1, 'Brand and link rows share both edges');
      assert.ok(Math.abs(brands.x - panel.x) < 1, 'Footer starts at the panel edge');
      if (process.env.QA_OUTPUT_DIR) await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, `strike-${width}.png`), fullPage: true });
    }
    assert.deepEqual(errors, []);
    await page.locator('#steamId').fill('76561199041513241');
    await page.locator('#gameAuthCode').fill('private-fixture-code');
    await page.locator('#latestShareCode').fill('CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx');
    await page.locator('#refreshSession').click();
    await page.waitForFunction(() => document.querySelector('#refreshSession')?.disabled === false);
    assert.equal(await page.locator('#gameAuthCode').inputValue(), 'private-fixture-code', 'Refresh preserves an unfinished form');
    setupFailure = true;
    await page.locator('#saveMatchSetup').click();
    await page.getByText('Steam rejected these codes.').waitFor();
    assert.equal(saved, 0);
    setupFailure = false;
    await page.locator('#saveMatchSetup').click();
    await page.getByText('Steam match access verified and saved.').waitFor();
    assert.equal(saved, 1);
    assert.equal(await page.locator('#gameAuthCode').inputValue(), '');
    assert.equal(await page.locator('#latestShareCode').inputValue(), '');
    assert.equal(await page.locator('#steamId').getAttribute('readonly'), '');
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    fixture.role = 'keyholder'; fixture.selfLock = false;
    await page.locator('#refreshSession').click();
    await page.getByText('The wearer connects their Steam match history from this page. Their private codes are never shown to holders.').waitFor();
    assert.equal(await page.locator('#matchSetup').count(), 0);
    fixture.role = 'wearer'; fixture.selfLock = true;
    failureStatus = 500;
    await page.goto('https://strike.test/?failure=500#' + encodeURIComponent(JSON.stringify({ mainToken: 'fixture-main-token' })));
    await page.getByRole('button', { name: 'Try again' }).waitFor();
    assert.doesNotMatch(await page.locator('#app').textContent(), /fresh token/);
    failureStatus = 0;
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByText('Ready for verified matches').waitFor();
    failureStatus = 401;
    await page.goto('https://strike.test/?failure=401#' + encodeURIComponent(JSON.stringify({ mainToken: 'fixture-main-token' })));
    await page.getByText(/for a fresh token/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Try again' }).count(), 0);
    console.log('Extension: responsive layout, self-lock perspectives, explicit applied time, refresh and public links passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
