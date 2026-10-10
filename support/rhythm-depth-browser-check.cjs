"use strict";
// Riff Rush depth features in Chromium: modifiers, a looping practice section
// at reduced speed, the results breakdown, career locks and menu previews.
// Usage: node support/rhythm-depth-browser-check.cjs  (RIFF_RUSH_SHOTS=dir for screenshots)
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
  if (/\/scores$/.test(url.pathname)) return res.end(JSON.stringify({ scores: [] }));
  res.statusCode = 404;
  res.end('{"error":"Not found"}');
});

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const launch = process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {};
  const browser = await chromium.launch({ ...launch, args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base + "/arcade-lab/rhythm");
  await page.evaluate(() => window.postMessage({ type: "omerta-arcade-context", product: "omerta", active: true, locale: "en" }, location.origin));
  await page.waitForSelector(".rr-song.active");
  // waitForFunction needs a synchronous predicate, so keep the debug hook on window.
  await page.evaluate(async () => { window.__rr = (await import("/arcade-assets/rhythm.js")).debug; });
  const debug = () => page.evaluate(async () => {
    const { debug } = await import("/arcade-assets/rhythm.js");
    return { preview: !!debug.preview, game: debug.game ? { rate: debug.game.player.rate, notes: debug.game.session.notes.length, loops: debug.game.loops.length, practice: !!debug.game.practice, first: debug.game.session.notes[0]?.time } : null };
  });

  // Career: tiers 1-2 are open, later tiers are locked with a star count.
  assert.match(await page.textContent(".rr-career"), /Career · 0 \/ 35 ★/);
  const locked = await page.locator(".rr-song.locked").count();
  assert.ok(locked >= 4, `expected later tiers locked, got ${locked}`);
  await page.locator(".rr-song.locked").first().click();
  await page.waitForSelector(".rr-locked");
  assert.match(await page.textContent(".rr-locked"), /more ★ to unlock/);
  assert.equal(await page.locator("#rrPlay").count(), 0, "locked songs cannot be played");

  // A preview starts shortly after choosing an unlocked built-in.
  await page.locator(".rr-song", { hasText: "Ode to Overdrive" }).click();
  await page.waitForFunction(() => !!window.__rr.preview, null, { timeout: 20000 });
  if (shots) await page.screenshot({ path: path.join(shots, "depth-1-detail.png") });

  // Modifiers: All taps makes runs practice; All strums turns it off again.
  await page.click('[data-mod="allTaps"]');
  assert.match(await page.textContent(".rr-reward-note"), /All taps is on, so runs are practice/);
  await page.click('[data-mod="allStrum"]');
  assert.equal(await page.getAttribute('[data-mod="allTaps"]', "aria-pressed"), "false", "All taps and All strums are exclusive");
  await page.click('[data-mod="allStrum"]');

  // Practice the demo's chorus at 75% on a loop.
  await page.locator(".rr-song", { hasText: "Neon Overdrive" }).click();
  await page.click("#rrPracticeOpen");
  await page.waitForSelector(".rr-practice");
  const chorus = await page.$eval("#rrPracticeFrom", (sel) => [...sel.options].find((o) => /Chorus/.test(o.textContent)).value);
  await page.selectOption("#rrPracticeFrom", chorus);
  await page.selectOption("#rrPracticeTo", chorus);
  await page.$eval("#rrPracticeSpeed", (el) => { el.value = "0.75"; el.dispatchEvent(new Event("input", { bubbles: true })); });
  await page.click("#rrPracticeStart");
  await page.waitForFunction(() => document.querySelector("#rrLoading").hidden && !document.querySelector("#rrStage").hidden, null, { timeout: 30000 });
  let state = await debug();
  assert.equal(state.preview, false, "the preview stops when a song starts");
  assert.equal(state.game.practice, true);
  assert.equal(state.game.rate, 0.75);
  assert.ok(state.game.notes > 10 && state.game.notes < 80, `chorus only: ${state.game.notes} notes`);
  assert.ok(state.game.first > 15, "practice starts at the chorus, not the top of the song");
  // Jump to the end of the part so the loop comes round quickly.
  await page.evaluate(async () => {
    const { debug } = await import("/arcade-assets/rhythm.js");
    const g = debug.game;
    g.player.play(g.last + 0.5, 0);
  });
  await page.waitForFunction(() => window.__rr.game?.loops.length >= 1, null, { timeout: 15000 });
  state = await debug();
  assert.equal(state.game.loops, 1);
  if (shots) await page.screenshot({ path: path.join(shots, "depth-2-practice.png") });

  // Leave practice, then play a normal run with a bot that is a little late,
  // and check the results breakdown.
  await page.keyboard.press("Escape");
  await page.click("#rrQuit");
  await page.click("#rrPlay");
  await page.waitForFunction(() => document.querySelector("#rrLoading").hidden && !document.querySelector("#rrStage").hidden, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const { debug } = await import("/arcade-assets/rhythm.js");
    const g = debug.game;
    // Hit everything 25 ms late, miss the second section.
    const sections = globalThis.RhythmCore.sectionRanges(g.chart);
    for (const n of g.session.notes) {
      if (n.tick >= sections[2].tick && n.tick < sections[2].endTick) { n.missed = true; g.session.misses++; continue; }
      n.hit = true; n.hitAt = n.time + 0.025; g.session.hits++;
    }
    g.session.next = g.session.notes.length;
    g.player.play(g.last + 2, 0);
  });
  await page.waitForSelector("#rrResults:not([hidden]) .rr-breakdown", { timeout: 20000 });
  const breakdown = await page.textContent(".rr-breakdown");
  assert.match(breakdown, /average \+25 ms/);
  assert.match(breakdown, /You hit about 25 ms late: adjust audio delay/);
  assert.ok(await page.locator(".rr-sections li.weak").count() === 1, "the missed section is flagged");
  assert.ok(await page.locator("#rrPracticeWeak").count() === 1);
  if (shots) { await page.waitForTimeout(2500); await page.screenshot({ path: path.join(shots, "depth-3-results.png") }); }
  await page.click("#rrApplyDelay");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("riffrush.settings")).delay), 25);

  // An Xbox 360 guitar as Windows Chrome reports it: the same id as a gamepad
  // and a whammy that does not rest at -1. Riff Rush asks, then plays frets
  // in the guitar layout (A green, B red, Y yellow, X blue, LB orange).
  await page.click("#rrBack").catch(() => {});
  await page.evaluate(() => {
    const pad = { id: "Xbox 360 Controller (XInput STANDARD GAMEPAD)", index: 0, mapping: "standard", connected: true, timestamp: performance.now(), buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })), axes: [0, 0, 0, 0] };
    window.xboxPad = pad;
    navigator.getGamepads = () => [pad];
    window.press = (buttons) => { pad.buttons.forEach((b, i) => { b.pressed = buttons.includes(i); b.value = b.pressed ? 1 : 0; }); pad.timestamp = performance.now(); };
  });
  await page.waitForSelector("#rrPadAsk:not([hidden])");
  assert.match(await page.textContent("#rrPadAsk"), /Is it a guitar\?/);
  await page.evaluate(() => press([0]));
  await page.waitForTimeout(40);
  assert.equal(await page.evaluate(() => window.__rr.input.padMask), 0b00100, "before answering, A is the gamepad layout's yellow");
  await page.click('#rrPadAsk [data-answer="guitar"]');
  await page.waitForSelector("#rrPadAsk", { state: "hidden" });
  await page.evaluate(() => press([0]));
  await page.waitForTimeout(40);
  assert.equal(await page.evaluate(() => window.__rr.input.padMask), 0b00001, "A is green on a guitar");
  await page.evaluate(() => press([3]));
  await page.waitForTimeout(40);
  assert.equal(await page.evaluate(() => window.__rr.input.padMask), 0b00100, "Y is yellow on a guitar");
  await page.evaluate(() => press([0, 4]));
  await page.waitForTimeout(40);
  assert.equal(await page.evaluate(() => window.__rr.input.padMask), 0b10001, "A + LB are green + orange");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("riffrush.preset"))["Xbox 360 Controller (XInput STANDARD GAMEPAD)"]), "xinput");
  await page.evaluate(() => press([]));
  await page.click('.rr-nav [data-view="controller"]');
  await page.waitForSelector('[data-guitar="0"].on');
  assert.equal(await page.locator("#rrWiiPair").count(), 0, "no Wii pairing button unless a remote is connected");
  await page.click(".rr-raw summary");
  await page.evaluate(() => press([1]));
  await page.waitForFunction(() => /buttons held: 1/.test(document.querySelector('[data-raw="0"]').textContent));
  if (shots) await page.screenshot({ path: path.join(shots, "depth-4-controller.png") });

  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log("Riff Rush depth check: career locks, previews, modifiers, looping practice at 75%, results breakdown, delay fix and Xbox guitar question passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
