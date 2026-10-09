'use strict';
// Crypto ball donations: coin picker, log slider, quote with QR and wallet
// link, automatic payment detection, confirmations and minting, and the
// browser-wallet path that switches network and sends the exact amount.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
const { CHAINS } = require('./crypto-donations');

const ADDRESS = '0xE7e7f86B917CCE369991d0DA51D61b3e183C9718';
const chains = Object.fromEntries(Object.entries(CHAINS).map(([id, c]) => [id, {
  id, symbol: c.symbol, name: c.name, kind: c.kind, network: c.network || id, chainId: c.chainId || null, token: c.token || null,
  decimals: c.decimals, address: c.kind === 'btc' ? 'bc1qexample' : c.kind === 'sol' ? 'So1anaExample' : ADDRESS,
  confirmations: c.confirmations, rewardItemId: c.itemId, autoDetect: c.kind !== 'evm'
}]));

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const intents = [];
    const claims = [];
    let detects = 0;
    let claimReplies = [];
    await page.clock.install();
    await page.clock.resume();
    await page.addInitScript(() => {
      localStorage.setItem('crabcoin_token', 'fixture');
      const calls = [];
      window.__walletCalls = calls;
      let chainId = '0x1';
      window.ethereum = {
        async request({ method, params }) {
          calls.push({ method, params });
          if (method === 'eth_requestAccounts') return ['0x2222222222222222222222222222222222222222'];
          if (method === 'eth_chainId') return chainId;
          if (method === 'wallet_switchEthereumChain') {
            if (!window.__walletAdded) throw Object.assign(new Error('Unrecognized chain'), { code: 4902 });
            chainId = params[0].chainId;
            return null;
          }
          if (method === 'wallet_addEthereumChain') { window.__walletAdded = true; chainId = params[0].chainId; return null; }
          if (method === 'eth_sendTransaction') return '0x' + 'e'.repeat(64);
          throw new Error('unexpected ' + method);
        }
      };
    });
    await page.route('https://**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.hostname === 'donate.test' && url.pathname === '/') return route.fulfill({ path: path.resolve(__dirname, '../index.html'), contentType: 'text/html' });
      if (url.pathname === '/community-qol.js') return route.fulfill({ path: path.resolve(__dirname, 'community-qol-client.js'), contentType: 'text/javascript' });
      if (url.pathname === '/qrcode.js') return route.fulfill({ path: path.resolve(__dirname, 'vendor/qrcode-generator.js'), contentType: 'text/javascript' });
      if (url.pathname === '/community-pages.css') return route.fulfill({ path: path.resolve(__dirname, '../community-pages.css'), contentType: 'text/css' });
      if (url.pathname === '/api/me') return route.fulfill({ json: { steamId: '76561198000000000', uid: 1, username: 'Fixture', balance: 1 } });
      if (url.pathname === '/api/public/crypto-donations/config') return route.fulfill({ json: { minimumUsd: 2, maximumUsd: 1000, chains } });
      if (url.pathname === '/api/public/crypto-donations/prices') return route.fulfill({ json: { prices: { eth: '2500', usdc: '1', avax: '25', btc: '60000', sol: '150', pol: '0.5', ape: '1.25' } } });
      if (url.pathname === '/api/me/crypto-donations/intents') {
        const body = request.postDataJSON();
        intents.push(body);
        const c = chains[body.chain];
        const atomic = BigInt(Math.round((body.amountUsd + 0.1) * 1e6)) * (c.decimals === 6 ? 1n : 10n ** BigInt(c.decimals - 6)) / (body.chain === 'avax' ? 25n : 1n) + 7n;
        const whole = atomic / 10n ** BigInt(c.decimals);
        const frac = (atomic % 10n ** BigInt(c.decimals)).toString().padStart(c.decimals, '0').replace(/0+$/, '');
        return route.fulfill({ json: { ...c, intentId: `00000000-0000-4000-8000-00000000000${intents.length}`, chain: body.chain, amountUsd: body.amountUsd.toFixed(2), exactAmount: `${whole}.${frac}`, expectedAtomic: atomic.toString(), expiresAt: new Date(Date.now() + 30 * 60000).toISOString() } });
      }
      if (url.pathname === '/api/me/crypto-donations/detect') {
        detects++;
        return route.fulfill({ json: detects < 2 ? { found: false } : { found: true, transactionId: '0x' + 'd'.repeat(64) } });
      }
      if (url.pathname === '/api/me/crypto-donations/claim') {
        claims.push(request.postDataJSON());
        const reply = claimReplies.shift() || { status: 200, json: { success: true, rewardItemId: 'usdcBall' } };
        return route.fulfill(reply);
      }
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
      return route.abort();
    });
    await page.goto('https://donate.test/?donate', { waitUntil: 'domcontentloaded' });

    // Seven coins, every one a donation-only ball.
    await page.locator('#cryptoCoinPicker [data-crypto-coin]').nth(6).waitFor();
    assert.equal(await page.locator('#cryptoCoinPicker [data-crypto-coin]').count(), 7);
    assert.match(await page.locator('#cryptoWalletRows').innerText(), /ETH · AVAX · POL · USDC · APE/);

    // Slider is logarithmic and snaps; presets and the exact field stay in sync.
    await page.locator('#cryptoDonationSlider').fill('0');
    assert.equal(await page.locator('#cryptoDonationUsdLabel').innerText(), '$2.00');
    await page.locator('#cryptoDonationSlider').fill('1000');
    assert.equal(await page.locator('#cryptoDonationUsdLabel').innerText(), '$1000.00');
    await page.locator('#cryptoDonationSlider').fill('500');
    assert.equal(await page.locator('#cryptoDonationUsdLabel').innerText(), '$45.00');
    await page.locator('[data-crypto-usd="25"]').click();
    assert.equal(await page.locator('#cryptoDonationUsdAmount').inputValue(), '25.00');
    assert.equal(await page.locator('#cryptoDonationSlider').inputValue(), String(Math.round(1000 * Math.log(12.5) / Math.log(500))));

    // USDC: live estimate, quote, QR, wallet link, then automatic detection.
    await page.locator('[data-crypto-coin="usdc"]').click();
    await page.getByText('≈ 25 USDC · mints a USDC Ball').waitFor();
    assert.equal(await page.locator('#cryptoDonateBtn').innerText(), 'Donate $25.00 in USDC');
    await page.locator('#cryptoDonateBtn').click();
    await page.locator('#cryptoDonationClaimPanel:not([hidden])').waitFor();
    assert.deepEqual(intents[0], { chain: 'usdc', amountUsd: 25 });
    await page.locator('#cryptoDonationQr svg').waitFor();
    if (process.env.SCREENSHOT_DIR) await page.locator('#donationsView').screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'donate-desktop.png') });
    const href = await page.locator('#cryptoDonationOpenWallet').getAttribute('href');
    assert.equal(href, `ethereum:${CHAINS.usdc.token}@1/transfer?address=${ADDRESS}&uint256=25100007`);
    assert.match(await page.locator('#cryptoDonationExactAmount').innerText(), /^25\.100007 USDC$/);
    assert.match(await page.locator('#cryptoDonationCountdown').innerText(), /Expires in (29|30):/);
    claimReplies = [{ status: 202, json: { pending: true, confirmations: 3, requiredConfirmations: 12 } }];
    await page.clock.fastForward(16000);
    assert.equal(detects, 1);
    await page.clock.fastForward(15000);
    await page.getByText('Confirming on chain: 3 of 12').waitFor();
    assert.equal(claims[0].transactionId, '0x' + 'd'.repeat(64));
    await page.clock.fastForward(15000);
    await page.getByText('USDC Ball minted to your inventory.', { exact: false }).first().waitFor();
    assert.equal(await page.locator('#cryptoDonationSteps li.done').count(), 4);

    // AVAX via the browser wallet: adds Avalanche, switches, sends the exact wei.
    await page.locator('[data-crypto-coin="avax"]').click();
    await page.locator('[data-crypto-usd="10"]').click();
    await page.locator('#cryptoDonateBtn').click();
    await page.locator('#cryptoDonationQuoteTitle', { hasText: 'AVAX' }).waitFor();
    await page.locator('#cryptoDonationWalletBtn:not([hidden])').waitFor();
    const avaxHref = await page.locator('#cryptoDonationOpenWallet').getAttribute('href');
    assert.match(avaxHref, /^ethereum:0xE7e7f86B917CCE369991d0DA51D61b3e183C9718@43114\?value=\d+$/);
    claimReplies = [{ status: 200, json: { success: true, rewardItemId: 'avalancheBall' } }];
    await page.locator('#cryptoDonationWalletBtn').click();
    await page.getByText('Transaction sent.', { exact: false }).first().waitFor();
    const calls = await page.evaluate(() => window.__walletCalls);
    assert.deepEqual(calls.map(call => call.method), ['eth_requestAccounts', 'eth_chainId', 'wallet_switchEthereumChain', 'wallet_addEthereumChain', 'eth_sendTransaction']);
    const sent = calls.at(-1).params[0];
    assert.equal(sent.to, ADDRESS);
    assert.equal(BigInt(sent.value).toString(), avaxHref.split('value=')[1]);
    await page.clock.fastForward(2000);
    await page.getByText('Avalanche Ball minted to your inventory.', { exact: false }).first().waitFor();
    assert.equal(claims.at(-1).transactionId, '0x' + 'e'.repeat(64));

    // A quote in progress survives a reload and resumes watching.
    await page.locator('[data-crypto-coin="btc"]').click();
    await page.locator('#cryptoDonateBtn').click();
    await page.locator('#cryptoDonationQuoteTitle', { hasText: 'BTC' }).waitFor();
    assert.match(await page.locator('#cryptoDonationOpenWallet').getAttribute('href'), /^bitcoin:bc1qexample\?amount=/);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#cryptoDonationClaimPanel:not([hidden])').waitFor();
    assert.match(await page.locator('#cryptoDonationQuoteTitle').innerText(), /in BTC → Bitcoin Ball/);
    assert.equal(await page.locator('[data-crypto-coin="btc"]').getAttribute('aria-checked'), 'true');

    // Phone width: no horizontal scroll.
    await page.setViewportSize({ width: 375, height: 800 });
    assert.equal(await page.evaluate(() => document.getElementById('donationsView').scrollWidth <= document.getElementById('donationsView').clientWidth + 1), true);
    if (process.env.SCREENSHOT_DIR) await page.locator('#cryptoDonate').screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'donate-phone.png') });
    assert.deepEqual(errors, []);
    console.log('Crypto donations: 7 donation-only balls, log slider, USDC auto-detect → confirm → mint, AVAX wallet send, resume after reload.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
