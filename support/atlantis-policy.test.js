"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm");
process.env.PRODUCT_PROFILE = "atlantis";
const policy = require("./atlantis-policy");
const { configure } = require("./atlantis-runtime");
test("Atlantis fails closed for adult, wagering, random purchases and new unreviewed routes", () => {
  for (const route of [
    "/auth/kick",
    "/auth/chaster",
    "/api/guide",
    "/api/auth/adult-config",
    "/api/me/adult-session",
    "/api/me/e621-link",
    "/api/locked-launch/session",
    "/api/game/daily-spin",
    "/api/game/nightly-spin",
    "/api/game/pachinko-score",
    "/api/game/deduct-coins",
    "/api/game/mines/start",
    "/api/game/crash/bet",
    "/api/lottery/buy",
    "/api/inventory/use",
    "/api/inventory/trade-up",
    "/api/inventory/workshop/craft",
    "/api/private/add",
    "/api/new-omerta-feature",
    "/api/trades",
    "/api/trades/create",
    "/api/auction",
    "/api/auction/buy",
    "/api/trade-candidates",
    "/api/chat/calls/token",
    "/api/library/gta_v/metadata",
    "/api/library/l4d2/players",
    "/api/library/minecraft/admin",
  ])
    assert.equal(policy.httpAllowed(route), false, route);
  for (const route of [
    "/",
    "/auth/steam",
    "/auth/steam/callback",
    "/api/me/refresh-b1",
    "/api/me/refresh-sar",
    "/api/chat/history",
    "/community-qol.js",
    "/wiimote.js",
    "/api/chat/safety",
    "/api/chat/blocks",
    "/api/chat/reports",
    "/api/chat/reports/12/review",
    "/api/chat/message",
    "/api/chat/message/12/reaction",
    "/api/chat/rooms",
    "/api/chat/moderation",
    "/api/chat/moderation/ban",
    "/api/chat/moderation/unban",
    "/api/chat/moderation/message/12/hide",
    "/api/rewards/claim",
    "/api/chess/rooms/abc123",
    "/api/place/world/pixel",
    "/api/place/world/batch",
    "/api/game/typing/races/quickplay",
    "/api/game/pool-result",
    "/api/inventory/equip",
    "/api/library/minecraft/metadata",
    "/api/library/webfishing_lure/players",
    "/community-pages.css",
    "/assets/library/minecraft.jpg",
  ])
    assert.equal(policy.httpAllowed(route), true, route);
});
test("Atlantis Place exposes only the all-ages canvas", () => {
  const server = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
  const guard = server.match(/function placeMainCanvas\(req,res,next\)\{[\s\S]*?\n\}/)?.[0];
  assert.ok(guard, "Place canvas guard must exist");
  const check = vm.runInNewContext(`(${guard})`);
  for (const method of ["GET", "POST"]) {
    let status = 0, passed = false;
    const req = {method, query:{canvas:"adult"}, body:{canvas:"adult"}};
    check(req, {status(code){status=code;return this;},json(){return this;}}, () => {passed=true;});
    assert.equal(status, 403);
    assert.equal(passed, false);
  }
  assert.match(server, /canvases:\['main'\]/);
  assert.doesNotMatch(server, /place_world_adult_pixels/);
  const migration = fs.readFileSync(path.join(__dirname, "../supabase/migrations/20260920151018_atlantis_place_erase.sql"), "utf8");
  assert.doesNotMatch(migration, /CREATE TABLE/);
});
test("HTTP guard rejects encoded and mixed-case forbidden paths before handlers", () => {
  for (const route of [
    "/API/GAME/CRASH/BET/",
    "/api/game/%63rash/bet",
    "/auth/%63haster",
    "/api/lottery/buy",
  ]) {
    let passed = false,
      status = 0;
    const res = {
      status(n) {
        status = n;
        return this;
      },
      json() {
        return this;
      },
    };
    policy.middleware(
      { path: route, query: {}, headers: {} },
      res,
      () => (passed = true),
    );
    assert.equal(passed, false);
    assert.equal(status, 404);
  }
});
test("chat is live-capable while wagering, adult channels and remote GIF sockets fail closed", () => {
  for (const type of [
    "auth",
    "chat_join",
    "chat_leave",
    "chat_message",
    "chat_edit",
    "chat_delete",
    "chat_react",
  ])
    assert.equal(policy.socketAllowed({ type }), true, type);
  for (const message of [
    { type: "roulette_bet" },
    { type: "pachinko_drop" },
    { type: "chat_join", channel: "nsfw" },
    { type: "chat_join", channel: "trade" },
    { type: "call_join" },
    { type: "chat_message", gifUrl: "https://example.test/a.gif" },
    { type: "chat_message", wager: 5 },
    { type: "auth", adultSession: "proof" },
  ])
    assert.equal(policy.socketAllowed(message), false);
  assert.throws(() => policy.assertText("https://example.test"));
  assert.throws(() => policy.assertText("hello", { gifUrl: "x" }));
  assert.doesNotThrow(() => policy.assertText("Nice game!"));
});
test("Atlantis response policy strips restricted fields and historical adult chat", () => {
  const payload = policy.sanitizePayload({
    username: "sailor",
    adultVerification: { provider: "manual_staff", status: "approved" },
    settings: { theme: "dark", chasterMode: true },
    messages: [
      { channel: "general", body: "hello" },
      { channel: "nsfw", body: "hidden" },
      { channel: "general", body: "visit chaster.app" },
    ],
  }, "/api/chat/history");
  assert.deepEqual(payload, { username: "sailor", settings: { theme: "dark" }, messages: [{ channel: "general", body: "hello" }] });
});
test("Atlantis refuses adult settings even when nested in the normal settings API", () => {
  for (const settings of [
    { adultMode: true },
    { adultBirthdate: "1990-01-01", adultMode: true },
    { chasterMode: true },
  ]) {
    let passed = false, status = 0;
    const res = { status(code) { status = code; return this; }, json() { return this; } };
    policy.bodyPolicy({ path: "/api/settings", body: { settings } }, res, () => { passed = true; });
    assert.equal(passed, false);
    assert.equal(status, 403);
  }
  let passed = false;
  policy.bodyPolicy({ path: "/api/settings", body: { settings: { theme: "light" } } }, {}, () => { passed = true; });
  assert.equal(passed, true);
  const source = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const start = source.indexOf("    function settingsForPersistence() {");
  const end = source.indexOf("    function canViewAdultContent() {", start);
  const settingsForPersistence = vm.runInNewContext(source.slice(start, end) + ";settingsForPersistence", {
    IS_ATLANTIS: true,
    userSettings: { theme: "light", adultBirthdate: "1990-01-01", adultVerified: true, adultMode: true, chasterMode: true, adultBlocked: false },
  });
  assert.deepEqual(Object.keys(settingsForPersistence()).sort(), ["theme"]);
});
test("dedicated environment cannot silently share Omerta database or OAuth credentials", () => {
  const env = {
    PRODUCT_PROFILE: "atlantis",
    NODE_ENV: "production",
    ATLANTIS_PUBLIC_RELEASE: "true",
    ATLANTIS_DATABASE_URL:
      "postgres://postgres:fixture@db.atlantisfixture00001.supabase.co/db?sslmode=no-verify",
    ATLANTIS_SESSION_SECRET: "a".repeat(40),
    ATLANTIS_ORIGIN: "https://atlantis.example.test",
    ATLANTIS_STEAM_API_KEY: "own-key",
    KICK_CLIENT_ID: "inherited",
    GOOGLE_CLIENT_ID: "wrong-app",
    STEAM_API_KEY: "wrong-key",
  };
  configure(env);
  assert.equal(env.STEAM_API_KEY, "own-key");
  assert.equal(env.GOOGLE_CLIENT_ID, "");
  assert.equal(env.KICK_CLIENT_ID, undefined);
  assert.equal(env.API_BASE_URL, env.ATLANTIS_ORIGIN);
  assert.notEqual(env.API_SECRET, env.SESSION_SECRET);
  assert.doesNotMatch(env.DATABASE_URL, /sslmode/);
  assert.throws(
    () =>
      configure({
        ...env,
        OMERTA_SUPABASE_PROJECT_REF: "omertafixture0000001",
        ATLANTIS_DATABASE_URL:
          "postgres://postgres:x@db.omertafixture0000001.supabase.co/db",
      }),
    /must not use the Omerta database/,
  );
});
test("Omerta database guard fails closed", () => {
  const {
    assertNotOmertaDatabase,
    supabaseProjectRef,
    deniedDigests,
    BUILT_IN_DENIED_REF_DIGESTS,
  } = require("./atlantis-db-guard");
  const omerta = "omertafixture0000001";
  const atlantis = "atlantisfixture00001";
  const direct = (ref) => `postgres://postgres:secretpw@db.${ref}.supabase.co:5432/postgres`;
  const pooler = (ref) =>
    `postgresql://postgres.${ref}:secretpw@aws-0-ca-central-1.pooler.supabase.com:6543/postgres`;
  const prod = { NODE_ENV: "production" };

  // Ref parsing for direct, pooler and API URLs.
  assert.equal(supabaseProjectRef(direct(atlantis)), atlantis);
  assert.equal(supabaseProjectRef(pooler(atlantis)), atlantis);
  assert.equal(supabaseProjectRef(`https://${atlantis}.supabase.co`), atlantis);
  assert.equal(supabaseProjectRef("postgres://u:p@db.example.test/db"), null);
  assert.equal(supabaseProjectRef("not a url"), null);

  // Missing or blank OMERTA_SUPABASE_PROJECT_REF keeps the built-in denylist.
  assert.ok(BUILT_IN_DENIED_REF_DIGESTS.length >= 1);
  for (const value of [undefined, "", "   "]) {
    const env = { ...prod, OMERTA_SUPABASE_PROJECT_REF: value };
    for (const d of BUILT_IN_DENIED_REF_DIGESTS) assert.ok(deniedDigests(env).has(d));
    assert.equal(assertNotOmertaDatabase(direct(atlantis), env), atlantis);
  }

  // A matching ref is refused for direct and pooler URLs; the env var adds to the list.
  const withOmerta = { ...prod, OMERTA_SUPABASE_PROJECT_REF: ` ${omerta} ` };
  for (const url of [direct(omerta), pooler(omerta), `${direct(atlantis)}?options=${omerta}`])
    assert.throws(() => assertNotOmertaDatabase(url, withOmerta), /must not use the Omerta database/);
  assert.throws(
    () => assertNotOmertaDatabase(direct(omerta), { ...prod, OMERTA_SUPABASE_PROJECT_REF: `other000000000000000,${omerta}` }),
    /Omerta/,
  );

  // A non-matching ref is allowed, and ATLANTIS_SUPABASE_PROJECT_REF must match when set.
  assert.equal(assertNotOmertaDatabase(pooler(atlantis), withOmerta), atlantis);
  assert.equal(assertNotOmertaDatabase(direct(atlantis), { ...withOmerta, ATLANTIS_SUPABASE_PROJECT_REF: atlantis }), atlantis);
  assert.throws(
    () => assertNotOmertaDatabase(direct("someotherproject0001"), { ...withOmerta, ATLANTIS_SUPABASE_PROJECT_REF: atlantis }),
    /does not point at the Supabase project named by ATLANTIS_SUPABASE_PROJECT_REF/,
  );

  // No error message ever names a project ref (actual, expected or denied) or the password.
  const refs = [atlantis, omerta, "someotherproject0001"];
  const failing = [
    [direct("someotherproject0001"), { ...withOmerta, ATLANTIS_SUPABASE_PROJECT_REF: atlantis }],
    [pooler("someotherproject0001"), { ...withOmerta, ATLANTIS_SUPABASE_PROJECT_REF: atlantis }],
    [direct(omerta), withOmerta],
    [pooler(omerta), withOmerta],
    [`${direct(atlantis)}?options=${omerta}`, withOmerta],
    ["postgres://postgres:secretpw@db.example.test/db", withOmerta],
    ["not a url", withOmerta],
  ];
  for (const [url, env] of failing) {
    let message = "";
    try {
      assertNotOmertaDatabase(url, env);
    } catch (err) {
      message = err.message;
    }
    assert.ok(message, `expected ${url} to be refused`);
    for (const ref of refs) assert.ok(!message.toLowerCase().includes(ref), "error message must not include a project ref");
    assert.ok(!message.includes("secretpw"));
  }

  // Unparseable or non-Supabase URLs are refused in production, and errors never echo the password.
  for (const url of ["", "not a url", "postgres://postgres:secretpw@db.example.test/db", "postgres://postgres:secretpw@localhost/db"]) {
    assert.throws(() => assertNotOmertaDatabase(url, prod), (error) => {
      assert.match(error.message, /refuses to start/);
      assert.doesNotMatch(error.message, /secretpw/);
      return true;
    });
  }
  // Loopback databases are allowed only outside production, for local development.
  assert.equal(assertNotOmertaDatabase("postgres://postgres:pw@localhost:5432/db", { NODE_ENV: "development" }), null);

  // configure() refuses to start in each failing case, even with the variable missing.
  const base = {
    PRODUCT_PROFILE: "atlantis",
    NODE_ENV: "production",
    ATLANTIS_PUBLIC_RELEASE: "true",
    ATLANTIS_SESSION_SECRET: "a".repeat(40),
    ATLANTIS_ORIGIN: "https://atlantis.example.test",
  };
  assert.throws(() => configure({ ...base, ATLANTIS_DATABASE_URL: "postgres://postgres:x@db.example.test/db" }), /refuses to start/);
  assert.throws(() => configure({ ...base, OMERTA_SUPABASE_PROJECT_REF: omerta, ATLANTIS_DATABASE_URL: pooler(omerta) }), /Omerta/);
  const ok = { ...base, ATLANTIS_DATABASE_URL: pooler(atlantis), SUPABASE_DB_URL: direct(omerta), POSTGRES_URL: direct(omerta) };
  configure(ok);
  assert.equal(supabaseProjectRef(ok.DATABASE_URL), atlantis);
  assert.equal(ok.SUPABASE_DB_URL, "");
  assert.equal(ok.POSTGRES_URL, "");
});
test("reward rotation and achievements never ask Atlantis players to wager", () => {
  const rewards = require("./rewards");
  for (let day = 1; day <= 28; day++) {
    const quests = rewards.dailyCatalog(
      "fixture",
      `2026-09-${String(day).padStart(2, "0")}`,
    );
    assert.equal(quests.length, 6);
    assert.equal(new Set(quests.map((q) => q.id)).size, 6);
    for (const q of [...quests, ...rewards.achievements])
      assert.ok(!["pool", "pachinko", "roulette", "crash"].includes(q.action));
  }
});
test("shared catalog only includes reviewed arcade cosmetics and free defaults", () => {
  for (const id of ["clash", "gball", "nineball", "defaultCue", "greenFelt"])
    assert.ok(policy.itemIds.has(id));
  for (const id of ["lotteryTicket", "bitcoin", "scratcher", "chaster"])
    assert.equal(policy.itemIds.has(id), false);
});
test("Atlantis Pool bots never call the paid entry path, even for guests", async () => {
  const source=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const start=source.indexOf('    async function startPoolBotMatch()');
  const end=source.indexOf('    function renderPoolRackAnimation',start);
  let racks=0;
  const context={IS_ATLANTIS:true,document:{getElementById:()=>({value:'hard'})},
    setPoolMatchFeltMode(){},choosePoolOpponentFeltId:()=>null,poolBotConfig:()=>({label:'Hard'}),
    animatePoolRack(){racks++;},requireSignedIn(){throw Error('Paid path reached');}};
  const startMatch=vm.runInNewContext(source.slice(start,end)+';startPoolBotMatch',context);
  await startMatch();
  assert.equal(racks,1);assert.equal(context.poolMatchStake,0);assert.equal(context.poolMatchReward,0);
  assert.equal(context.poolBotEnabled,true);
});
test("daily streak increases safely, caps at thirty percent and resets after a gap", async () => {
  const {readState}=require('./rewards');
  const date='2026-09-11';
  const slot={slotStart:new Date('2026-09-11T14:00:00Z'),nextStart:new Date('2026-09-12T14:00:00Z')};
  const previous=offset=>new Date(Date.parse(date+'T00:00:00Z')-offset*86400000).toISOString().slice(0,10);
  for(const [offsets,expected] of [[[],100],[[1,2],102],[[2,3],100],[Array.from({length:31},(_,i)=>i+1),130]]) {
    const client={async query(sql){return {rows:sql.startsWith('SELECT period')?offsets.map(offset=>({period:previous(offset)})):[]};}};
    const state=await readState(client,'fixture',slot,date);
    assert.equal(state.quests[0].reward_coins,expected);
    assert.ok(state.quests.every(q=>q.reward_coins<=130));
  }
});
test("shared interface preserves core shell and game code with its own theme and trident", () => {
  const source = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const html = require("./atlantis-interface").render(source);
  for (const id of [
    "tabBar",
    "chatWrapper",
    "communityChatPanel",
    "navigationGreeting",
    "poolPanel",
    "typingPanel",
    "dailyPanel",
  ])
    assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /Welcome to Atlantis Chat!/);
  assert.doesNotMatch(html, /<div class="typing-training-links">/);
  assert.match(html, /🔱/);
  assert.doesNotMatch(html, /https:\/\/illicit\.up\.railway\.app/);
  assert.doesNotMatch(html, /id="(?:adultToggle|adultModeSettingBtn|assistantToggle|omertaAssistant)"/);
  assert.doesNotMatch(html, /id="ageModal"|<span class="setting-label">18\+ Mode<\/span>/);
  for (const marker of [
    'id="chasterArcadeContext"',
    'id="chasterArcadeContextText"',
    'id="chasterArcadeSettingsBtn"',
    'id="chasterModeSetting"',
    '<span class="setting-label">18+ Mode</span>',
    '<strong>Chaster mode</strong>',
  ]) assert.equal(html.includes(marker), false, marker);
  assert.doesNotMatch(html, /<span class="setting-label">Chaster mode<\/span>/);
  assert.doesNotMatch(html, /id="tabInfo"|class="info-disclaimer-content legal-hub"|What is Omerta Chat\?/);
  assert.match(html, /id="infoView" style="display: none;"><\/div>/);
  assert.match(html, /id="tabMarket"[^>]*>🛒<\/button>/);
  assert.doesNotMatch(html, /PG Arcade|Atlantis brings the Omerta interface|Atlantis is a PG network/);
  const visibleMarkup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  assert.doesNotMatch(visibleMarkup, /\bOmerta\b|\bPG\b|family-friendly|all-ages|id="tabInfo"|data-chat-channel="nsfw"/);
  for (const match of html.matchAll(
    /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g,
  ))
    if (match[1].trim()) assert.doesNotThrow(() => new vm.Script(match[1]));
});
