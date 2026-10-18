"use strict";

const { collectSteam } = require("./sources/steam");
const { collectSteamHistory } = require("./sources/steamhistory");
const { collectGokz } = require("./sources/gokz");
const { collectCommunityBanList } = require("./sources/communitybanlist");
const { collectSourcebans } = require("./sources/sourcebans");
const { scoreTrust, durationClass } = require("./scoring/trust");
const { planCase } = require("./cases/plan");
const { decorateBans } = require("./cases/store");
const { notify } = require("./cases/webhook");
const { log } = require("./log");

const SOURCES = [
  { name: "steam", flag: "steam", sourceKey: "steam_api", community: "steam", collect: collectSteam },
  { name: "steamhistory", flag: "steamhistory", sourceKey: "steamhistory", community: "steamhistory", collect: collectSteamHistory },
  { name: "gokz", flag: "gokz", sourceKey: "gokz", community: "gokz", collect: collectGokz },
  { name: "communitybanlist", flag: "communitybanlist", sourceKey: "communitybanlist", community: "communitybanlist", collect: collectCommunityBanList },
  { name: "sourcebans", flag: "sourcebans", sourceKey: null, community: null, collect: collectSourcebans },
];

async function runTrustCheck({
  config,
  db,
  store,
  http,
  cache,
  cursor,
  now = Date.now(),
  fetchImpl,
  sources = SOURCES,
  userAgent = "IllicitTrustChecker/0.1",
}) {
  const summary = { targets: 0, casesQueued: 0, sources: {} };
  try {
    summary.weights = await db.seedTrustWeights();
  } catch (error) {
    summary.weights = { seeded: false, reason: "not_allowed" };
    log("error", { msg: "weight seed skipped", detail: error.message });
  }

  const targets = await db.listSteamIds();
  const banSources = await db.listBanSources();
  summary.targets = targets.length;
  if (!targets.length) {
    log("info", { msg: "no linked steam ids visible; apply supabase/migrations/20261018170000_trust_enable_reads.sql if rows exist" });
  }
  const ctx = { config, http, cache, cursor, now, targets, banSources };
  const grouped = new Map();
  const ages = {};

  function cleanBan(ban) {
    return {
      steamId64: ban.steamId64,
      category: ban.category,
      status: ban.status,
      permanent: ban.permanent,
      durationDays: ban.durationDays,
      bannedAt: ban.bannedAt || null,
      expiresAt: ban.expiresAt || null,
      externalRef: ban.externalRef,
      count: ban.count || 1,
    };
  }

  function addBan(steamId64, sourceKey, ban) {
    const list = grouped.get(steamId64) || [];
    const clean = cleanBan(ban);
    list.push({ ...clean, sourceKey, durationClass: durationClass(clean) });
    grouped.set(steamId64, list);
  }

  for (const source of sources) {
    if (!config.flags[source.flag]) {
      summary.sources[source.name] = { skipped: "disabled" };
      continue;
    }
    let result;
    try {
      result = await source.collect(ctx);
    } catch (error) {
      summary.sources[source.name] = { error: "collector_failed" };
      log("error", { msg: "source failed", source: source.name, detail: error.message });
      continue;
    }
    summary.sources[source.name] = {
      skipped: result.skipped || null,
      error: result.error || null,
      fresh: (result.fresh || []).length,
      cached: (result.cached || []).length,
      requests: result.requests || 0,
    };
    if (result.ages) Object.assign(ages, result.ages);
    for (const group of [...(result.fresh || []), ...(result.cached || [])]) {
      const sourceKey = group.sourceKey || source.sourceKey;
      for (const ban of group.bans || []) addBan(group.steamId64, sourceKey, ban);
    }
    for (const group of result.fresh || []) {
      const sourceKey = group.sourceKey || source.sourceKey;
      const community = group.community || source.community || sourceKey;
      try {
        const seenBefore = new Date(now);
        for (const ban of group.bans || []) {
          await db.recordExternalBan({
            ...cleanBan(ban),
            sourceKey,
            community,
            steamId64: group.steamId64,
          });
        }
        if (group.complete !== false) {
          await db.markExternalBansRemoved(group.steamId64, sourceKey, seenBefore);
        }
      } catch (error) {
        summary.sources[source.name].error = "record_failed";
        log("error", { msg: "record failed", source: source.name, detail: error.message });
      }
    }
  }

  for (const target of targets) {
    const account = await store.account(target.illicitId);
    const bans = decorateBans(grouped.get(target.steamId64) || [], account);
    const scored = scoreTrust({ bans, accountAgeDays: ages[target.steamId64], now });
    let dbScore = null;
    try {
      dbScore = await db.computeTrust(target.illicitId);
    } catch (error) {
      log("error", { msg: "compute_trust failed", detail: error.message });
    }
    const decision = planCase({ previous: account, scored, bans });
    if (decision.queue || decision.openCaseId) {
      const queued = await store.queue({ target, scored, dbScore, bans });
      if (queued.created) {
        summary.casesQueued += 1;
        try {
          await notify({ config, row: queued.created, fetch: fetchImpl, userAgent });
        } catch (error) {
          log("error", { msg: "webhook skipped", detail: error.message });
        }
      }
    } else {
      await store.remember({ target, scored, bans });
    }
  }

  return summary;
}

module.exports = { runTrustCheck, SOURCES };
