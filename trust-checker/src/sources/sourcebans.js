"use strict";

const { formats, parseSteamId } = require("../ids/steam");
const { categoryFromToken } = require("../classify");
const { takeWindow } = require("../util/rotate");

const WEEK = 7 * 24 * 60 * 60 * 1000;

const APPROVED = [
  { sourceKey: "sb_houseofclimb", host: "bans.houseofclimb.com" },
  { sourceKey: "sb_snksrv", host: "bans.snksrv.com" },
  { sourceKey: "sb_blackwonder", host: "bans.blackwonder.tf" },
  { sourceKey: "sb_panda", host: "bans.panda-community.com" },
  { sourceKey: "sb_loos", host: "sb.looscommunity.com" },
  { sourceKey: "sb_gmodgaming", host: "bans.gmodgaming.com" },
];

const DENY_PARTS = [
  "lazypurple.com",
  "edan.gg",
  "gamrs.co",
  "csiservers",
  "skial",
  "vandam",
];

function hostDenied(host) {
  const name = String(host || "").toLowerCase();
  return DENY_PARTS.some((part) => name === part || name.endsWith(`.${part}`) || name.includes(part));
}

function approvedSite(sourceKey) {
  return APPROVED.find((site) => site.sourceKey === sourceKey) || null;
}

function searchUrl(host, steamText) {
  if (hostDenied(host) || !APPROVED.some((site) => site.host === host)) {
    throw new Error("sourcebans host is not approved");
  }
  const url = new URL(`https://${host}/index.php`);
  url.searchParams.set("p", "banlist");
  url.searchParams.set("searchText", steamText);
  url.searchParams.set("Submit", "Search");
  url.searchParams.set("advSearch", steamText);
  url.searchParams.set("advType", "steamid");
  return url.toString();
}

function decode(text) {
  return String(text)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#0*39;/g, "'");
}

