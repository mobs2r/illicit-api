const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(12000);
    let signedIn = false;
    let extra = null;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://**/*', route => {
      const url = new URL(route.request().url());
      const pathname = url.pathname;
      if (url.hostname === 'account-first.test' && pathname === '/') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8') });
      if (pathname === '/api/auth/config') return route.fulfill({ json: { providers: { local: { enabled: true }, steam: { enabled: true }, xbox: { enabled: true } }, registration: { method: 'email_password', socialCreatesAccount: false }, recovery: { emailEnabled: true } } });
      if (pathname === '/api/auth/local') { signedIn = true; return route.fulfill({ json: { success: true, token: 'fixture-session' } }); }
      if (pathname === '/api/me') return route.fulfill(signedIn ? { json: { steamId: 'local:11111111-1111-4111-8111-111111111111', username: 'Alyx', email: 'primary@example.test', hasPassword: true, balance: 0, identities: [] } } : { status: 401, json: { error: 'Sign in' } });
      if (pathname === '/api/settings') return route.fulfill({ json: { settings: {} } });
      if (pathname === '/api/me/recovery') return route.fulfill({ json: { emailEnabled: true, email: 'p***@example.test', maxEmails: 10, unusedCodes: 2, emails: extra ? [extra] : [] } });
      if (pathname === '/api/me/recovery-emails') { extra = { id: '10000000-0000-4000-8000-000000000001', email: route.request().postDataJSON().email, verified: false }; return route.fulfill({ json: { success: true, id: extra.id } }); }
      if (pathname.endsWith('/verify')) { assert.equal(route.request().postDataJSON().code, '123456'); extra.verified = true; return route.fulfill({ json: { success: true } }); }
      if (pathname.startsWith('/api/me/recovery-emails/') && route.request().method() === 'DELETE') { extra = null; return route.fulfill({ json: { success: true } }); }
      return route.abort();
    });
    await page.goto('https://account-first.test/?nav', { waitUntil: 'domcontentloaded' });
    await page.locator('#settingsToggle').click();
    await page.locator('#localLoginInput').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#steamAccountSection [data-auth-provider="xbox"]').isVisible(), false, 'Social login starts collapsed');
    await page.locator('#steamAccountSection .auth-more-panel summary').click();
    await page.locator('#steamAccountSection [data-auth-provider="xbox"]').waitFor({ state: 'visible' });
    await page.locator('#localLoginInput').fill('primary@example.test');
    await page.locator('#localPasswordInput').fill('fixture-password');
    await page.locator('#localLoginBtn').click();
    await page.locator('#saveAccountCredentialsBtn').waitFor({ state: 'attached' });
    await page.locator('[data-settings-page="security"]').click();
    const manager = page.locator('#accountSecurityFields .recovery-email-manager');
    await manager.locator('input[name="email"]').waitFor();
    await manager.locator('input[name="email"]').fill('backup@example.test');
    await manager.getByRole('button', { name: 'Send Code' }).click();
    await manager.locator('[data-recovery-code]').waitFor();
    await manager.locator('[data-recovery-code]').fill('123456');
    await manager.getByRole('button', { name: 'Verify', exact: true }).click();
    await manager.getByText('✓ Verified', { exact: true }).waitFor();
    if (process.env.QA_OUTPUT_DIR) {
      await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, 'recovery-emails-desktop.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: path.join(process.env.QA_OUTPUT_DIR, 'recovery-emails-mobile.png') });
    }
    await manager.getByRole('button', { name: 'Remove recovery email' }).click();
    await manager.getByText('backup@example.test').waitFor({ state: 'detached' });
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log('Account-first browser check passed: local sign-in, collapsed linked sign-in, add/verify/remove recovery email, desktop/mobile.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
