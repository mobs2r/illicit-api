const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { spawn } = require("node:child_process");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createChessRooms } = require("./chess-rooms");
const { roomDb } = require("./chess-rooms.fixture.cjs");
(async () => {
  const base = "http://127.0.0.1:" + (33000 + (process.pid % 1000)),
    root = path.resolve(__dirname, "..");
  const child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: "development",
      PORT: new URL(base).port,
      API_BASE_URL: base,
      FRONTEND_URL: base,
      DATABASE_URL: "postgresql://invalid:invalid@127.0.0.1:1/invalid",
      SUPABASE_DB_URL: "",
    },
    stdio: "ignore",
  });
  let browser;
  try {
    for (let i = 0; i < 60; i++) {
      try {
        await fetch(base);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    // The app rejects requests at readiness (503) before auth (401) when the test DB is unavailable.
    assert.ok(
      [401, 503].includes(
        (
          await fetch(base + "/api/place/pixel", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          })
        ).status,
      ),
    );
    assert.ok(
      [401, 503].includes((await fetch(base + "/api/place/palette")).status),
    );
    assert.equal(
      (await fetch(base + "/arcade-assets/not-allowed.js")).status,
      404,
    );
    assert.equal((await fetch(base + "/arcade-lab/not-a-game")).status, 404);
    browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' }) });
    const page = await browser.newPage({
        viewport: { width: 1440, height: 1000 },
      }),
      errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error("Browser error:", e.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error" && process.env.QA_VERBOSE)
        console.error("Browser console:", msg.text());
    });
    await page.addInitScript(() =>
      localStorage.setItem("crabcoin_token", "qa-fixture"),
    );
    // Never fetch community map tiles in automated pan/zoom tests.
    await page.route("https://tiles.example.test/**", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#dce7df"/><path d="M0 95L256 180M80 0L190 256" stroke="#faf9f1" stroke-width="12"/><text x="8" y="25" font-size="12" fill="#536e62">Map tile fixture</text></svg>',
      }),
    );
    let coins = 120,
      writes = 0,
      charges = 0,
      lastReceipt = null,
      pixels = [];
    await page.route("**/api/**", (route) => {
      const p = new URL(route.request().url()).pathname;
      const send = (json) => route.fulfill({ json });
      if (p === "/api/me")
        return send({
          steamId: "fixture",
          uid: 42,
          username: "Arcade Player",
          balance: coins,
        });
      if (p === "/api/settings") return send({ settings: {} });
      if (p === "/api/auth/config")
        return send({ providers: { steam: { enabled: true } } });
      if (p === "/api/inventory") return send({ inventory: [], loadout: {} });
      if (p === "/api/inventory/overview") return send({});
      if (p === "/api/place/world/config")
        return send({
          size: 3072000,
          regionSize: 1500,
          price: 1,
          tileUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
        });
      if (p === "/api/place/world") return send({ pixels, truncated: false });
      if (p === "/api/place/world/pixel") return send({pixel:null});
      if (p === "/api/place/world/batch") {
        assert.equal(
          route.request().headers().authorization,
          "Bearer qa-fixture",
        );
        const body = route.request().postDataJSON().pixels[0];
        writes++;
        if (lastReceipt) {
          assert.equal(body.receipt, lastReceipt);
          return send({ results:[{receipt:body.receipt,ok:true,replayed:true}], new_balance: coins });
        }
        assert.equal(body.color, "#12AB34");
        lastReceipt = body.receipt;
        coins--;
        charges++;
        pixels = [{ x: body.x, y: body.y, color: body.color }];
        return route.abort();
      }
      return route.abort();
    });
    await page.goto(base);
    await page.locator("#tabGames").click();
    await page.locator('[data-mini-tab="chessPanel"]').click();
    const chess = page.frameLocator('[data-arcade-lab="chess"]');
    await chess.locator(".square").first().waitFor();
    assert.equal(await chess.locator(".square").count(), 64);
    const move = async (from, to) => {
      const a = await chess.locator(`[data-square="${from}"]`).boundingBox(),
        b = await chess.locator(`[data-square="${to}"]`).boundingBox();
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, {
        steps: 6,
      });
      await page.mouse.up();
    };
    await chess.locator("#opponent").selectOption("local");
    for (const [from, to] of [
      ["f2", "f3"],
      ["e7", "e5"],
      ["g2", "g4"],
      ["d8", "h4"],
    ])
      await move(from, to);
    assert.match(
      await chess.locator("#chessStatus").textContent(),
      /Black wins by checkmate/,
    );
    await chess.locator("#newGame").click();
    for (const [from, to] of [
      ["e2", "e4"],
      ["d7", "d5"],
      ["g1", "f3"],
      ["b8", "c6"],
      ["f1", "e2"],
      ["c8", "f5"],
      ["e1", "h1"],
      ["d8", "d7"],
      ["d2", "d3"],
      ["e8", "a8"],
    ])
      await move(from, to);
    assert.match(
      await chess.locator('[data-square="f1"]').getAttribute("aria-label"),
      /White rook/,
    );
    assert.match(
      await chess.locator('[data-square="d8"]').getAttribute("aria-label"),
      /Black rook/,
    );
    await chess.locator("#opponent").selectOption("computer");
    await move("e2", "e4");
    await chess
      .locator("#moves")
      .getByText(/e4\s+\S+/)
      .waitFor();
    assert.match(
      await chess.locator("#chessStatus").textContent(),
      /White to move/,
    );
    if (process.env.QA_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.QA_SCREENSHOTS, "chess-game.png"),
      });
    // Two isolated accounts use the actual room/turn engine with a test database adapter.
    const rooms = createChessRooms(roomDb());
    const routeChess = async (route, account) => {
      const req = route.request(),
        url = new URL(req.url());
      try {
        const id = url.pathname.split("/")[4],
          result =
            req.method() === "GET"
              ? await rooms.read(id, account)
              : id
                ? await rooms.action(id, account, req.postDataJSON())
                : await rooms.create(account);
        return route.fulfill({ json: result });
      } catch (e) {
        return route.fulfill({
          status: e.status || 500,
          json: { error: e.message },
        });
      }
    };
    await page.route("**/api/chess/**", (route) => routeChess(route, "Alice"));
    await chess.locator("#opponent").selectOption("online");
    await chess.locator("#createRoom").click();
    await chess
      .locator("#chessStatus")
      .getByText(/Waiting for an opponent/)
      .waitFor();
    const roomCode = await chess.locator("#roomCode").inputValue();
    const bob = await browser.newPage({
      viewport: { width: 1100, height: 900 },
    });
    await bob.route("**/api/chess/**", (route) => routeChess(route, "Bob"));
    await bob.goto(base + "/arcade-lab/chess");
    await bob.evaluate(() =>
      window.postMessage(
        {
          type: "omerta-arcade-context",
          token: "fixture-bob",
          account: "Bob",
          name: "Bob",
          active: true,
        },
        location.origin,
      ),
    );
    await bob.locator("#opponent").selectOption("online");
    await bob.locator("#roomCode").fill(roomCode);
    await bob.locator("#joinRoom").click();
    await bob
      .locator("#chessStatus")
      .getByText(/White to move/)
      .waitFor();
    await chess
      .locator("#chessStatus")
      .getByText(/Your turn/)
      .waitFor();
    await move("e2", "e4");
    await bob.locator("#moves").getByText("e4", { exact: true }).waitFor();
    assert.match(await bob.locator("#chessStatus").textContent(), /Your turn/);
    assert.match(await bob.locator("#opponentProfile").textContent(), /Alice/);
    await bob.reload();
    await bob.evaluate(() =>
      window.postMessage(
        {
          type: "omerta-arcade-context",
          token: "fixture-bob",
          account: "Bob",
          name: "Bob",
          active: true,
        },
        location.origin,
      ),
    );
    await bob.locator("#opponent").selectOption("online");
    await bob.locator("#roomCode").fill(roomCode);
    await bob.locator("#joinRoom").click();
    await bob.locator("#moves").getByText("e4", { exact: true }).waitFor();
    await bob.close();
    await page.locator('[data-mini-tab="placePanel"]').click();
    let place = page.frameLocator('[data-arcade-lab="place"]');
    await place.locator("#pixelHex").fill("#12AB34");
    await place.locator("#pixelHex").blur();
    await place.locator("#worldMap").click({position:{x:350,y:300}});
    await page.waitForTimeout(600);
    await place.locator("#worldMap").click({ position: { x: 350, y: 300 } });
    await place.locator("#placeConfirm").click();
    await place
      .getByRole("button", { name: "Retry · 1 coin", exact: true })
      .waitFor();
    // Lost-response receipt survives iframe reload, not just a second click.
    await page
      .locator('[data-arcade-lab="place"]')
      .evaluate((el) => el.contentWindow.location.reload());
    place = page.frameLocator('[data-arcade-lab="place"]');
    await place
      .getByRole("button", { name: "Retry · 1 coin", exact: true })
      .click();
    await place
      .locator("#notice")
      .getByText(/Paint confirmed/)
      .waitFor();
    assert.equal(writes, 2);
    assert.equal(charges, 1);
    assert.equal(coins, 119);
    if (process.env.QA_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.QA_SCREENSHOTS, "place-game.png"),
      });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#themeToggle").evaluate((el) => el.click());
    await page.waitForTimeout(1100);
    assert.ok(
      await place
        .locator("body")
        .evaluate((el) => el.classList.contains("light")),
    );
    assert.ok(
      await place
        .locator("body")
        .evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    );
    await place.locator("#placeConfirm").scrollIntoViewIfNeeded();
    assert.ok(await place.locator("#placeConfirm").isVisible());
    if (process.env.QA_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.QA_SCREENSHOTS, "place-mobile.png"),
      });
    const guest = await browser.newPage();
    await guest.goto(base + "/arcade-lab/chess");
    await guest.locator(".square").first().waitFor();
    assert.equal(await guest.locator(".square").count(), 64);
    await guest.goto(base + "/arcade-lab/feed");
    await guest.locator("#feedStart").click();
    await guest.locator("#feedOverlay").waitFor({ state: "hidden" });
    const second = await browser.newPage();
    await second.goto(base + "/arcade-lab/feed");
    await second.locator("#feedStart").click();
    await second.locator("#feedOverlay").waitFor({ state: "hidden" });
    await guest
      .locator("#feedRank")
      .getByText(/2 connected/)
      .waitFor();
    await guest.locator("#feedLeave").click();
    await guest.locator("#feedOverlay").waitFor({ state: "visible" });
    assert.equal(await second.locator("#feedOverlay").isVisible(), false);
    await guest.locator("#feedStart").click();
    await guest.locator("#feedOverlay").waitFor({ state: "hidden" });
    if (process.env.QA_SCREENSHOTS)
      await guest.screenshot({
        path: path.join(process.env.QA_SCREENSHOTS, "feed-live.png"),
      });
    await second.close();
    await guest.close();
    assert.deepEqual(errors, []);
    console.log(
      "PASS: drag chess + both castling sides, computer reply, two-browser live Feed join/spectate/rejoin, world map custom color + reload-safe single charge, mobile/light mode, zero runtime errors",
    );
  } finally {
    await browser?.close();
    child.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
