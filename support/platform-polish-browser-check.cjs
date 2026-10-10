// Fixture-only browser acceptance checks. No production API or account writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '../../arcade-qa/node_modules/playwright');

const workspace = path.resolve(__dirname, '../..');
const avatar = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="#273739"/><circle cx="64" cy="64" r="46" fill="#ec9279"/><circle cx="50" cy="53" r="5"/><circle cx="78" cy="53" r="5"/><path d="M43 77Q64 93 85 77" fill="none" stroke="#273739" stroke-width="5"/></svg>');
const identities = [
  { provider: 'steam', providerUserId: '76561198000000001', username: 'Night Reader', displayOnProfile: true },
  { provider: 'twitch', providerUserId: 'nightreader', username: 'nightreader', profileUrl: 'https://www.twitch.tv/nightreader', displayOnProfile: true },
  { provider: 'github', providerUserId: 'nightreader', username: 'nightreader', profileUrl: 'https://github.com/nightreader', displayOnProfile: true },
  { provider: 'discord', providerUserId: '111111111111111111', username: 'private-discord', displayOnProfile: false },
  { provider: 'local', providerUserId: 'private@example.invalid', username: 'private@example.invalid', displayOnProfile: false },
];
const player = { steam_id: '76561198000000001', uid: 42, username: 'Night Reader', avatar, balance: 426.5, b1_count: 24, item_count: 37, season_score: 87,
  sar_level: 12, coin_bonus_percent: 3.6, profile_name_color: '#ec9279', profile_name_font: 'monospace', profile_tagline: 'One coin, many worlds.', joined_at: '2026-08-01',
  profile_bio: 'Building small worlds, one pixel at a time.', profile_cover: 'aurora', profile_website: 'https://example.com/', identities,
  public_activity: true, public_inventory: true, presence: { game: { name: 'Minecraft', gameId: 'minecraft' } }, typing_best_wpm: 96, chess_wins: 3, place_pixels: 124 };
const others = [
  { ...player, steam_id: 'qa-monster', uid: 43, username: 'SomeKindOfMonstr', balance: 690, season_score: 132, profile_name_color: '#a7c8a5', profile_tagline: 'Another round?', presence: {} },
  { ...player, steam_id: 'qa-private', uid: 44, username: 'Quiet Player', balance: 215, item_count: null, season_score: 0, public_activity: false, public_inventory: false, identities: [], profile_website: '', profile_tagline: '', presence: {} },
];
const players = [player, ...others];
const me = { ...player, steamId: player.steam_id, b1Count: 24, b1BonusPercent: 2.4, sarLevel: 12, sarBonusPercent: 1.2, arcadeBonusPercent: 3.6, profileUsername: 'night-reader', profileTagline: player.profile_tagline, profileBio: player.profile_bio, profileCover: 'aurora', provider: 'steam', identities };
const stats = { typing_runs: 12, typing_best_wpm: 96, typing_average_accuracy: 98.4, chess_games: 6, chess_wins: 3, chess_draws: 1, place_pixels: 124 };
const config = { providers: { steam: { enabled: true }, twitch: { enabled: true }, github: { enabled: true }, local: { enabled: true }, discord: { enabled: false }, psn: { enabled: true, manualOnly: true } } };
const report = { generatedAt: new Date().toISOString(), builds: [] };
const capture = !process.env.QA_NO_CAPTURE;
const outputDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'platform-polish-'));
console.log('Screenshots:', outputDir);

