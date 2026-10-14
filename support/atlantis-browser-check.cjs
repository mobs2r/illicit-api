"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { render, icon, tintCss } = require("./atlantis-interface");
const source = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const html = render(source);
let signedIn = false;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/") {
    res.setHeader("Content-Type", "text/html");
    return res.end(html);
  }
  if (url.pathname === "/atlantis-icon.svg") {
    res.setHeader("Content-Type", "image/svg+xml");
    return res.end(icon);
  }
  if (url.pathname === "/community-pages.css") {
    res.setHeader("Content-Type", "text/css");
    return res.end(tintCss(fs.readFileSync(path.join(__dirname, "../community-pages.css"), "utf8")));
  }
  if (url.pathname === "/assets/library/minecraft.jpg") {
    res.setHeader("Content-Type", "image/jpeg");
    return res.end(fs.readFileSync(path.join(__dirname, "../assets/library/minecraft.jpg")));
  }
  if (url.pathname === '/assets/library/webfishing.jpg') {
    res.setHeader('Content-Type', 'image/jpeg');
    return res.end(fs.readFileSync(path.join(__dirname, '../assets/library/webfishing.jpg')));
  }
  if (url.pathname === '/library-assets/hls.min.js') {
    res.setHeader('Content-Type', 'application/javascript');
    return res.end(fs.readFileSync(require.resolve('hls.js/dist/hls.min.js')));
  }
  if (url.pathname === "/api/library/minecraft/metadata")
    return res.end(JSON.stringify({description:"Build, explore, and survive.",developer:"Mojang Studios",source:"Minecraft",sourceUrl:"https://www.minecraft.net/",videos:[{youtube:"MmB9b5njVbA"}],screenshots:Array.from({length:12},()=>({image:'/assets/library/minecraft.jpg',thumbnail:'/assets/library/minecraft.jpg'}))}));
  if (url.pathname === '/api/library/webfishing_lure/metadata') {
    require('./game-library').createLibrary().metadata('webfishing_lure').then(data=>res.end(JSON.stringify(data))).catch(()=>{res.statusCode=503;res.end('{}');});
    return;
  }
  if (url.pathname === "/wiimote.js") {
    res.setHeader("Content-Type", "application/javascript");
    return res.end(fs.readFileSync(path.join(__dirname, "wiimote-client.js")));
  }
  if (url.pathname === "/interface-languages.js") {
    res.setHeader("Content-Type", "application/javascript");
    return res.end(
      fs.readFileSync(path.join(__dirname, "interface-languages.js")),
    );
  }
  res.setHeader("Content-Type", "application/json");
  if (url.pathname === "/api/me") {
    if (!signedIn) {
      res.statusCode = 401;
      return res.end("{}");
    }
    return res.end(
      JSON.stringify({
        steamId: "fixture",
        username: "Test Navigator",
        balance: 120,
        uid: 42,
        b1Count: 12,
        b1BonusPercent: 1.2,
        sarLevel: 25,
        sarBonusPercent: 2.5,
        arcadeBonusPercent: 3.7,
        identities: [{ provider: "steam", providerUserId: "fixture" }],
      }),
    );
  }
  if (url.pathname === "/api/settings")
    return res.end(
      JSON.stringify({
        settings: {
          profileNameColor: "#65b5ff",
          profileNameFont: "Times New Roman",
          adultMode: true,
          chasterMode: true,
        },
      }),
    );
  if (url.pathname === "/api/rewards")
    return res.end(
      JSON.stringify({
        period: "2026-09-11",
        reset_at: new Date(Date.now() + 100000).toISOString(),
        quests: [
          {
            id: "v1.checkin",
            name: "Daily check-in",
            description: "Claim daily coins.",
            kind: "daily",
            period: "2026-09-11",
            target: 1,
            progress: 1,
            completed: true,
            claimed: false,
            reward_coins: 20,
            action: "rewards",
            icon: "★",
          },
        ],
        achievements: [],
      }),
    );
  if (url.pathname === "/api/auth/config")
    return res.end(
      JSON.stringify({
        providers: {
          steam: { enabled: true },
          google: { enabled: false },
          discord: { enabled: false },
          twitch: { enabled: false },
        },
      }),
    );
  if (url.pathname === "/api/chat/history")
    return res.end(JSON.stringify({ messages: [] }));
  return res.end(
    JSON.stringify({
      providers: [],
      items: [],
      emotes: [],
      players: [],
      quests: [],
      achievements: [],
      sessions: [],
      identities: [],
      messages: [],
      reset_at: new Date(Date.now() + 100000).toISOString(),
    }),
  );
});
(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || "msedge" }) });
  try {
    const page = await browser.newPage({
        viewport: { width: 1440, height: 1000 },
      }),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("https://**/*", (r) =>
      r.request().resourceType() === "image" || new URL(r.request().url()).hostname === 'video.akamai.steamstatic.com' ? r.continue() : r.abort(),
    );
    await page.goto("http://127.0.0.1:" + server.address().port + "/?nav");
    await page.waitForTimeout(1600);
    assert.equal(
      await page.locator("#navigationGreeting h1").textContent(),
      "Welcome to Atlantis Chat!",
    );
    assert.equal(
      await page.locator("#navigationView .welcome-mark-name").textContent(),
      "ATLANTIS",
    );
    assert.equal(
      await page
        .locator(".omerta-home-games > :not([data-scroller-copy])")
        .count(),
      5,
    );
    assert.equal(await page.locator("#adultToggle").isVisible(), false);
    await page.locator("#chatToggleBtn").click();
    assert.equal(await page.locator("#communityChatPanel").isVisible(), true);
    await page.locator("#chatToggleBtn").click();
    await page.locator("#tabGames").click();
    assert.equal(await page.locator("#chasterArcadeContext,#chasterModeSetting").count(), 0);
    assert.equal(await page.getByText("Chaster mode", { exact: true }).count(), 0);
    assert.equal(
      await page.locator('[data-mini-tab="pachinkoPanel"]').isVisible(),
      false,
    );
    assert.equal(
      await page.locator('[data-mini-tab="chessPanel"]').isVisible(),
      true,
    );
    await page.locator('[data-mini-tab="libraryPanel"]').click();
    assert.equal(await page.locator('#libraryPanel [data-game-tile]').count(), 3);
    const card = page.locator('[data-game-tile="minecraft"]');
    assert.ok((await card.boundingBox()).height > 200);
    await page.waitForTimeout(350);
    if (process.env.QA_SCREENSHOTS) await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,"atlantis-library.png")});
    await card.click();
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.library-media-choice').count(), 14);
    assert.equal(await page.locator('#libraryMediaStage iframe').count(), 1, 'Trailer embeds without selecting a thumbnail');
    assert.equal(await page.locator('#libraryMediaStage img').evaluate(img=>img.naturalWidth>0),true);
    const railSize = await page.locator('#libraryMediaRail').boundingBox();
    assert.ok(railSize.height < 110, 'Twelve screenshots remain in a single compact strip');
    await page.locator('.library-media-choice').nth(2).click({force:true});
    assert.equal(await page.locator('#libraryMediaStage iframe').count(),0);
    assert.equal(await page.locator('#detailGameImage').isVisible(),true);
    for (const width of [390,900,1440]) {
      await page.setViewportSize({width,height:900});
      const dims = await page.locator('#gameDetailContent').evaluate(el=>[el.scrollWidth,el.clientWidth]);
      assert.ok(dims[0]<=dims[1]+2, `No horizontal page overflow at ${width}: ${dims}`);
    }
    // Force the non-native HLS branch as well as testing real streamed playback.
    await page.evaluate(()=>{ const original = HTMLMediaElement.prototype.canPlayType; HTMLMediaElement.prototype.canPlayType = function(type){return type==='application/vnd.apple.mpegurl'?'':original.call(this,type);}; showGameDetail('webfishing_lure'); });
    page.on('requestfailed',request=>{if(/steamstatic|library-assets/.test(request.url()))console.log('Media network failure',request.url(),request.failure());});
    await page.waitForSelector('#libraryMediaStage video');
    if (process.env.QA_SCREENSHOTS) await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'atlantis-library-detail.png')});
    await page.waitForFunction(()=>document.querySelector('#libraryMediaStage video')?.readyState >= 1, null, {timeout:20000}).catch(async error=>{console.log(await page.locator('#libraryMediaStage').innerHTML());throw error;});
    assert.equal(await page.locator('#detailGameTitle img').evaluate(img=>img.naturalWidth>0),true);
    await page.locator('#libraryMediaStage video').evaluate(video=>{video.muted=true;return video.play();});
    await page.waitForFunction(()=>document.querySelector('#libraryMediaStage video')?.currentTime > 2);
    await page.locator('#libraryMediaStage video').evaluate(video=>video.pause());
    if (process.env.QA_SCREENSHOTS) await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,"atlantis-library-detail.png")});
    await page.goto(
      "http://127.0.0.1:" + server.address().port + "/?arcade=crash",
    );
    await page.waitForTimeout(900);
    assert.equal(
      await page.locator("#dailyPanel").getAttribute("aria-hidden"),
      "false",
    );
    await page.locator("#tabNavigation").click();
    await page.locator("#themeToggle").click();
    if (process.env.QA_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.QA_SCREENSHOTS, "atlantis-light.png"),
      });
    await page.locator("#themeToggle").click();
    if (process.env.QA_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.QA_SCREENSHOTS, "atlantis-dark.png"),
      });
    await page.locator("#settingsToggle").click();
    if (process.env.QA_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.QA_SCREENSHOTS, "atlantis-settings.png"),
      });
    assert.equal(await page.locator("#adultModeSettingBtn").count(), 0);
    assert.equal(await page.getByText("18+ Mode", { exact: true }).count(), 0);
    assert.equal(
      await page
        .locator("#soundcloudLoginModalBtn,#tumblrLoginModalBtn")
        .count(),
      0,
    );
    await page.locator("#closeSettings").click();
    signedIn = true;
    await page.evaluate(() => {
      localStorage.setItem("crabcoin_token", "local-fixture-not-real");
      sessionStorage.setItem("omerta_adult_mode_enabled", "1");
      sessionStorage.setItem("omerta_adult_session_proof", "stale-fixture-proof");
      sessionStorage.setItem("omerta_adult_session_expires_at", String(Date.now() + 3600000));
    });
    await page.reload();
    await page.waitForTimeout(1500);
    assert.deepEqual(await page.evaluate(() => [
      sessionStorage.getItem("omerta_adult_mode_enabled"),
      sessionStorage.getItem("omerta_adult_session_proof"),
      sessionStorage.getItem("omerta_adult_session_expires_at"),
    ]), [null, null, null]);
    assert.equal(
      await page.locator(".navigation-profile-link").getAttribute("href"),
      "/?id=42",
    );
    assert.match(
      await page.locator(".navigation-profile-link").textContent(),
      /Test Navigator/,
    );
    assert.equal(await page.locator(".navigation-avatar-edit img").count(), 1);
    await page.locator(".navigation-avatar-edit").click();
    assert.equal(await page.locator("#avatarSource").isVisible(), true);
    await page.locator("#closeSettings").click();
    await page.locator("#tabGames").click();
    await page.locator('[data-mini-tab="dailyPanel"]').click();
    assert.match(
      await page.locator("#dailyPanel").textContent(),
      /Daily check-in/,
    );
    if (process.env.QA_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.QA_SCREENSHOTS, "atlantis-rewards.png"),
      });
    await page.locator("#tabNavigation").click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    assert.equal(await page.locator("#chatToggleBtn").isVisible(), true);
    if (process.env.QA_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.QA_SCREENSHOTS, "atlantis-mobile.png"),
      });
    assert.deepEqual(errors, []);
    console.log(
      "Atlantis shared interface: branding, five free arcades, direct-route policy, light/dark, settings passed",
    );
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  server.close();
  process.exitCode = 1;
});
