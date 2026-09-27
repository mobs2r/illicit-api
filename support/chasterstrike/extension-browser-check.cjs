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
    const fixture = { selfLock: true, role: 'wearer', lock: { id: 'fixture', title: 'Self-lock' }, session: { config: { preset: 'balanced' } }, readiness: { steam: { linked: true, username: 'mobs2r', idSuffix: '3241' }, resolverConfigured: true, automationEnabled: true, matchHistoryConnected: true }, analyses: [{ playerName: 'Fixture', mapName: 'de_mirage', actionStatus: 'applied', appliedActions: [{ name: 'add_time', seconds: 180 }], appliedAt: '2026-09-27T18:00:00Z' }] };
    await page.route('https://**/*', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/chasterstrike/extension/session') {
        assert.equal(route.request().postDataJSON().mainToken, 'fixture-main-token');
        reads++; return route.fulfill({ json: fixture });
      }
      if (url.pathname === '/') return route.fulfill({ path: path.join(__dirname, 'extension-main.html'), contentType: 'text/html' });
      const file = { 'extension.css': 'extension.css', 'main.js': 'extension-main.js' }[url.pathname.split('/').pop()];
      if (file) return route.fulfill({ path: path.join(__dirname, file), contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript' });
      return route.abort();
    });
    await page.goto('https://strike.test/#' + encodeURIComponent(JSON.stringify({ mainToken: 'fixture-main-token' })));
    await page.getByText('Ready for verified matches').waitFor();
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
      if (process.env.QA_OUTPUT_DIR) await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, `strike-${width}.png`), fullPage: true });
    }
    assert.deepEqual(errors, []);
    console.log('Extension: responsive layout, self-lock perspectives, explicit applied time, refresh and public links passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
