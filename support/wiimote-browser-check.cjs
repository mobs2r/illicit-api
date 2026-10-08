"use strict";
// Drives support/wiimote-client.js with a simulated Wii Remote behind a fake
// navigator.hid, on a small fixture page with a same-origin game frame.
// Usage: node support/wiimote-browser-check.cjs  (PLAYWRIGHT_CHANNEL=msedge to use Edge)
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const page = `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;font:16px system-ui;background:#111;color:#eee}
  button{position:absolute;width:160px;height:60px}
  #one{left:40px;top:40px}#two{left:300px;top:40px}#three{left:40px;top:200px}
  iframe{position:absolute;left:400px;top:300px;width:300px;height:200px;border:0}
  #settings{position:absolute;left:720px;top:0;width:300px}
</style></head><body>
  <button id="one">One</button><button id="two">Two</button><button id="three">Three</button>
  <div id="settings"><div class="settings-section"><input type="checkbox" id="lightModeSetting"></div></div>
  <iframe id="game" src="/game"></iframe>
  <script>window.log=[];for(const b of document.querySelectorAll('button'))b.addEventListener('click',()=>log.push('click:'+b.id));
  addEventListener('illicit-controller',e=>log.push(e.detail.type+':'+(e.detail.button||'')+':'+(e.detail.pressed??'')));</script>
  <script src="/wiimote.js" defer></script>
</body></html>`;
const game = `<!doctype html><body style="margin:0"><canvas id="c" width="300" height="200" tabindex="0"></canvas><script>
  window.log=[];const c=document.getElementById('c');
  for(const t of ['pointerdown','pointermove','pointerup'])c.addEventListener(t,e=>{if(t==='pointerdown')c.setPointerCapture(e.pointerId);log.push(t+':'+Math.round(e.clientX)+','+Math.round(e.clientY))});
  c.addEventListener('keydown',e=>log.push('key:'+e.key));</script></body>`;

const server = http.createServer((req, res) => {
  if (req.url === "/wiimote.js") {
    res.setHeader("Content-Type", "application/javascript");
    return res.end(fs.readFileSync(path.join(__dirname, "wiimote-client.js")));
  }
  res.setHeader("Content-Type", "text/html");
  res.end(req.url === "/game" ? game : page);
});