function strip(html) {
  return decode(String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")).trim();
}

function lengthInfo(htmlWindow, text) {
  const endedClass = /listtable_[^"' ]*unbanned/i.test(htmlWindow);
  const unbanned = /\(\s*u\s*\)|\bunbanned\b/i.test(text);
  const expired = /\(\s*e\s*\)|\bexpired\b/i.test(text);
  const permanent = /listtable_[^"' ]*permanent/i.test(htmlWindow) || /\bpermanent\b|\bperma\b/i.test(text);
  const length = /(\d+)\s*(minute|min|hour|hr|day|week|month)/i.exec(text);
  if (!unbanned && !expired && !endedClass && !permanent && !length) return null;
  let durationDays = null;
  if (length) {
    const n = Number(length[1]);
    const unit = length[2].toLowerCase();
    if (unit.startsWith("min")) durationDays = n / 1440;
    else if (unit.startsWith("h")) durationDays = n / 24;
    else if (unit.startsWith("day")) durationDays = n;
    else if (unit.startsWith("week")) durationDays = n * 7;
    else durationDays = n * 30;
  }
  let status = "active";
  if (unbanned) status = "overturned";
  else if (expired || endedClass) status = "expired";
  return {
    permanent: permanent && !length,
    durationDays: permanent && !length ? null : durationDays,
    status,
  };
}

const ID_RE = /STEAM_[0-5]:[01]:\d+|\[U:1:\d+\]|7656119\d{10}/i;

function tableRows(html) {
  const rows = [];
  const re = /<tr\b[^>]*>[\s\S]*?<\/tr>/gi;
  let match;
  while ((match = re.exec(html))) rows.push(match[0]);
  return rows;
}

function parseSourcebansHtml(html, steamId64) {
  const wanted = parseSteamId(steamId64);
  if (!wanted) return [];
  const rows = tableRows(html);
  const bans = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const text = strip(row);
    const idMatch = ID_RE.exec(text);
    if (!idMatch || parseSteamId(idMatch[0]) !== wanted) continue;
    if (/name=["']searchText["']/i.test(row) && !/listtable/i.test(row)) continue;
    let length = lengthInfo(row, text);
    let datedText = text;
    if (!length && i > 0) {
      const prev = rows[i - 1];
      const prevText = strip(prev);
      if (!ID_RE.test(prevText)) {
        const paired = lengthInfo(prev, prevText);
        if (paired) {
          length = paired;
          datedText = `${prevText} ${text}`;
        }
      }
    }
    if (!length) continue;
    const dated = /(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2}))?/.exec(datedText);
    const bannedAt = dated ? new Date(`${dated[1]}T${dated[2] || "00:00:00"}Z`).toISOString() : null;
    const category = categoryFromToken(datedText.replace(idMatch[0], " "));
    const refDate = dated ? dated[1] : "nodate";
    const expiresAt = !length.permanent && length.durationDays != null && bannedAt
      ? new Date(new Date(bannedAt).getTime() + length.durationDays * 86400000).toISOString()
      : null;
    bans.push({
      steamId64: wanted,
      category,
      bannedAt,
      expiresAt,
      permanent: length.permanent,
      durationDays: length.durationDays,
      status: length.status,
      externalRef: `sb:${refDate}:${length.permanent ? "perm" : length.durationDays}:${category}`,
      count: 1,
    });
  }
  const seen = new Set();
  return bans.filter((ban) => {
    if (seen.has(ban.externalRef)) return false;
    seen.add(ban.externalRef);
    return true;
  });
}

function activeSites(banSources) {
  const sites = [];
  for (const site of APPROVED) {
    const row = (banSources || []).find((source) => source.source_key === site.sourceKey && source.enabled);
    if (!row) continue;
    if (row.base_url) {
      let host = "";
      try {
        host = new URL(row.base_url).host;
      } catch {
        continue;
      }
      if (host !== site.host || hostDenied(host)) continue;
    }
    sites.push(site);
  }
  return sites;
}

async function collectSourcebans(ctx) {
  const sites = activeSites(ctx.banSources);
  if (!sites.length) return { skipped: "not_in_ban_sources", fresh: [], cached: [] };
  const fresh = [];
  const cached = [];
  let requests = 0;
  for (const site of sites) {
    const items = await takeWindow(ctx.cursor, site.sourceKey, ctx.targets, ctx.config.fetchLimit);
    const allowHosts = APPROVED.map((entry) => entry.host);
    for (const target of items) {
      const forms = formats(target.steamId64);
      const found = [];
      let allFreshOk = true;
      let anyFresh = false;
      let hostBlocked = false;
      let matched = false;
      for (const value of [forms.steam2, forms.steam3, forms.id64]) {
        if (matched) break;
        const cacheKey = `sb:${site.host}:${value}:${target.steamId64}`;
        const hit = await ctx.cache.get(cacheKey);
        if (hit) {
          found.push(...hit);
          if (hit.length) matched = true;
          continue;
        }
        let response;
        try {
          response = await ctx.http.get(searchUrl(site.host, value), {
            accept: "text/html",
            failClosed: true,
            allowHosts,
          });
        } catch (error) {
          return { error: error.message, fresh, cached, requests };
        }
        requests += 1;
        if (!response.ok) {
          allFreshOk = false;
          if (response.reason === "cloudflare_blocked") {
            hostBlocked = true;
            break;
          }
          continue;
        }
        anyFresh = true;
        const bans = parseSourcebansHtml(response.body, target.steamId64);
        await ctx.cache.set(cacheKey, bans, WEEK);
        found.push(...bans);
        if (bans.length) matched = true;
      }
      const deduped = [];
      const seen = new Set();
      for (const ban of found) {
        if (seen.has(ban.externalRef)) continue;
        seen.add(ban.externalRef);
        deduped.push(ban);
      }
      const bucket = anyFresh ? fresh : cached;
      if (anyFresh || deduped.length) {
        bucket.push({
          steamId64: target.steamId64,
          sourceKey: site.sourceKey,
          community: site.host,
          bans: deduped,
          complete: anyFresh && allFreshOk && !hostBlocked,
        });
      }
      if (hostBlocked) break;
    }
  }
  return { fresh, cached, requests };
}

module.exports = {
  APPROVED,
  DENY_PARTS,
  searchUrl,
  parseSourcebansHtml,
  collectSourcebans,
  activeSites,
  hostDenied,
};
