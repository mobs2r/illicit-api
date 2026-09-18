"use strict";
// Real HTTP and WebSocket process. Only database preflight is stubbed: schema
// installation is separately exercised inside a rolled-back Postgres transaction.
const { spawn } = require("node:child_process"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const WebSocket = require("ws");
const port = 33000 + (process.pid % 1000),
  base = `http://127.0.0.1:${port}`;
const child = spawn(
  process.execPath,
  [
    "-e",
    "require('./support/atlantis-runtime').verifyDatabase=async()=>{};require('./server')",
  ],
  {
    cwd: process.env.QA_PACKAGE_ROOT || path.join(__dirname, ".."),
    env: {
      ...process.env,
      PRODUCT_PROFILE: "atlantis",
      NODE_ENV: "development",
      PORT: String(port),
      DATABASE_SSL: "false",
      ATLANTIS_PUBLIC_RELEASE: "true",
      ATLANTIS_ORIGIN: base,
      ATLANTIS_DATABASE_URL:
        "postgres://fixture:fixture@127.0.0.1:1/unavailable",
      ATLANTIS_SESSION_SECRET: "fixture-only-atlantis-session-secret-12345",
      ATLANTIS_STEAM_API_KEY: "fixture-not-real",
      ATLANTIS_EMBED_ALLOWED_ORIGINS: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let logs = "";
child.stdout.on("data", (b) => (logs += b));
child.stderr.on("data", (b) => (logs += b));
async function socketMessage(url, hello, predicate) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { origin: base }),
      timer = setTimeout(() => {
        ws.terminate();
        reject(new Error("Socket timeout"));
      }, 5000);
    ws.on("open", () => ws.send(JSON.stringify(hello)));
    ws.on("error", reject);
    ws.on("message", (raw) => {
      const data = JSON.parse(raw);
      if (predicate(data)) {
        clearTimeout(timer);
        ws.close();
        resolve(data);
      }
    });
  });
}
(async () => {
  try {
    for (let i = 0; i < 80; i++) {
      try {
        if ((await fetch(base + "/health")).ok) break;
      } catch (_) {}
      if (child.exitCode !== null) throw new Error("Server exited: " + logs);
      await new Promise((r) => setTimeout(r, 100));
    }
    const root = await fetch(base);
    assert.equal(root.status, 200);
    assert.match(await root.text(), /Welcome to Atlantis Chat!/);
    const tumblrRoot = await fetch(base, {
      headers: { Origin: "https://mobs2r.tumblr.com" },
    });
    assert.equal(tumblrRoot.status, 200);
    assert.match(
      tumblrRoot.headers.get("content-security-policy") || "",
      /frame-ancestors[^;]*https:\/\/mobs2r\.tumblr\.com/,
    );
    assert.equal(
      tumblrRoot.headers.get("access-control-allow-origin"),
      "https://mobs2r.tumblr.com",
    );
    const localPreview = await fetch(base, { headers: { Origin: "null" } });
    assert.equal(localPreview.status, 200);
    assert.equal(localPreview.headers.get("access-control-allow-origin"), "null");
    assert.equal(
      (
        await fetch(base + "/api/auth/config", {
          headers: { Origin: "https://mobs2r.tumblr.com" },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(base + "/api/rewards/claim", {
          method: "POST",
          headers: {
            Origin: "https://mobs2r.tumblr.com",
            "Sec-Fetch-Site": "cross-site",
            "Content-Type": "application/json",
          },
          body: "{}",
        })
      ).status,
      403,
      "Tumblr remains a frame-only origin and cannot perform credentialed mutations",
    );
    for (const [asset, type] of [['/community-pages.css', 'text/css'], ['/assets/library/minecraft.jpg', 'image/jpeg'], ['/assets/library/webfishing.jpg', 'image/jpeg'], ['/library-assets/hls.min.js', 'javascript']]) {
      const response = await fetch(base + asset);
      assert.equal(response.status, 200, asset);
      assert.ok(response.headers.get('content-type').includes(type), asset);
      assert.ok((await response.arrayBuffer()).byteLength > 256, asset);
    }
    const config = await (await fetch(base + "/api/auth/config")).json();
    assert.equal(config.providers.steam.enabled, true);
    assert.equal(config.providers.kick, undefined);
    assert.equal(config.providers.chaster, undefined);
    assert.equal(
      (await fetch(base + "/api/place/world/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pixels: [] }),
      })).status,
      503,
      "Place batch reaches the authenticated handler, which fails closed while the test DB is unavailable",
    );
    for (const url of [
      "/api/game/crash/bet",
      "/api/game/daily-spin",
      "/api/inventory/use",
      "/api/auth/adult-config",
      "/auth/kick",
      "/api/lottery/buy",
    ])
      assert.equal(
        (
          await fetch(base + url, {
            method: url.startsWith("/auth") ? "GET" : "POST",
            headers: { "Content-Type": "application/json" },
            body: url.startsWith("/auth") ? undefined : "{}",
            redirect: "manual",
          })
        ).status,
        404,
        url,
      );
    for (const game of ["chess", "feed", "place"])
      assert.match(
        await (await fetch(base + "/arcade-lab/" + game)).text(),
        /Atlantis Arcade/,
      );
    assert.equal(
      (await fetch(base + "/api/me/refresh-b1", { method: "POST" })).status,
      503,
    ); // expected: test DB deliberately unavailable
    assert.equal(
      (
        await fetch(base + "/api/chat/message", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channel: "nsfw", body: "x" }),
        })
      ).status,
      403,
    );
    const rejected = await socketMessage(
      base.replace("http", "ws"),
      { type: "roulette_bet", amount: 1 },
      (data) => data.type === "chat_error",
    );
    assert.match(rejected.error, /Atlantis/);
    console.log(
      "Atlantis real HTTP/WebSocket process: branded routes, games, OAuth allow-list, controlled B1 DB outage and denied wager sockets passed",
    );
  } finally {
    child.kill();
  }
})().catch((e) => {
  console.error(e);
  child.kill();
  process.exitCode = 1;
});