function profileFor(id) {
  return players.find(p => [p.steam_id, String(p.uid), p.username, 'night-reader'].includes(decodeURIComponent(id))) || player;
}
function apiResponse(url) {
  const pathname = url.pathname;
  if (pathname === '/api/auth/config') return config;
  if (pathname.includes('/auth/session')) return {};
  if (pathname === '/api/me') return me;
  if (pathname === '/api/public/leaderboard') return players;
  if (pathname === '/api/public/global-stats') return { total_users: 4, total_coins: 1331.5, total_b1: 72, total_items_minted: 111, total_donations: 20, total_lottery: 30 };
  if (pathname.startsWith('/api/public/profile/')) {
    const p = profileFor(pathname.split('/').at(-1));
    return { player: p, stats: p.public_activity === false ? {} : stats, privacy: { publicActivity: p.public_activity, publicInventory: p.public_inventory }, identities: p.identities, inventory: [], loadout: {}, presence: p.presence, apiConnections: [] };
  }
  if (/\/api\/library\/.*\/metadata/.test(pathname)) return { description: 'Build, explore, and survive in a block-built world. Gather friends and make something of your own.', developer: 'Mojang Studios', publisher: 'Xbox Game Studios', genres: ['Sandbox', 'Survival'], source: 'Minecraft', sourceUrl: 'https://www.minecraft.net/', videos: [{ youtube: 'MmB9b5njVbA' }], screenshots: [{ url: url.origin + '/assets/library/minecraft.jpg', thumbnail: url.origin + '/assets/library/minecraft.jpg' }] };
  if (/\/api\/library\/.*\/players/.test(pathname)) return { players: [{ ...others[0], friend: true, avatar: url.origin + '/qa-avatar.svg' }, { ...player, friend: false, avatar: url.origin + '/qa-avatar.svg' }] };
  if (pathname === '/api/friends') return { friends: [others[0]], pendingIncoming: [], pendingOutgoing: [] };
  if (pathname.includes('/friends')) return { success: true };
  if (pathname === '/api/chat/resolve-user') { const p = profileFor(url.searchParams.get('q')); return { user: { steamId: p.steam_id, username: p.username, avatar: p.avatar, uid: p.uid } }; }
  if (pathname.includes('/chat')) return { messages: [], threads: [], users: [], emotes: [], cursor: null };
  if (pathname.includes('/inventory') || pathname.includes('/leaderboard') || pathname.includes('/trade/offers')) return [];
  if (pathname.includes('/settings')) return { settings: {} };
  return {};
}

async function serve(root, name) {
  const atlantis = name === 'atlantis' ? require(path.join(root, 'support/atlantis-interface')) : null;
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/qa-avatar.svg') { res.writeHead(200, {'Content-Type':'image/svg+xml'}); return res.end(decodeURIComponent(avatar.split(',')[1])); }
    if (pathname === '/atlantis-icon.svg' && atlantis) { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); return res.end(atlantis.icon); }
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (error, data) => {
      if (error) { res.writeHead(404); return res.end(); }
      const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }[path.extname(file)] || 'application/octet-stream';
      if (atlantis && pathname === '/community-pages.css') data = atlantis.tintCss(data.toString());
      if (file.endsWith('index.html')) {
        data = (atlantis ? atlantis.render(data.toString()) : data.toString()).replace('    function switchTab(tabName, options = {}) {', `
    window.__socialQa = {
      switchTab, renderPlayerList, openPublicProfile, closePublicProfile, activateArcadePanel, renderHomeProfile, loadAllPlayers,
      setUser(user, settings = {}) { currentUser = user; userSettings = {...userSettings, ...settings}; updateSteamUI(); updateStatusBar(); refreshAuthLockedTabs(); refreshCommunityChatControls(); renderHomeProfile(); },
      setPlayers(list) { allPlayersData = list; renderPlayerList(list); document.getElementById('playerSearch')?.addEventListener('input', handlePlayerSearch); },
      setSort(mode) { leaderboardSortMode = mode; renderPlayerList(allPlayersData); },
      setAuth(config) { authConfig = {...authConfig, ...config}; authConfigValidated = true; refreshHomeServices(); },
      signedIn() { return !!currentUser; },
      chatState() { return { channel: communityChatChannel, user: communityChatDmUser, account: currentUser?.steamId, token: Boolean(getSessionToken()) }; },
    };
    function switchTab(tabName, options = {}) {`);
      }
      res.writeHead(200, { 'Content-Type': type }); res.end(data);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise(resolve => server.close(resolve)) };
}

