"use strict";
// Plays the Riff Rush demo end to end with real key events, then opens the
// Beat Map Maker and controller screens. Saves screenshots when asked.
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const lab = path.join(__dirname, "arcade-lab");
const shots = process.env.RIFF_RUSH_SHOTS || "";
const types = { js: "application/javascript", css: "text/css", html: "text/html" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/arcade-lab/rhythm") return res.setHeader("Content-Type", "text/html"), res.end(fs.readFileSync(path.join(lab, "index.html")));
  const asset = url.pathname.match(/^\/arcade-assets\/([\w.-]+)$/);
  if (asset && fs.existsSync(path.join(lab, asset[1]))) {
    res.setHeader("Content-Type", types[asset[1].split(".").pop()] || "text/plain");
    return res.end(fs.readFileSync(path.join(lab, asset[1])));
  }
  res.setHeader("Content-Type", "application/json");
  if (url.pathname === "/api/rhythm/charts") return res.end(JSON.stringify({ charts: [] }));
  if (/\/scores$/.test(url.pathname)) return res.end(JSON.stringify({ scores: [{ username: "Ann", score: 41000, stars: 5, fullCombo: true }] }));
  res.statusCode = 404;
  res.end('{"error":"Not found"}');
});

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/404|Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await page.goto(base + "/arcade-lab/rhythm");
  await page.evaluate((product) => window.postMessage({ type: "omerta-arcade-context", product, active: true, locale: "en" }, location.origin), process.env.RIFF_RUSH_PRODUCT || "atlantis");
  await page.waitForSelector(".rr-song.active");
  assert.match(await page.textContent("#rrDetail"), /Tidal Overdrive|Neon Overdrive/);
  await page.click('[data-diff="expert"]');
  if (shots) await page.screenshot({ path: path.join(shots, "1-song-select.png") });
  await page.click("#rrPlay");
  await page.waitForFunction(() => document.querySelector("#rrLoading").hidden && !document.querySelector("#rrStage").hidden, null, { timeout: 30000 });
  // A bot plays with real key events: frets just before each note, hold sustains.
  await page.evaluate(async () => {
    const { debug } = await import("/arcade-assets/rhythm.js");
    const codes = ["KeyA", "KeyS", "KeyD", "KeyF", "KeyG"];
    const key = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
    let i = 0;
    let held = 0;
    let releaseAt = Infinity;
    const timer = setInterval(() => {
      const g = debug.game;
      if (!g || g.finished) return clearInterval(timer);
      const t = g.now();
      const notes = g.session.notes;
      if (held && t >= releaseAt) {
        codes.forEach((c, l) => held & (1 << l) && key("keyup", c));
        held = 0;
      }
      while (i < notes.length && notes[i].time - t < 0.012) {
        const n = notes[i++];
        codes.forEach((c, l) => held & (1 << l) && key("keyup", c));
        held = n.mask;
        codes.forEach((c, l) => n.mask & (1 << l) && key("keydown", c));
        if (n.open) key("keydown", "Enter");
        releaseAt = n.end > n.time ? n.end - 0.02 : n.time + 0.05;
        if (n.sp >= 0 && g.session.spEnergy >= 0.5 && !g.session.spActive) key("keydown", "Space");
      }
    }, 2);
  });
  await page.waitForTimeout(24000);
  if (shots) await page.screenshot({ path: path.join(shots, "2-gameplay.png") });
  await page.waitForSelector("#rrResults:not([hidden]) .rr-results", { timeout: 60000 });
  await page.waitForTimeout(2600);
  const results = await page.textContent("#rrResults");
  if (shots) await page.screenshot({ path: path.join(shots, "3-results.png") });
  assert.match(results, /Full combo!/, results);
  assert.equal(await page.locator(".rr-stars-big span.on").count(), 5);
  await page.click("#rrBack");
  // Second pass: a simulated Rock Band guitar strums through the Gamepad API.
  await page.evaluate(() => {
    const pad = { id: "Harmonix Guitar for PlayStation(R)3 (Vendor: 12ba Product: 0200)", index: 0, mapping: "", connected: true, buttons: Array.from({ length: 13 }, () => ({ pressed: false, value: 0 })), axes: [0, 0, -1, 0, 0, 0, 0, 0, 0, 3.2857] };
    window.fakeGuitar = pad;
    navigator.getGamepads = () => [pad];
    const fretButtons = [1, 2, 3, 0, 4];
    // Like real hardware, each report carries the moment it happened.
    window.setGuitar = (mask, at = performance.now()) => { fretButtons.forEach((b, lane) => { pad.buttons[b].pressed = !!(mask & (1 << lane)); pad.buttons[b].value = pad.buttons[b].pressed ? 1 : 0; }); pad.timestamp = at; };
    window.strum = (at = performance.now()) => { pad.axes[9] = -1; pad.timestamp = at; setTimeout(() => ((pad.axes[9] = 3.2857), (pad.timestamp = performance.now())), 60); };
  });
  await page.evaluate(() => (setGuitar(1), setTimeout(() => setGuitar(0), 60)));
  await page.waitForTimeout(700);
  assert.match(await page.textContent("#rrDevice"), /Guitar/);
  await page.click('[data-diff="hard"]');
  await page.click("#rrPlay");
  await page.waitForFunction(() => !document.querySelector("#rrStage").hidden && document.querySelector("#rrLoading").hidden, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const { debug } = await import("/arcade-assets/rhythm.js");
    let i = 0;
    // Each action is stamped with when it should have happened, the way a
    // guitar's USB report is stamped, even if this timer fires late.
    let stage = 0;
    const timer = setInterval(() => {
      const g = debug.game;
      if (!g || g.finished) return clearInterval(timer);
      const t = g.now();
      const n = g.session.notes[i];
      if (!n) return;
      const stamp = (due) => performance.now() - Math.max(0, t - due) * 1000;
      if (stage === 0 && t >= n.time - 0.02) {
        setGuitar(n.mask, stamp(n.time - 0.02));
        stage = 1;
        if (n.sp >= 0 && g.session.spEnergy >= 0.5 && !g.session.spActive) {
          fakeGuitar.buttons[8].pressed = true;
          setTimeout(() => (fakeGuitar.buttons[8].pressed = false), 40);
        }
      }
      if (stage === 1 && t >= n.time - 0.006) {
        if (!n.hopo || !g.session.notes[n.i - 1]?.hit) strum(stamp(n.time - 0.006));
        stage = 0;
        i++;
      }
    }, 2);
  });
  await page.waitForSelector("#rrResults:not([hidden]) .rr-results", { timeout: 90000 });
  const guitarResults = await page.textContent("#rrResults");
  assert.match(guitarResults, /Full combo!/, guitarResults);
  assert.match(guitarResults, /Guitar/);
  assert.match(guitarResults, /Overstrums0/);
  await page.click("#rrBack");
  await page.click('[data-view="create"]');
  await page.waitForSelector("#reCanvas");
  await page.selectOption("#reOpen", "");
  await page.waitForTimeout(300);
  const box = await page.locator("#reCanvas").boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 150);
  await page.keyboard.press("Digit1");
  await page.waitForTimeout(200);
  assert.match(await page.textContent("#reStats"), /Expert 2/);
  if (shots) await page.screenshot({ path: path.join(shots, "4-editor.png") });
  await page.click('[data-view="controller"]');
  await page.waitForSelector("#rrCalibrate");
  if (shots) await page.screenshot({ path: path.join(shots, "5-controller.png") });
  await page.setViewportSize({ width: 390, height: 780 });
  await page.click('[data-view="play"]');
  await page.waitForTimeout(300);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `phone layout overflows by ${overflow}px`);
  if (shots) await page.screenshot({ path: path.join(shots, "6-phone.png") });
  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log("Riff Rush browser check: full combos by keyboard and by simulated Rock Band guitar, results, editor, controller and phone layout passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
