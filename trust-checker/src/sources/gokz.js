"use strict";

const { categoryFromToken } = require("../classify");
const { isId64 } = require("../ids/steam");
const { rotate } = require("../util/rotate");

const WEEK = 7 * 24 * 60 * 60 * 1000;

function parseGokz(body, now) {
  const rows = Array.isArray(body) ? body : [];
  const bans = [];
  for (const row of rows) {
    const steamId64 = String(row.steamid64 || "");
    if (!isId64(steamId64)) continue;
    const created = row.created_on ? new Date(row.created_on) : null;
    const expires = row.expires_on ? new Date(row.expires_on) : null;
    const createdOk = created && !Number.isNaN(created.getTime());
    const expiresOk = expires && !Number.isNaN(expires.getTime());
    const permanent = !expiresOk;
    const status = expiresOk && expires.getTime() < now ? "expired" : "active";
    bans.push({
      steamId64,
      category: categoryFromToken(row.ban_type),
      bannedAt: createdOk ? created.toISOString() : null,
      expiresAt: permanent ? null : expires.toISOString(),
      permanent: permanent && status !== "expired",
      durationDays: !permanent && createdOk ? (expires.getTime() - created.getTime()) / 86400000 : null,
      status,
      externalRef: `gokz:${row.id == null ? "ban" : row.id}`,
      count: 1,
    });
  }
  return bans;
}

async function collectGokz(ctx) {
  const row = (ctx.banSources || []).find((source) => source.source_key === "gokz" && source.enabled);
  if (!row) return { skipped: "not_in_ban_sources", fresh: [], cached: [] };
  const { items, next } = rotate(ctx.targets, ctx.cursor.get("gokz"), ctx.config.fetchLimit);
  ctx.cursor.set("gokz", next);
  const fresh = [];
  const cached = [];
  let requests = 0;
  for (const target of items) {
    const cacheKey = `gokz:${target.steamId64}`;
    const hit = ctx.cache.get(cacheKey);
    if (hit) {
      cached.push({ steamId64: target.steamId64, bans: hit });
      continue;
    }
    const url = `https://kztimerglobal.com/api/v2/bans?steamid64=${target.steamId64}`;
    const response = await ctx.http.get(url, { accept: "application/json", failClosed: false });
    requests += 1;
    if (!response.ok) return { error: response.reason, fresh, cached, requests };
    const bans = parseGokz(response.body, ctx.now).filter((ban) => ban.steamId64 === target.steamId64);
    ctx.cache.set(cacheKey, bans, WEEK);
    fresh.push({ steamId64: target.steamId64, bans });
  }
  return { fresh, cached, requests };
}

module.exports = { collectGokz, parseGokz };
