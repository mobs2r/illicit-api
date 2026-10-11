// Optional browser regression: a drawing larger than one server batch remains one user action.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');

(async () => {
  const base = `http://127.0.0.1:${34000 + (process.pid % 1000)}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'), windowsHide: true,
    env: { ...process.env, NODE_ENV: 'development', PORT: new URL(base).port,
      API_BASE_URL: base, FRONTEND_URL: base,
      DATABASE_URL: 'postgresql://invalid:invalid@127.0.0.1:1/invalid', SUPABASE_DB_URL: '' },
    stdio: 'ignore'
  });
  let browser;
  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try { await fetch(base + '/arcade-lab/place'); ready = true; break; }
      catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.ok(ready, 'fixture server started');
    browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' }) });
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const batches = [];
    await page.addInitScript(() => {
      const pending = Array.from({ length: 70 }, (_, i) => ({
        x: 1000 + i, y: 2000, color: '#12AB34',
        receipt: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      }));
      sessionStorage.setItem('omerta-place-world-pending:main:fixture', JSON.stringify(pending));
    });
    await page.route('https://tiles.example.test/**', route => route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>'
    }));
    await page.route('**/api/place/world/**', route => {
      if (new URL(route.request().url()).pathname !== '/api/place/world/config') return route.fulfill({ json: { pixel: null } });
      return route.fulfill({ json: { size: 3072000, price: 1, tileUrl: 'https://tiles.example.test/{z}/{x}/{y}.png', canvases: ['main'] } });
    });
    await page.route('**/api/place/world', route => route.fulfill({ json: { pixels: [], truncated: false } }));
    await page.route('**/api/place/world/batch', route => {
      const pixels = route.request().postDataJSON().pixels;
      batches.push(pixels.length);
      assert.ok(pixels.length <= 64);
      return route.fulfill({ json: { results: pixels.map(pixel => ({ receipt: pixel.receipt, ok: true })), new_balance: 1000 - batches.reduce((a, b) => a + b, 0) } });
    });
    await page.goto(base + '/arcade-lab/place');
    await page.evaluate(() => window.postMessage({ type: 'omerta-arcade-context', token: 'fixture-token', account: 'fixture', active: true, locale: 'uk' }, location.origin));
    await page.locator('#placeConfirm:enabled').waitFor();
    assert.match(await page.locator('#placeConfirm').textContent(), / 70$/);
    // The coin image, or the 🪙 it falls back to when the image host is unreachable.
    assert.ok(await page.locator('#placeConfirm img.coin-img').count() === 1 || /🪙/.test(await page.locator('#placeConfirm').textContent()));
    assert.equal(await page.locator('#placeRules').textContent(), 'Правила й керування');
    await page.evaluate(() => window.postMessage({ type: 'omerta-arcade-context', token: 'fixture-token', account: 'fixture', active: true, locale: 'en' }, location.origin));
    await page.waitForFunction(() => document.getElementById('placeRules')?.textContent === 'Rules & Controls');
    await page.evaluate(() => window.postMessage({ type: 'omerta-arcade-context', token: 'fixture-token', account: 'fixture', active: true, locale: 'uk' }, location.origin));
    await page.waitForFunction(() => document.getElementById('placeRules')?.textContent === 'Правила й керування');
    assert.equal(await page.locator('.leaflet-control-attribution').count(), 0);
    assert.equal(await page.locator('.map-credits a').count(), 2);
    if (await page.locator('#placeRulesDialog').evaluate(dialog => dialog.open))
      await page.locator('#closePlaceRules').click();
    await page.locator('#placeConfirm').click();
    await page.getByText('Paint confirmed.').waitFor();
    assert.deepEqual(batches, [64, 6]);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('omerta-place-world-pending:main:fixture')), null);
    assert.deepEqual(errors, []);
    await page.goto(base);
    await page.locator('#assistantToggle').click();
    for (const width of [1200, 430]) {
      await page.setViewportSize({ width, height: 800 });
      const guide = await page.locator('.assistant-composer').evaluate(row => {
        const input = row.querySelector('input').getBoundingClientRect();
        const send = row.querySelector('button').getBoundingClientRect();
        const panel = row.closest('.assistant-panel').getBoundingClientRect();
        return { inputRight: input.right, sendLeft: send.left, sendRight: send.right, panelRight: panel.right };
      });
      assert.ok(guide.inputRight + 2 <= guide.sendLeft, `guide input stays clear of Send at ${width}px`);
      assert.ok(guide.sendRight <= guide.panelRight, `Send stays inside the guide panel at ${width}px`);
    }
    console.log('Place and Alyx browser checks passed: 70 pixels in two bounded batches, localized controls, relocated credits, and non-overlapping composer.');
  } finally {
    await browser?.close();
    child.kill();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
