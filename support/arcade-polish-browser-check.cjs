const { chromium } = require("playwright");
const http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  let file;
  if (url.pathname.startsWith("/arcade-lab/"))
    file = path.join(__dirname, "arcade-lab/index.html");
  else if (url.pathname.startsWith("/arcade-assets/")) {
    const name = url.pathname.split("/").pop();
    if (name === "leaflet.js" || name === "leaflet.css")
      file = require.resolve("leaflet/dist/" + name);
    else if (name === "chess-engine.js")
      file = path.join(
        path.dirname(require.resolve("chess.js")),
        "../esm/chess.js",
      );
    else file = path.join(__dirname, "arcade-lab", name);
  } else
    file = path.join(
      root,
      url.pathname === "/interface-languages.js"
        ? "support/interface-languages.js"
        : "index.html",
    );
  try {
    res.setHeader(
      "Content-Type",
      file.endsWith(".css")
        ? "text/css"
        : file.endsWith(".js")
          ? "text/javascript"
          : "text/html",
    );
    if(file===path.join(root,'index.html')) {
      // Fixture-only ball: exercise the actual renderer without a paid drop.
      const source=fs.readFileSync(file,'utf8')
        .replace('function drawPachinkoBall(ctx, ball, item, alpha = 1) {', `function drawPachinkoBall(ctx, ball, item, alpha = 1) {
          (window.__qaBallPixels ||= {})[ctx.canvas.id] = ball.r * 2 * ctx.getTransform().a * ctx.canvas.getBoundingClientRect().width / ctx.canvas.width;`)
        .replace('const visualRadius = arcadeCanvasBallRadius(canvas, PACHINKO_LOGICAL_WIDTH);', `const visualRadius = arcadeCanvasBallRadius(canvas, PACHINKO_LOGICAL_WIDTH);
          visibleBalls.push({x:260,y:150,r:10,itemId:'clash',rot:0,trail:[]});`);
      res.end(source);
    } else res.end(fs.readFileSync(file));
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' }) });
  const shots = process.env.QA_SCREENSHOTS;
  try {
    const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      }),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("https://**/*", (r) => r.abort());
    await page.route("**/api/**", (r) => r.fulfill({ json: {} }));
    await page.goto(base);
    await page.waitForTimeout(700);
    await page.locator("#tabGames").click();
    for (const size of [
      { width: 1920, height: 1080 },
      { width: 1440, height: 900 },
      { width: 1024, height: 620 },
      { width: 390, height: 700 },
    ]) {
      await page.setViewportSize(size);
      let poolBallPixels;
      for (const mode of ["pool", "pachinko", "crash", "roulette", "typing"]) {
        await page
          .locator('[data-mini-tab="' + mode + 'Panel"]')
          .evaluate((el) => el.click());
        await page.waitForTimeout(180);
        const box = await page
          .locator("#" + mode + "Panel")
          .evaluate((el) => ({
            h: el.clientHeight,
            scroll: el.scrollHeight,
            w: el.clientWidth,
            scrollW: el.scrollWidth,
          }));
        assert.ok(box.h > 0, mode + " is visible");
        assert.ok(
          box.scroll <= box.h + 2,
          mode + " vertical overflow " + JSON.stringify(box),
        );
        assert.ok(box.scrollW <= box.w + 2, mode + " horizontal overflow");
        const outer = await page.evaluate(() => { const r=document.querySelector('#chatWrapper').getBoundingClientRect();return {bottom:r.bottom,h:innerHeight,top:r.top}; });
        assert.ok(outer.bottom<=outer.h+1, mode+' pushed chat outside viewport '+JSON.stringify(outer));
        if (mode === "pool") {
          const g = await page.evaluate(() => {
            const table=document.querySelector('#poolTable'),field=table.parentElement,panel=field.parentElement;
            const rect=e=>e.getBoundingClientRect().toJSON();
            return {table:rect(table),field:rect(field),panel:rect(panel),style:{width:getComputedStyle(field).width,maxWidth:getComputedStyle(field).maxWidth,justify:getComputedStyle(field).justifySelf}};
          });
          assert.ok(Math.abs(g.table.x+g.table.width/2-g.panel.x-g.panel.width/2)<2, 'Pool must be centered '+JSON.stringify(g));
          const expected = Math.min(g.field.width-28, (g.field.height-14)*2);
          assert.ok(g.table.width >= expected-2, 'Pool must use the available stage, not a fixed maximum');
          poolBallPixels=g.table.width*.032;
        }
        if(mode==='pachinko') {
          const c=await page.locator('#omertaPachinkoCanvas').evaluate(el=>{const r=e=>e.getBoundingClientRect().toJSON();return {canvas:r(el),stage:r(el.parentElement),css:{width:getComputedStyle(el).width,maxWidth:getComputedStyle(el).maxWidth,height:getComputedStyle(el).height,maxHeight:getComputedStyle(el).maxHeight}};});
          assert.ok(c.canvas.width>=Math.min(c.stage.width-2,(c.stage.height-2)*26/15)-3,'Pachinko canvas must fill the stage '+JSON.stringify(c));
          assert.ok(Math.abs(c.canvas.width/c.canvas.height-26/15)<.01,'Pachinko must not stretch circles');
        }
        if(['pachinko','roulette','crash'].includes(mode)) {
          const pixels=await page.evaluate(mode=>mode==='crash' ? parseFloat(getComputedStyle(document.querySelector('#crashRocket .ball-preview')).width) : window.__qaBallPixels[mode==='pachinko'?'omertaPachinkoCanvas':'rouletteCanvas'],mode);
          assert.ok(Math.abs(pixels-Math.max(8,poolBallPixels))<1.5,mode+' ball must match Pool: '+JSON.stringify({pixels,poolBallPixels,size}));
        }
        if (["crash","pachinko","roulette"].includes(mode) && size.width>760) {
          const layout=await page.locator('#'+mode+'Panel').evaluate(el=>{
            const rect=e=>e.getBoundingClientRect().toJSON(),stage=el.querySelector('.'+el.id.replace('Panel','')+'-stage'),rail=el.querySelector('.arcade-rail');
            return {panel:rect(el),stage:rect(stage),rail:rect(rail),buttons:[...rail.querySelectorAll('button')].filter(e=>e.offsetHeight).map(rect)};
          });
          assert.ok(layout.stage.height >= layout.panel.height-3, mode+' stage must fill live window '+JSON.stringify(layout));
          assert.ok(layout.rail.x >= layout.stage.right, mode+' uses the same right-hand rail');
          if(mode==='crash') assert.ok(Math.abs(layout.buttons[0].y-layout.buttons[1].y)<1 && layout.buttons[0].height===layout.buttons[1].height,'Crash actions must align');
        }
        if (mode === "roulette") {
          assert.equal(await page.locator('#rouletteNumberGrid button').count(),37);
          const numbers=await page.locator('#rouletteNumberGrid').evaluate(el=>{const b=el.getBoundingClientRect();return [...el.children].every(c=>{const r=c.getBoundingClientRect();return r.right<=b.right+1&&r.bottom<=b.bottom+1&&r.width>10;});});
          assert.ok(numbers,'All 37 number buttons must fit');
          const amount = page.locator("#rouletteBetAmount");
          await amount.fill("20");
          await page.locator('[data-amount-factor="2"]').click();
          assert.equal(await amount.inputValue(), "40");
          const visible = await page
            .locator(".roulette-wager-panel")
            .evaluate((el) => {
              const a = el.getBoundingClientRect(),
                b = el.parentElement.getBoundingClientRect();
              return {
                ok: a.right <= b.right + 1 && a.bottom <= b.bottom + 1,
                a: a.toJSON(),
                b: b.toJSON(),
              };
            });
          assert.ok(
            visible.ok,
            "Roulette controls fit " + JSON.stringify({ size, ...visible }),
          );
        }
        if (shots && size.width === 1440)
          await page.screenshot({
            path: path.join(shots, "studio-" + mode + ".png"),
          });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator("#chatToggleBtn").click();
    await page.waitForTimeout(350);
    let chatPoolBall;
    for (const mode of ["pool", "pachinko", "crash", "roulette", "typing"]) {
      await page
        .locator('[data-mini-tab="' + mode + 'Panel"]')
        .evaluate((el) => el.click());
      await page.waitForTimeout(100);
      const fit = await page
        .locator("#" + mode + "Panel")
        .evaluate((el) => ({ h: el.clientHeight, scroll: el.scrollHeight }));
      assert.ok(fit.scroll <= fit.h + 2, mode + " fits with chat open");
      if(mode==='pool') chatPoolBall=await page.locator('#poolTable').evaluate(el=>el.getBoundingClientRect().width*.032);
      if(['pachinko','roulette','crash'].includes(mode)) {
        const ball=await page.evaluate(mode=>mode==='crash'?parseFloat(getComputedStyle(document.querySelector('#crashRocket .ball-preview')).width):window.__qaBallPixels[mode==='pachinko'?'omertaPachinkoCanvas':'rouletteCanvas'],mode);
        assert.ok(Math.abs(ball-Math.max(8,chatPoolBall))<1.5,mode+' keeps the shared ball scale with chat open');
      }
    }
    await page.goto(base + "/arcade-lab/feed");
    await page.locator('#feedCanvas').waitFor();
    for (const size of [{width:1920,height:1080},{width:1024,height:500},{width:390,height:700}]) {
      await page.setViewportSize(size);
      const fit=await page.evaluate(()=>({w:document.querySelector('#game').getBoundingClientRect().width,h:document.querySelector('.arena').getBoundingClientRect().height,scroll:document.body.scrollHeight,canvas:document.querySelector('#feedCanvas').getBoundingClientRect().toJSON()}));
      assert.ok(fit.w>=size.width-2,'Feed should use the whole window width');
      assert.ok(fit.scroll<=size.height+2,'Feed must not overflow');
      assert.ok(fit.h>=size.height*(size.width>760?.98:.7),'Feed arena should fill available height '+JSON.stringify(fit));
      if(shots&&size.width===1920)await page.screenshot({path:path.join(shots,'studio-feed.png')});
    }
    await page.goto(base + "/arcade-lab/chess");
    await page.locator("#board .square").first().waitFor();
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1024, height: 500 },
      { width: 390, height: 700 },
    ]) {
      await page.setViewportSize(size);
      await page.waitForTimeout(100);
      const fit = await page.evaluate(() => ({
        body: document.body.scrollHeight,
        h: innerHeight,
        board: document
          .querySelector("#board")
          .getBoundingClientRect()
          .toJSON(),
      }));
      assert.ok(fit.body <= fit.h + 1, JSON.stringify(fit));
      assert.ok(fit.board.width > 100);
      assert.ok(Math.abs(fit.board.width - fit.board.height) < 2);
    }
    await page.setViewportSize({ width: 1200, height: 800 });
    const from = await page.locator('[data-square="e2"]').boundingBox(),
      to = await page.locator('[data-square="e4"]').boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    await page.waitForFunction(() =>
      document.querySelector("#moves").textContent.includes("e4"),
    );
    if (shots)
      await page.screenshot({ path: path.join(shots, "studio-chess.png") });
    let count = 0,
      receipts = new Set(),
      loseResponse = true;
    await page.route("**/api/place/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p.endsWith("/config"))
        return route.fulfill({
          json: {
            size: 3072000,
            price: 1,
            tileUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
          },
        });
      if (p.endsWith("/batch")) {
        const batch = route.request().postDataJSON().pixels;
        const results = batch.map((p) => {
          const replayed = receipts.has(p.receipt);
          if (!replayed) {
            receipts.add(p.receipt);
            count++;
          }
          return { receipt: p.receipt, ok: true, replayed };
        });
        if (loseResponse) {
          loseResponse = false;
          return route.abort();
        }
        return route.fulfill({ json: { results, new_balance: 100 - count } });
      }
      if (p.endsWith("/pixel"))
        return route.fulfill({
          json: {
            pixel: { color: "#123456", updated_at: new Date().toISOString() },
            artist: {
              uid: 12,
              name: "Artist <script>",
              avatar: "",
              color: "#EEDD22",
              stats: { placements: 42, favoriteColor: "#123456" },
              connections: [],
            },
          },
        });
      return route.fulfill({ json: { pixels: [], truncated: false } });
    });
    await page.goto(base + "/arcade-lab/place");
    await page.locator(".leaflet-control-zoom-in").waitFor();
    await page.evaluate(() =>
      window.postMessage(
        {
          type: "omerta-arcade-context",
          account: "fixture",
          token: "fixture",
          active: true,
        },
        location.origin,
      ),
    );
    await page.locator("#worldMap").click({ position: { x: 450, y: 300 } });
    await page.waitForTimeout(450);
    await page.locator("#worldMap").click({ position: { x: 450, y: 300 } });
    await page.locator("#pixelInspector .pixel-artist").waitFor();
    assert.equal(
      await page.locator("#pixelInspector .pixel-artist strong").textContent(),
      "Artist <script>",
    );
    await page.locator("#placeConfirm").click();
    await page.waitForFunction(() =>
      document.querySelector("#placeConfirm").textContent.startsWith("Retry"),
    );
    await page.locator("#placeConfirm").click();
    await page.waitForFunction(
      () => document.querySelector("#placeConfirm").disabled,
    );
    assert.equal(count, 1);
    await page.locator("#drawLock").click();
    await page.mouse.move(300, 380);
    await page.mouse.down();
    await page.mouse.move(390, 390, { steps: 8 });
    await page.mouse.up();
    assert.match(
      await page.locator("#placeConfirm").textContent(),
      /Paint · (?:[2-9]|[1-6][0-9]) coins/,
    );
    assert.equal(await page.locator("#goRegion").count(), 0);
    assert.equal(
      await page
        .locator(".leaflet-control-attribution a")
        .first()
        .getAttribute("target"),
      "_blank",
    );
    if (shots)
      await page.screenshot({ path: path.join(shots, "studio-place.png") });
    assert.deepEqual(errors, []);
    console.log(
      "PASS: root arcade layouts, chess drag and square sizing, Place inspector, draw batch, lost-response retry, attribution.",
    );
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => {
  console.error(e);
  server.close();
  process.exitCode = 1;
});
