"use strict";
// This is an allow-list, not a hidden adult-mode preference. New Omerta routes
// must be reviewed before becoming reachable on the Atlantis deployment.
const enabled = process.env.PRODUCT_PROFILE === "atlantis";
const safeGifs = require('./atlantis-gifs');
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
  /^\/api\/chat\/gifs\/search$/,
  /^\/api\/library\/(?:webfishing_lure|super_animal_royale|minecraft)\/(?:metadata|players)$/,
  /^\/api\/auth\/(?:config|session-token|link-ticket|register|local|2fa\/verify|recovery\/(?:request|reset))$/,
  /^\/api\/me(?:\/(?:refresh-b1|refresh-sar|identities|identity|identity-display|google-profile-display|credentials|account|connections|socials|2fa(?:\/(?:setup|enable))?|recovery|recovery-codes|phone\/(?:request|verify)))?$/,
  /^\/api\/(?:logout|logout-all|sessions(?:\/[^/]+)?|settings|transactions)$/,
  /^\/api\/public\/(?:leaderboard|weekly-leaderboard|global-stats|tip-leaderboard|players\/search|b1-collectors(?:\/refresh)?|b1count\/[^/]+|profile\/(?:username\/|id\/|uid\/)?[^/]+|item\/[^/]+)$/,
  /^\/api\/chat\/(?:safety|blocks|reports(?:\/\d+\/review)?|history|resolve-user|dm-contacts|dm-threads|rooms|message(?:\/\d+(?:\/reaction)?)?|moderation(?:\/(?:message\/\d+\/hide|ban|unban))?)$/,
  /^\/api\/game\/(?:zap|send|typing\/(?:start|submit|stats|races(?:\/(?:quickplay|[^/]+)(?:\/(?:join|start|progress|leave))?)?)|pool-result)$/,
  /^\/api\/(?:arcade\/shop|arcade\/buy|shop\/items|shop\/buy|inventory(?:\/(?:overview|equip|repair|effects|[^/]+\/preferences))?)$/,
  /^\/api\/(?:follows\/add|friends(?:\/(?:add|accept|remove))?)$/,
  // Staff moderation panel data. Every route re-checks site moderator role server-side.
  /^\/api\/admin\/chat\/(?:me|overview|messages(?:\/\d+\/(?:hide|restore))?|users(?:\/[^/]+(?:\/purge)?)?|restrictions(?:\/remove)?|audit|terms(?:\/delete)?)$/,
  /^\/api\/admin\/place\/(?:pixel|region(?:\/clear)?|users\/[^/]+\/clear|audit)$/,
  /^\/api\/(?:rewards(?:\/claim)?|chess\/rooms(?:\/[a-f0-9]+)?|place(?:\/world(?:\/config|\/pixel|\/batch)?|\/palette|\/pixel)?)$/,
];
const restrictedRoute = /^(?:\/auth\/chaster(?:\/|$)|\/api\/(?:guide|(?:chaster|chasterstrike)(?:\/|$)|(?:adult|nsfw|e621|lovense|pishock)(?:[-/]|$)))/i;
const restrictedKey = /^(?:adult|nsfw|chaster|e621|lovense|pishock)(?:_|[A-Z]|$)|_(?:adult|nsfw|chaster|e621|lovense|pishock)(?:_|$)/i;
const restrictedText = /(?:https?:\/\/|www\.)?(?:chaster(?:\.app)?|e621(?:\.net)?|lovense(?:\.com)?|pishock|nsfw)/i;

function sanitizePayload(value, route = "") {
  if (Array.isArray(value)) {
    const items = value
      .map((item) => sanitizePayload(item, route))
      .filter((item) => item !== undefined);
    if (/^\/api\/chat\/(?:history|message)/.test(route)) {
      return items.filter((item) => {
        if (!item || typeof item !== "object") return true;
        const channel = String(item.channel || "").toLowerCase();
        const body = String(item.body || item.content || "");
        return !["nsfw", "trade"].includes(channel) && !restrictedText.test(body);
      });
    }
    return items;
  }
  if (!value || typeof value !== "object") return value;
  const output = {};
  for (const [key, child] of Object.entries(value)) {
    if (restrictedKey.test(key) || /^(?:provider|type)$/i.test(key) && restrictedText.test(String(child))) continue;
    const cleaned = sanitizePayload(child, route);
    if (cleaned !== undefined) output[key] = cleaned;
  }
  return output;
}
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
      "/chat-assets/giphy.png",
      "/community-qol.js",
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
  if (/^\/admin\/chat(?:\/(?:app\.js|style\.css))?$/.test(path)) return true;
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
    !["nsfw", "trade"].includes(String(data.channel || "").toLowerCase()) &&
    !data.adultSession &&
    !data.gifUrl &&
    !data.gif_url &&
    !(Number(data.wager) > 0) &&
    !(Number(data.bet) > 0) &&
    !/(?:https?:\/\/|www\.|\b(?:chaster|e621|lovense|pishock|nsfw)\b)/i.test(String(data.content || data.body || ""))
  );
}
function assertText(body, options = {}) {
  if (!enabled) return;
  // A trusted host alone is insufficient: require a server-issued G-rated ticket.
  // Text still uses the shared server moderation/ban/hide system as well.
  if (
    ((options.gifUrl || options.gif_url) && !safeGifs.approved(options.gifUrl || options.gif_url, options.gifToken)) ||
    /(?:https?:\/\/|www\.|\b(?:porn|sex|fuck|shit|chaster|e621)\b)/i.test(
      String(body || ""),
    )
  ) {
    throw Object.assign(
      new Error(
        "Keep Atlantis chat respectful. Choose a fresh GIF from the GIF picker; links are unavailable.",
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
  if (restrictedRoute.test(route))
    return res.status(404).json({ error: "This feature is not part of Atlantis Chat." });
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
  if (req.query.adult || req.query.includeAdult || ["nsfw", "trade"].includes(String(req.query.channel || "").toLowerCase()))
    return res.status(403).json({ error: "This option is unavailable." });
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
    return original(sanitizePayload(payload, route));
  };
  next();
}
function bodyPolicy(req, res, next) {
  if (!enabled) return next();
  const body = req.body || {};
  if (req.path === "/api/settings" && body.settings && typeof body.settings === "object"
      && Object.keys(body.settings).some((key) => restrictedKey.test(key)))
    return res.status(403).json({ error: "Atlantis settings are SFW only." });
  if (
    ["nsfw", "trade"].includes(String(body.channel || "").toLowerCase()) ||
    body.adult === true ||
    body.includeAdult === true ||
    ((body.gifUrl || body.gif_url) && !safeGifs.approved(body.gifUrl || body.gif_url, body.gifToken)) ||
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
  restrictedRoute,
  sanitizePayload,
  reactionEntries,
  socketAllowed,
  httpAllowed,
  middleware,
  bodyPolicy,
  assertText,
};
