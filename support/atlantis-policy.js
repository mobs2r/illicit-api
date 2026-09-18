"use strict";
// This is an allow-list, not a hidden adult-mode preference. New Omerta routes
// must be reviewed before becoming reachable on the Atlantis deployment.
const enabled = process.env.PRODUCT_PROFILE === "atlantis";
const providers = new Set(["steam", "google", "discord", "twitch"]);
const games = new Set([
  "typing",
  "pool",
  "chess",
  "feed",
  "place",
  "daily",
  "rewards",
  "library",
]);
const catalog = require("../apps/atlantis/public/catalog");
const itemIds = new Set(catalog.map((item) => item.id));
for (const id of [
  "clash",
  "defaultCueBall",
  "greenFelt",
  "defaultCue",
  "redTrail",
])
  itemIds.add(id);
const reactions = {
  wave: "👋",
  heart: "💙",
  star: "⭐",
  like: "👍",
  laugh: "😄",
};
const reactionEntries = Object.keys(reactions).map((name) => ({
  name,
  code: `:${name}:`,
  iconUrl: `/atlantis-reactions/${name}.svg`,
  provider: "atlantis",
}));
const socketTypes = new Set([
  "auth",
  "chat_join",
  "chat_leave",
  "chat_message",
  "chat_edit",
  "chat_delete",
  "chat_react",
  "pool_join",
  "pool_leave",
  "pool_create",
  "pool_action",
  "pool_invite",
  "pool_accept",
  "pool_shot",
  "pool_update",
  "ping",
]);
const allowedApi = [
  /^\/api\/library\/(?:webfishing_lure|super_animal_royale|minecraft)\/(?:metadata|players)$/,
  /^\/api\/auth\/(?:config|session-token|link-ticket|register|local|2fa\/verify|recovery\/(?:request|reset))$/,
  /^\/api\/me(?:\/(?:refresh-b1|refresh-sar|identities|identity|identity-display|google-profile-display|credentials|account|connections|socials|2fa(?:\/(?:setup|enable))?|recovery|recovery-codes|phone\/(?:request|verify)))?$/,
  /^\/api\/(?:logout|logout-all|sessions(?:\/[^/]+)?|settings|guide|transactions)$/,
  /^\/api\/public\/(?:leaderboard|weekly-leaderboard|global-stats|tip-leaderboard|players\/search|b1-collectors(?:\/refresh)?|b1count\/[^/]+|profile\/(?:username\/|id\/|uid\/)?[^/]+|item\/[^/]+)$/,
  /^\/api\/chat\/(?:history|resolve-user|dm-contacts|dm-threads|rooms|message(?:\/\d+(?:\/reaction)?)?|moderation(?:\/(?:message\/\d+\/hide|ban|unban))?)$/,
  /^\/api\/game\/(?:zap|send|typing\/(?:start|submit|stats|races(?:\/(?:quickplay|[^/]+)(?:\/(?:join|start|progress|leave))?)?)|pool-result)$/,
  /^\/api\/(?:arcade\/shop|arcade\/buy|shop\/items|shop\/buy|inventory(?:\/(?:overview|equip|repair|effects|[^/]+\/preferences))?)$/,
  /^\/api\/(?:auction(?:\/(?:history\/[^/]+|list|cancel-listing|buy|buy-order|cancel-order|fill-order))?|trades(?:\/(?:create|respond))?|trade-candidates(?:\/hide)?|follows\/add|friends(?:\/(?:add|accept|remove))?)$/,
  /^\/api\/(?:rewards(?:\/claim)?|chess\/rooms(?:\/[a-f0-9]+)?|place(?:\/world(?:\/config|\/pixel|\/batch)?|\/palette|\/pixel)?)$/,
];
function httpAllowed(path) {
  if (
    path === "/" ||
    [
      "/index.html",
      "/index.php",
      "/health",
      "/ready",
      "/interface-languages.js",
      "/community-pages.css",
      "/assets/library/minecraft.jpg",
      "/assets/library/webfishing.jpg",
      "/library-assets/hls.min.js",
      "/manifest.webmanifest",
      "/atlantis-icon.svg",
    ].includes(path)
  )
    return true;
  if (/^\/atlantis-reactions\/(wave|heart|star|like|laugh)\.svg$/.test(path))
    return true;
  if (
    /^\/arcade-lab\/(chess|feed|place)$/.test(path) ||
    /^\/arcade-assets\/[\w.-]+$/.test(path)
  )
    return true;
  if (/^\/auth\/[^/]+(?:\/callback)?\/?$/.test(path))
    return providers.has(path.split("/")[2]);
  return allowedApi.some((pattern) => pattern.test(path));
}
function socketAllowed(data) {
  return (
    socketTypes.has(data.type) &&
    data.channel !== "nsfw" &&
    !data.adultSession &&
    !data.gifUrl &&
    !data.gif_url &&
    !(Number(data.wager) > 0) &&
    !(Number(data.bet) > 0)
  );
}
function assertText(body, options = {}) {
  if (!enabled) return;
  // External media is not automatically PG just because its host is trusted.
  // Text still uses the shared server moderation/ban/hide system as well.
  if (
    options.gifUrl ||
    options.gif_url ||
    /(?:https?:\/\/|www\.|\b(?:porn|sex|fuck|shit|chaster|e621)\b)/i.test(
      String(body || ""),
    )
  ) {
    throw Object.assign(
      new Error(
        "Keep Atlantis chat family-friendly. Links and external GIFs are unavailable here.",
      ),
      { status: 400, statusCode: 400 },
    );
  }
}
function middleware(req, res, next) {
  if (!enabled) return next();
  if (process.env.ATLANTIS_PRIVATE_PASSWORD && req.path !== "/health") {
    const { timingSafeEqual } = require("node:crypto");
    const auth = String(req.headers.authorization || "");
    const pair = auth.startsWith("Basic ")
      ? Buffer.from(auth.slice(6), "base64").toString()
      : "";
    const value = Buffer.from(pair.slice(pair.indexOf(":") + 1)),
      expected = Buffer.from(process.env.ATLANTIS_PRIVATE_PASSWORD);
    if (
      pair.indexOf(":") < 1 ||
      value.length !== expected.length ||
      !timingSafeEqual(value, expected)
    )
      return res
        .set("WWW-Authenticate", 'Basic realm="Atlantis"')
        .status(401)
        .end();
  }
  // Express matches routes case-insensitively; decode before policy evaluation.
  let route;
  try {
    route =
      decodeURIComponent(req.path).toLowerCase().replace(/\/+$/, "") || "/";
  } catch (_) {
    return res.status(400).json({ error: "Invalid path" });
  }
  if (route === "/api/integrations/catalog") return res.json({ providers: [] });
  if (route === "/api/chat/emotes")
    return res.json({
      emotes: reactionEntries,
      count: reactionEntries.length,
      steamLinked: false,
    });
  if (
    route === "/api/public/top-emotes" ||
    /^\/api\/public\/player-emotes\/[^/]+$/.test(route)
  )
    return res.json({ emotes: [], count: 0 });
  if (!httpAllowed(route))
    return res
      .status(404)
      .json({ error: "This feature is not part of Atlantis Chat." });
  if (req.query.adult || req.query.channel === "nsfw")
    return res.status(403).json({ error: "Atlantis is a PG network." });
  const original = res.json.bind(res);
  res.json = (payload) => {
    if (route === "/api/auth/config" && payload?.providers)
      payload = {
        ...payload,
        providers: Object.fromEntries(
          Object.entries(payload.providers).filter(
            ([key]) => providers.has(key) || key === "local",
          ),
        ),
      };
    return original(payload);
  };
  next();
}
function bodyPolicy(req, res, next) {
  if (!enabled) return next();
  const body = req.body || {};
  if (
    body.channel === "nsfw" ||
    body.adult === true ||
    body.includeAdult === true ||
    body.gifUrl ||
    body.gif_url ||
    Number(body.wager) > 0 ||
    Number(body.bet) > 0 ||
    (body.provider && !providers.has(body.provider))
  )
    return res
      .status(403)
      .json({ error: "This option is unavailable on Atlantis." });
  const item = body.itemId || body.item_id;
  if (item && !itemIds.has(item))
    return res
      .status(400)
      .json({ error: "Choose an item from the Atlantis collection." });
  next();
}
module.exports = {
  enabled,
  providers,
  games,
  itemIds,
  catalog,
  reactions,
  reactionEntries,
  socketAllowed,
  httpAllowed,
  middleware,
  bodyPolicy,
  assertText,
};
