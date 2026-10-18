"use strict";

// Off unless TRUST_SOURCE_COMMUNITYBANLIST=1 and TRUST_CBL_API_URL is set.
// /search/ on communitybanlist.com is a scrape and is always refused.
// /graphql is not called unless an operator sets that exact URL and robots.txt allows it.

function refusedCommunityUrl(raw) {
  if (!raw) return "endpoint_unknown";
  let url;
  try {
    url = new URL(raw);
  } catch {
    return "bad_url";
  }
  if (url.protocol !== "https:") return "https_only";
  if (/communitybanlist\.com$/i.test(url.hostname) && /^\/search(\/|$)/i.test(url.pathname)) {
    return "robots_blocked_path";
  }
  return null;
}

async function collectCommunityBanList(ctx) {
  const refusal = refusedCommunityUrl(ctx.config.cblApiUrl);
  if (refusal) return { skipped: refusal, fresh: [], cached: [] };
  const row = (ctx.banSources || []).find((source) => source.source_key === "communitybanlist" && source.enabled);
  if (!row) return { skipped: "not_in_ban_sources", fresh: [], cached: [] };
  // TODO: no confirmed response shape. Do not guess /graphql or /search/.
  return { skipped: "endpoint_unknown", fresh: [], cached: [] };
}

module.exports = { collectCommunityBanList, refusedCommunityUrl };
