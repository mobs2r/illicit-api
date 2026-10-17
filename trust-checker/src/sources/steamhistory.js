"use strict";

const { categoryFromToken } = require("../classify");
const { isId64 } = require("../ids/steam");
const { rotate } = require("../util/rotate");

// TODO: SteamHistory.net has not published a response shape for this checker.
// A blank key or a blank URL skips with no HTTP at all. Paths under /api/ and
// /search/ on steamhistory.net are refused because robots.txt disallows them.
// Do not scrape the site.

function refusedSteamHistoryUrl(raw) {
  if (!raw) return "endpoint_unknown";
  let url;
  try {
    url = new URL(raw);
  } catch {
    return "bad_url";
  }
  if (url.protocol !== "https:") return "https_only";
  if (/steamhistory\.net$/i.test(url.hostname) && /^\/(api|search)(\/|$)/i.test(url.pathname)) {
    return "robots_blocked_path";
  }
  return null;
}

function parseSteamHistory(body) {
  if (!body || body.todo !== "steamhistory" || !Array.isArray(body.bans)) {
    return { recognized: false, bans: [] };
  }
  const bans = [];
  for (const row of body.bans) {
    const steamId64 = String(row.steamid64 || "");
    if (!isId64(steamId64)) continue;
    const permanent = Boolean(row.permanent) || !row.expires_at;
    bans.push({
      steamId64,
      category: categoryFromToken(row.ban_type),
      bannedAt: row.banned_at || null,
      expiresAt: permanent ? null : row.expires_at,
      permanent,
      durationDays: row.duration_days == null ? null : Number(row.duration_days),
      status: row.status === "expired" || row.status === "overturned" ? row.status : "active",
      externalRef: `steamhistory:${row.ref || row.ban_type || "ban"}`,
      count: 1,
    });
  }
  return { recognized: true, bans };
}

async function collectSteamHistory(ctx) {
  if (!ctx.config.steamHistoryKey) return { skipped: "no_key", fresh: [], cached: [] };
  const refusal = refusedSteamHistoryUrl(ctx.config.steamHistoryUrl);
  if (refusal) return { skipped: refusal, fresh: [], cached: [] };
  const row = (ctx.banSources || []).find((source) => source.source_key === "steamhistory" && source.enabled);
  if (!row) return { skipped: "not_in_ban_sources", fresh: [], cached: [] };
  const { items, next } = rotate(ctx.targets, ctx.cursor.get("steamhistory"), ctx.config.fetchLimit);
  ctx.cursor.set("steamhistory", next);
  const fresh = [];
  const cached = [];
  let requests = 0;
  for (const target of items) {
    const cacheKey = `steamhistory:${target.steamId64}`;
    const hit = ctx.cache.get(cacheKey);
    if (hit) {
      cached.push({ steamId64: target.steamId64, bans: hit });
      continue;
    }
    const url = new URL(ctx.config.steamHistoryUrl);
    url.searchParams.set("steamid64", target.steamId64);
    const response = await ctx.http.get(url.toString(), {
      accept: "application/json",
      failClosed: true,
    });
    requests += 1;
    if (!response.ok) return { error: response.reason, fresh, cached, requests };
    const parsed = parseSteamHistory(response.body);
    if (!parsed.recognized) return { error: "unrecognized_payload", fresh, cached, requests };
    const bans = parsed.bans.filter((ban) => ban.steamId64 === target.steamId64);
    ctx.cache.set(cacheKey, bans, 7 * 24 * 60 * 60 * 1000);
    fresh.push({ steamId64: target.steamId64, bans });
  }
  return { fresh, cached, requests };
}

module.exports = {
  collectSteamHistory,
  parseSteamHistory,
  refusedSteamHistoryUrl,
};