async function runBuild(browser, name, dir) {
  const entry = { name, checks: [], errors: [], requests: [], screenshots: [] };
  report.builds.push(entry);
  const server = await serve(path.resolve(workspace, dir), name);
  const buildConfig = name === 'atlantis' ? {providers:Object.fromEntries(Object.entries(config.providers).filter(([key]) => ['steam','google','discord','twitch','local'].includes(key)))} : config;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => entry.errors.push(error.message));
  await context.route('**/api/**', route => {
    const url = new URL(route.request().url());
    entry.requests.push({ path: url.pathname + url.search, method: route.request().method() });
    return route.fulfill({ json: url.pathname === '/api/auth/config' ? buildConfig : apiResponse(url) });
  });
  await context.route('**/*', route => {
    const request = route.request();
    if (request.url().includes('/api/')) return route.fallback();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return route.fulfill({ status: 403, body: 'Fixture QA blocks writes.' });
    return new URL(request.url()).origin === new URL(server.url).origin ? route.continue() : route.abort();
  });
  await page.routeWebSocket('**/*', socket => socket.close());
  const check = async (label, action) => {
    try { await action(); entry.checks.push({ label, passed: true }); console.log(`${name}: PASS ${label}`); }
    catch (error) { const state = await page.evaluate(() => ({chat:window.__socialQa?.chatState(),url:location.href,focus:document.activeElement?.tagName,settings:[...document.querySelectorAll('#settingsView,#settingsModal')].map(el=>({id:el.id,display:getComputedStyle(el).display,parent:el.parentElement.id,parentDisplay:getComputedStyle(el.parentElement).display,style:el.getAttribute('style')}))})).catch(()=>null); entry.checks.push({ label, passed: false, error: error.message, state }); console.log(`${name}: FAIL ${label}: ${error.message}`,JSON.stringify(state)); }
  };
  const screenshot = async suffix => {
    if (!capture) return;
    const file = `${name}-${suffix}.png`; await page.screenshot({ path: path.join(outputDir, file) }); entry.screenshots.push(file);
  };
  const signIn = async user => page.evaluate(({ user, config }) => {
    localStorage.setItem('crabcoin_token', 'fixture-only'); __socialQa.setAuth(config); __socialQa.setUser(user, { profileNameColor: user.profile_name_color, profileNameFont: user.profile_name_font, profileTagline: user.profileTagline, profileBio: user.profileBio, profileCover: user.profileCover });
  }, { user, config: buildConfig });
  const openHome = async () => { await page.evaluate(() => __socialQa.switchTab('navigation')); await page.waitForTimeout(150); };
  const openProfiles = async () => { await page.evaluate(list => { __socialQa.closePublicProfile(); __socialQa.switchTab('profiles'); __socialQa.setPlayers(list); }, players); await page.waitForTimeout(150); };
  try {
    await page.goto(server.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__socialQa && document.querySelector('.home-services[data-ready]'));
    await page.waitForTimeout(500);
    await page.evaluate(config => { document.querySelectorAll('.modal,.intro-overlay,.age-gate-overlay').forEach(el => el.style.display = 'none'); __socialQa.setUser(null); __socialQa.setAuth(config); }, buildConfig);
    await openHome();
    await check('signed-out home shows only enabled OAuth options', async () => {
      const services = await page.locator('.home-services [data-home-service]:not([data-scroller-copy])').evaluateAll(els => [...new Set(els.map(el => el.dataset.homeService))]);
      assert.deepEqual(services.sort(), name === 'atlantis' ? ['steam', 'twitch'] : ['github', 'steam', 'twitch']);
      assert.equal(await page.locator('.navigation-profile-link').count(), 0);
    });
    await screenshot('home-guest-1440');
    await signIn(me); await openHome();
    await check('home uses public profile identity without private links or wallet', async () => {
      assert.equal(await page.locator('.navigation-profile-card').count(), 1);
      assert.ok(await page.locator('.navigation-profile-link').isVisible());
      const text = await page.locator('#navigationGreeting').innerText();
      assert.ok(text.includes(`Welcome to ${name === 'atlantis' ? 'Atlantis' : 'Omerta'} Chat!`));
      assert.ok(text.includes(player.profile_tagline));
      assert.ok(!text.includes('private@example.invalid') && !text.includes('private-discord'));
      assert.ok(!text.includes('426.5'));
      assert.equal(await page.locator('.navigation-profile-socials a[href*="discord.com"]').count(), 0);
    });
    await screenshot('home-signed-in-1440');
    await check('avatar opens avatar settings', async () => {
      await page.locator('.navigation-avatar-edit').click();
      assert.ok(await page.locator('#settingsModal').isVisible());
      assert.ok(await page.locator('#avatarSource').isVisible());
      await page.locator('#closeSettings').click();
      await openHome();
    });
    await check('home profile name opens own profile and appearance', async () => {
      await page.locator('.navigation-profile-link').click();
      await page.waitForSelector('.public-profile-page');
      assert.ok(['42', 'night-reader'].includes(new URL(page.url()).searchParams.get('id')));
      assert.ok((await page.locator('.public-profile-head h1').innerText()).includes('Night Reader'));
      assert.ok(await page.locator('[data-profile-tab="appearance"]').isVisible());
      await page.locator('[data-profile-tab="appearance"]').click();
      if (name === 'omerta') {
        await page.locator('#settingsModal').waitFor({ state: 'visible' });
        await page.locator('#closeSettings').click();
      } else await page.waitForFunction(() => document.querySelector('[data-profile-section="appearance"]')?.hidden === false);
    });
    if (process.env.QA_PROFILE_ONLY) return;
    await openProfiles();
    await check('leaderboard presents public socials and no hidden identities', async () => {
      assert.equal(await page.locator('#allPlayersList [data-player-index]').count(), 3);
      assert.ok(await page.locator('#allPlayersList a[href*="twitch.tv"]').count() >= 1);
      assert.equal(await page.locator('#allPlayersList a[href*="discord.com"]').count(), 0);
    });
    await check('search stays applied after changing sort', async () => {
      await page.locator('#playerSearch').fill('SomeKind');
      assert.equal(await page.locator('#allPlayersList [data-player-index]').count(), 1);
      await page.evaluate(() => __socialQa.setSort('coins'));
      assert.equal(await page.locator('#allPlayersList [data-player-index]').count(), 1);
      assert.ok((await page.locator('#allPlayersList').innerText()).includes('SomeKindOfMonstr'));
      await page.locator('#playerSearch').fill('');
    });
    await check('totals stay visible and motion follows user preference', async () => {
      assert.equal(await page.locator('details#globalStatsInside').count(), 0);
      assert.ok(await page.locator('#globalStatsInside .global-economy-stats').isVisible());
      assert.equal(await page.locator('#globalUidInside').innerText(), '4');
      assert.equal(await page.locator('#allPlayersList .directory-entry').filter({hasText:'Night Reader'}).locator('.leaderboard-player-avatar').getAttribute('src'), player.avatar);
      const row = page.locator('#allPlayersList .directory-entry').first();
      assert.equal(await row.evaluate(el => getComputedStyle(el).animationName), 'none');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      assert.equal(await row.evaluate(el => getComputedStyle(el).animationName), 'directory-arrive');
      await page.emulateMedia({ reducedMotion: 'reduce' });
    });
    await screenshot('leaderboard-1440');
    await check('keyboard profile link opens the correct profile', async () => {
      const row = page.locator('#allPlayersList [data-player-index]').filter({ hasText: 'SomeKindOfMonstr' });
      await row.locator('.directory-name').focus(); await page.keyboard.press('Enter');
      await page.waitForSelector('.public-profile-page');
      assert.ok((await page.locator('.public-profile-head h1').innerText()).includes('SomeKindOfMonstr'));
    });
    await screenshot('profile-1440');
    await check('existing friendship is reflected without duplicate requests', async () => {
      await page.waitForFunction(() => document.querySelector('[data-add-friend-player]')?.dataset.friendState === 'friends');
      assert.equal(await page.locator('[data-add-friend-player]').isDisabled(), true);
      assert.ok((await page.locator('[data-add-friend-player]').innerText()).includes('Friends'));
    });
    await check('keyboard message button does not open the player profile', async () => {
      await openProfiles();
      const message = page.locator('#allPlayersList [data-player-index]').filter({ hasText: 'SomeKindOfMonstr' }).locator('[data-directory-message]');
      await message.focus(); await page.keyboard.press('Enter');
      await page.waitForFunction(() => __socialQa.chatState().channel === 'dm' && __socialQa.chatState().user?.username === 'SomeKindOfMonstr');
      assert.equal(await page.locator('.public-profile-page').isVisible(), false);
      await page.evaluate(() => { if (!document.getElementById('chatWrapper')?.classList.contains('collapsed')) document.getElementById('chatToggleBtn')?.click(); });
    });
    await check('private profile hides records and inventory', async () => {
      await page.evaluate(p => __socialQa.openPublicProfile(p), others[1]);
      await page.locator('[data-profile-tab="stats"]').click();
      assert.ok((await page.locator('[data-profile-section="stats"]').innerText()).includes('hidden'));
      await page.locator('[data-profile-tab="collection"]').click();
      assert.ok((await page.locator('[data-profile-section="collection"]').innerText()).includes('private'));
    });
    await check('library detail embeds trailer and links public players', async () => {
      await page.evaluate(() => { __socialQa.switchTab('games'); __socialQa.activateArcadePanel('libraryPanel'); showGameDetail('minecraft'); });
      await page.waitForSelector('#libraryMediaStage iframe');
      assert.equal(await page.locator('#libraryMediaStage iframe').count(), 1);
      assert.equal(await page.locator('[data-library-player]').count(), 2);
      assert.equal(await page.locator(`[data-library-message="${player.steam_id}"]`).count(), 0, 'Self activity cannot open a DM to yourself');
      assert.ok((await page.locator('#libraryMediaRail').boundingBox()).height < 115);
      await page.locator('.library-media-choice').first().click();
      await screenshot('library-detail-1440');
      await page.locator('[data-library-player]').first().scrollIntoViewIfNeeded();
      await screenshot('library-community-1440');
      const priorUrl = page.url();
      await page.locator('[data-library-message]').first().focus(); await page.keyboard.press('Enter');
      await page.waitForFunction(() => __socialQa.chatState().channel === 'dm' && __socialQa.chatState().user?.username === 'SomeKindOfMonstr');
      assert.equal(page.url(), priorUrl);
      assert.equal(await page.locator('#gameDetailContent').isVisible(), true);
      await page.evaluate(() => { if (!document.getElementById('chatWrapper')?.classList.contains('collapsed')) document.getElementById('chatToggleBtn')?.click(); });
      await page.locator('[data-library-player]').first().click();
      await page.waitForSelector('.public-profile-page');
      assert.ok((await page.locator('.public-profile-head h1').innerText()).includes('SomeKindOfMonstr'));
      assert.equal(await page.locator('#libraryMediaStage iframe').count(), 0);
    });
    const longUser = { ...me, username: 'Night Reader of the Northern Constellation', profileTagline: 'Building small worlds with friends, one pixel at a time. Every tiny adventure makes a story.', identities: [...identities, { provider: 'kick', providerUserId: 'nightreader', username: 'nightreader' }, { provider: 'tumblr', providerUserId: 'nightreader', username: 'nightreader', profileUrl: 'https://nightreader.tumblr.com/' }] };
    for (const [width, height] of [[900, 700], [390, 844], [1280, 600]]) {
      await page.setViewportSize({ width, height }); await signIn(longUser); await openHome();
      await check(`home fits ${width}×${height} with a long profile`, async () => {
        const dims = await page.locator('#navigationView').evaluate(e => ({ width: e.clientWidth, scroll: e.scrollWidth, height: e.clientHeight, scrollHeight: e.scrollHeight, bodyWidth: document.documentElement.scrollWidth, viewport: innerWidth }));
        assert.ok(dims.scroll <= dims.width + 2, JSON.stringify(dims));
        assert.ok(dims.bodyWidth <= dims.viewport + 2, JSON.stringify(dims));
        assert.ok(dims.scrollHeight <= dims.height + 3, JSON.stringify(dims));
      });
      await screenshot(`home-${width}`);
      await page.evaluate(() => { if (document.getElementById('chatWrapper')?.classList.contains('collapsed')) document.getElementById('chatToggleBtn')?.click(); });
      await page.waitForTimeout(150); await screenshot(`home-chat-${width}`);
      if(width===1280) await check('short chat-open layout retains previews and centered clicker', async () => {
        const dims=await page.locator('.omerta-home-games .omerta-home-visual').first().boundingBox(); assert.ok(dims.height>=50,JSON.stringify(dims));
        const center=await page.locator('#welcomeZap').evaluate(e=>{const a=e.closest('.omerta-welcome-art').getBoundingClientRect(),b=e.getBoundingClientRect();return {dx:Math.abs(a.x+a.width/2-b.x-b.width/2),dy:Math.abs(a.y+a.height/2-b.y-b.height/2)};});
        assert.ok(center.dx<2 && center.dy<2,JSON.stringify(center));
      });
      await page.evaluate(() => { if (!document.getElementById('chatWrapper')?.classList.contains('collapsed')) document.getElementById('chatToggleBtn')?.click(); });
      await openProfiles(); await page.locator('#playerSearch').fill('');
      await check(`leaderboard fits ${width}×${height}`, async () => {
        const dims = await page.locator('#allPlayersList').evaluate(e => ({ width: e.clientWidth, scroll: e.scrollWidth })); assert.ok(dims.scroll <= dims.width + 2, JSON.stringify(dims));
      });
      await screenshot(`leaderboard-${width}`);
      await page.evaluate(() => { __socialQa.switchTab('games'); __socialQa.activateArcadePanel('libraryPanel'); showGameDetail('minecraft'); });
      await page.waitForSelector('#libraryMediaStage iframe'); await page.locator('.library-media-choice').first().click(); await screenshot(`library-detail-${width}`);
      await page.locator('[data-library-player]').first().scrollIntoViewIfNeeded();
      await check(`library people remain reachable at ${width}×${height}`, async () => {
        const dims = await page.locator('#libraryPlayers').evaluate(e => ({width:e.clientWidth,scroll:e.scrollWidth})); assert.ok(dims.scroll <= dims.width + 2, JSON.stringify(dims));
        assert.ok(await page.locator('[data-library-player]').first().isVisible());
      });
      await screenshot(`library-community-${width}`);
    }
    await page.setViewportSize({width:1440,height:900}); await signIn(me); await openHome();
    await page.evaluate(() => document.getElementById('themeToggle')?.click());
    await screenshot('home-light-1440'); await openProfiles(); await screenshot('leaderboard-light-1440');
    await page.evaluate(() => document.getElementById('themeToggle')?.click());
    for (const width of [1440,390]) {
      await page.setViewportSize({width,height:900});
      await page.evaluate(() => __socialQa.switchTab('profile'));
      await page.waitForSelector('#leaderboardContent [data-leaderboard-index]');
      await page.locator('#leaderboardContent .directory-name').first().focus();
      await check(`account Top 10 layout fits ${width}px`, async () => {
        const dims = await page.locator('#leaderboardContent').evaluate(e => ({width:e.clientWidth,scroll:e.scrollWidth})); assert.ok(dims.scroll <= dims.width + 2, JSON.stringify(dims));
        assert.ok(await page.locator('#leaderboardContent .directory-name').count() > 0);
      });
      await screenshot(`account-leaderboard-${width}`);
    }
    await check('no page runtime errors', async () => assert.deepEqual(entry.errors, []));
  } finally { await context.close(); await server.close(); }
}
(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' }) });
  try {
    for (const [name, dir] of [['omerta', 'omerta-i18n-forks'], ['atlantis', 'atlantis-i18n']]) {
      if (process.env.QA_BUILD && process.env.QA_BUILD !== name) continue;
      try { await runBuild(browser, name, dir); }
      catch (error) { report.builds.at(-1).fatal = error.stack; console.error(error); }
    }
  } finally { await browser.close(); fs.writeFileSync(path.join(outputDir, 'report.json'), JSON.stringify(report, null, 2)); }
  const failures = report.builds.flatMap(b => b.checks.filter(c => !c.passed));
  console.log(`Social QA: ${report.builds.reduce((n,b) => n + b.checks.length, 0)} checks, ${failures.length} failures.`);
  if (failures.length || report.builds.some(b => b.fatal)) process.exitCode = 1;
})();
