"use strict";

const { chunk, rotate } = require("../util/rotate");
const { isId64 } = require("../ids/steam");

const DAY = 24 * 60 * 60 * 1000;

function parsePlayerBans(body, now) {
  const players = Array.isArray(body && body.players) ? body.players : [];
  const byId = new Map();
  for (const player of players) {
    const steamId64 = String(player.SteamId || player.steamid || "");
    if (!isId64(steamId64)) continue;
    const days = Number(player.DaysSinceLastBan);
    const bannedAt = Number.isFinite(days)
      ? new Date(now - days * 86400000).toISOString()
      : null;
    const bans = [];
    const vacCount = Number(player.NumberOfVACBans) || 0;
    if (player.VACBanned || vacCount > 0) {
      bans.push(ban(steamId64, "vac", "vac", bannedAt, Math.max(vacCount, 1)));
    }
    const gameCount = Number(player.NumberOfGameBans) || 0;
    if (gameCount > 0) {
      bans.push(ban(steamId64, "game", "game", bannedAt, gameCount));
    }
    if (player.CommunityBanned) {
      bans.push(ban(steamId64, "community", "community", bannedAt, 1));
    }
    const economy = String(player.EconomyBan || "none").toLowerCase();
    if (economy === "banned") {
      bans.push(ban(steamId64, "economy", "economy", bannedAt, 1));
    } else if (economy === "probation") {
      bans.push({
        ...ban(steamId64, "minor", "probation", bannedAt, 1),
        permanent: false,
        durationDays: null,
      });
    }
    byId.set(steamId64, bans);
  }
  return byId;
}

function ban(steamId64, category, ref, bannedAt, count) {
  return {
    steamId64,
    category,
    bannedAt,
    expiresAt: null,
    permanent: true,
    durationDays: null,
    status: "active",
    externalRef: ref,
    count,
  };
}

function parseSummaries(body, now) {
  const players = body && body.response && Array.isArray(body.response.players)
    ? body.response.players
    : [];
  const ages = {};
  for (const player of players) {
    const steamId64 = String(player.steamid || "");
    if (!isId64(steamId64)) continue;
    const created = Number(player.timecreated);
    ages[steamId64] = Number.isFinite(created) && created > 0
      ? (now - created * 1000) / 86400000
      : null;
  }
  return ages;
}

async function collectSteam(ctx) {
  if (!ctx.config.steamApiKey) return { skipped: "no_key", fresh: [], cached: [] };
  const row = (ctx.banSources || []).find((source) => source.source_key === "steam_api" && source.enabled);
  if (!row) return { skipped: "not_in_ban_sources", fresh: [], cached: [] };
  const { items, next } = rotate(ctx.targets, ctx.cursor.get("steam"), ctx.config.steamLimit);
  ctx.cursor.set("steam", next);
  const fresh = [];
  const cached = [];
  const ages = {};
  let requests = 0;
  for (const group of chunk(items, 100)) {
    const missingBans = [];
    for (const target of group) {
      const hit = ctx.cache.get(`steam:bans:${target.steamId64}`);
      if (hit) cached.push({ steamId64: target.steamId64, bans: hit });
      else missingBans.push(target);
      const ageHit = ctx.cache.get(`steam:age:${target.steamId64}`);
      if (ageHit !== null && ageHit !== undefined) ages[target.steamId64] = ageHit.accountAgeDays;
    }
    if (missingBans.length) {
      const ids = missingBans.map((row) => row.steamId64).join(",");
      const url = `https://api.steampowered.com/ISteamUser/GetPlayerBans/v1/?key=${encodeURIComponent(ctx.config.steamApiKey)}&steamids=${ids}`;
      const response = await ctx.http.get(url, {
        accept: "application/json",
        cacheKey: null,
        ttlMs: DAY,
      });
      requests += 1;
      if (!response.ok) return { error: response.reason, fresh, cached, ages, requests };
      const parsed = parsePlayerBans(response.body, ctx.now);
      for (const target of missingBans) {
        const bans = parsed.get(target.steamId64) || [];
        ctx.cache.set(`steam:bans:${target.steamId64}`, bans, DAY);
        fresh.push({ steamId64: target.steamId64, bans });
      }
    }
    const missingAges = group.filter((target) => !Object.prototype.hasOwnProperty.call(ages, target.steamId64));
    if (missingAges.length) {
      const ids = missingAges.map((row) => row.steamId64).join(",");
      const url = `https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(ctx.config.steamApiKey)}&steamids=${ids}`;
      const response = await ctx.http.get(url, { accept: "application/json" });
      requests += 1;
      if (response.ok) {
        const parsed = parseSummaries(response.body, ctx.now);
        for (const target of missingAges) {
          const accountAgeDays = Object.prototype.hasOwnProperty.call(parsed, target.steamId64)
            ? parsed[target.steamId64]
            : null;
          ages[target.steamId64] = accountAgeDays;
          ctx.cache.set(`steam:age:${target.steamId64}`, { accountAgeDays }, DAY);
        }
      }
    }
  }
  return { fresh, cached, ages, requests };
}

module.exports = { collectSteam, parsePlayerBans, parseSummaries };