// Fake HID remotes: acknowledge register writes, answer calibration reads and
// status requests. Like a DolphinBar in mode 4, one extra slot never answers.
const fakeHid = () => {
  const makeRemote = (answers) => {
  const listeners = new Set();
  const sent = [];
  const emit = (reportId, bytes) => {
    const data = new DataView(Uint8Array.from(bytes).buffer);
    listeners.forEach((fn) => fn({ reportId, data }));
  };
  const device = {
    vendorId: 0x057e, productId: 0x0306, productName: "Nintendo RVL-CNT-01", opened: false,
    async open() { this.opened = true; },
    addEventListener(type, fn) { if (type === "inputreport") listeners.add(fn); },
    removeEventListener(type, fn) { listeners.delete(fn); },
    async sendReport(id, data) {
      sent.push([id, ...data]);
      if (!answers) return;
      setTimeout(() => {
        if (id === 0x16) emit(0x22, [0, 0, 0x16, 0]);
        if (id === 0x17) emit(0x21, [0, 0, 0x90, 0x00, 0x16, 0x80, 0x80, 0x80, 0, 0x9a, 0x9a, 0x9a, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        if (id === 0x15) emit(0x20, [0, 0, 0x10, 0, 0, 0xa0]);
      }, 1);
    },
  };
  // report(buttons0, buttons1, dots) sends a 0x37 data report; dots are camera pixels.
  return { device, sent, report(b0, b1, dots = []) {
    const ir = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
    const [a, b] = dots;
    if (a && b) ir.splice(0, 5, a.x & 0xff, a.y & 0xff, ((a.y >> 8) << 6) | ((a.x >> 8) << 4) | ((b.y >> 8) << 2) | (b.x >> 8), b.x & 0xff, b.y & 0xff);
    emit(0x37, [b0, b1, 0x80, 0x80, 0x9a, ...ir, 0, 0, 0, 0, 0, 0]);
  } };
  };
  window.__wii = makeRemote(true);
  window.__emptySlot = makeRemote(false);
  window.__wii2 = makeRemote(true);
  const devices = [window.__wii.device, window.__emptySlot.device];
  Object.defineProperty(navigator, "hid", { value: {
    getDevices: async () => devices, requestDevice: async () => [window.__wii2.device], addEventListener() {},
  } });
};

// Camera dots that put the pointer at screen fraction (fx, fy) with default settings.
const dotsAt = (fx, fy) => {
  const nx = 0.5 + (fx - 0.5) / 1.55, ny = 0.5 + (fy - 0.5) / 1.55;
  const mx = (1 - nx) * 1024, my = (1 - ny) * 768;
  return [{ x: Math.round(mx - 100), y: Math.round(my) }, { x: Math.round(mx + 100), y: Math.round(my) }];
};

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const launch = process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {};
  const browser = await chromium.launch({ headless: true, ...launch });
  const tab = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const errors = [];
  tab.on("pageerror", (e) => errors.push(e.message));
  await tab.addInitScript(fakeHid);
  await tab.goto(base);
  await tab.waitForFunction(() => window.__wii.sent.some(([id]) => id === 0x12));
  await tab.waitForTimeout(50);

  const sent = await tab.evaluate(() => window.__wii.sent.map((r) => r[0]));
  assert.equal(sent[0], 0x15, "a slot is asked for status before it becomes a player");
  assert.deepEqual(sent.slice(sent.indexOf(0x11), sent.indexOf(0x11) + 2), [0x11, 0x17], "LEDs then calibration read");
  assert.equal(await tab.locator(".ilc-cursor").count(), 1, "the silent DolphinBar slot gets no player or cursor");
  assert.ok((await tab.evaluate(() => window.__emptySlot.sent.map((r) => r[0]))).every((id) => id === 0x15), "silent slot is only polled");
  assert.ok(sent.includes(0x13) && sent.includes(0x1a), "IR camera enabled");
  assert.equal(await tab.locator("#controllerSettings").count(), 1, "settings section mounted");
  assert.match(await tab.locator("#wiimoteStatus").textContent(), /Player 1/);

  const send = (b0, b1, dots) => tab.evaluate(([b0, b1, dots]) => window.__wii.report(b0, b1, dots), [b0, b1, dots]);
  const pointAt = async (x, y, b1 = 0) => { for (let i = 0; i < 12; i++) { await send(0, b1, dotsAt(x / 800, y / 600)); await tab.waitForTimeout(16); } };

  // Point at button "two" and press A.
  await pointAt(380, 70);
  const cursor = await tab.locator(".ilc-cursor").boundingBox();
  assert.ok(Math.abs(cursor.x + 9 - 380) < 6 && Math.abs(cursor.y + 4 - 70) < 6, `cursor at ${cursor.x},${cursor.y}`);
  assert.equal(await tab.evaluate(() => document.getElementById("two").classList.contains("ilc-hover")), true, "hover ring");
  await pointAt(380, 70, 0x08);
  await pointAt(380, 70, 0);
  let log = await tab.evaluate(() => window.log);
  assert.ok(log.includes("click:two"), log.join(" "));
  assert.ok(log.includes("button:a:true") && log.includes("button:a:false"), "button events published");

  // Drag inside the same-origin game frame.
  await pointAt(500, 380);
  await pointAt(500, 380, 0x08);
  await pointAt(560, 420, 0x08);
  await pointAt(560, 420, 0);
  const frameLog = await tab.frame({ url: /\/game$/ }).evaluate(() => window.log);
  assert.ok(frameLog.some((e) => /^pointerdown:(99|100|101),(79|80|81)$/.test(e)), frameLog.join(" "));
  assert.ok(frameLog.some((e) => /^pointermove:(1[3-6]\d),(1[01]\d)$/.test(e)), frameLog.join(" "));
  assert.ok(frameLog.some((e) => /^pointerup:(159|160|161),(119|120|121)$/.test(e)), frameLog.join(" "));

  // No sensor bar: the cursor hides and the D-pad moves focus between buttons.
  await send(0, 0, []);
  await tab.waitForTimeout(600);
  await send(0, 0, []);
  await tab.waitForTimeout(50);
  assert.equal(await tab.locator(".ilc-cursor.on").count(), 0, "cursor hidden without IR");
  await tab.evaluate(() => document.getElementById("one").focus());
  await send(0x02, 0, []); await send(0, 0, []);
  assert.equal(await tab.evaluate(() => document.activeElement.id), "two", "right moves to two");
  await send(0x04, 0, []); await send(0, 0, []);
  assert.equal(await tab.evaluate(() => document.activeElement.id), "game", "down moves into the game frame");
  await send(0x01, 0, []); await send(0, 0, []);
  assert.equal(await tab.evaluate(() => document.activeElement.id), "three", "left moves to three");
  await send(0, 0x08, []); await send(0, 0, []);
  log = await tab.evaluate(() => window.log);
  assert.ok(log.includes("click:three"), "A activates the focused button");

  // A second remote paired from Settings gets player 2 and its own cursor.
  await tab.click("#wiimotePairBtn");
  await tab.waitForFunction(() => window.__wii2.sent.some(([id]) => id === 0x12));
  await tab.waitForTimeout(50);
  assert.equal(await tab.locator(".ilc-cursor").count(), 2, "two cursors");
  for (let i = 0; i < 12; i++) {
    await tab.evaluate(([a, b]) => { window.__wii.report(0, 0, a); window.__wii2.report(0, 0, b); }, [dotsAt(110 / 800, 70 / 600), dotsAt(380 / 800, 70 / 600)]);
    await tab.waitForTimeout(16);
  }
  const boxes = await tab.locator(".ilc-cursor.on").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x + 9));
  assert.equal(boxes.length, 2, "both cursors visible");
  assert.ok(boxes.some((x) => Math.abs(x - 110) < 8) && boxes.some((x) => Math.abs(x - 380) < 8), `independent cursors at ${boxes}`);
  assert.equal(await tab.evaluate(() => ["one", "two"].every((id) => document.getElementById(id).classList.contains("ilc-hover"))), true, "each cursor highlights its own button");
  for (let i = 0; i < 3; i++) { await tab.evaluate((b) => window.__wii2.report(0, 0x08, b), dotsAt(380 / 800, 70 / 600)); await tab.waitForTimeout(16); }
  await tab.evaluate((b) => window.__wii2.report(0, 0, b), dotsAt(380 / 800, 70 / 600));
  await tab.waitForTimeout(30);
  log = await tab.evaluate(() => window.log);
  assert.equal(log.filter((e) => e === "click:two").length, 2, "player 2 clicks with their own cursor");
  await send(0, 0, []);
  await tab.evaluate(() => window.__wii2.report(0, 0, []));
  await tab.waitForTimeout(600);
  await send(0, 0, []);
  await tab.evaluate(() => window.__wii2.report(0, 0, []));

  // Home opens the controller menu, B closes it.
  await send(0, 0x80, []); await send(0, 0, []);
  await tab.waitForTimeout(50);
  assert.equal(await tab.locator(".ilc-menu:not([hidden])").count(), 1, "home menu open");
  assert.match(await tab.locator(".ilc-menu").textContent(), /Wii Remote · Player 1/);
  await send(0, 0x04, []); await send(0, 0, []);
  assert.equal(await tab.locator(".ilc-menu:not([hidden])").count(), 0, "B closes the menu");

  if (process.env.QA_SCREENSHOTS) {
    await pointAt(380, 70);
    await send(0, 0x80, dotsAt(380 / 800, 70 / 600));
    await tab.waitForTimeout(400);
    await tab.screenshot({ path: path.join(process.env.QA_SCREENSHOTS, "wiimote-menu.png") });
  }
  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log("wiimote browser check passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
