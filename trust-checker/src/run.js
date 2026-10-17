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

function union(left, right) {
  return Array.from(new Set([...(left || []), ...(right || [])]));
}

function mergeDecisions(local, remote) {
  if (!remote || !Array.isArray(remote.cases)) return local;
  const byId = new Map(remote.cases.map((row) => [row.id, row]));
  for (const row of local.cases) {
    const other = byId.get(row.id);
    if (other && other.status && other.status !== "pending") {
      row.status = other.status;
      row.note = other.note || row.note;
      row.audit = other.audit || row.audit;
    }
  }
  for (const [id, remoteAccount] of Object.entries(remote.accounts || {})) {
    const account = local.accounts[id] || { seenRefs: [], confirmedRefs: [], dismissedRefs: [], openCaseId: null };
    account.confirmedRefs = union(account.confirmedRefs, remoteAccount.confirmedRefs);
    account.dismissedRefs = union(account.dismissedRefs, remoteAccount.dismissedRefs);
    account.seenRefs = union(account.seenRefs, remoteAccount.seenRefs);
    if (account.openCaseId) {
      const row = local.cases.find((item) => item.id === account.openCaseId);
      if (row && row.status !== "pending") account.openCaseId = null;
    }
    local.accounts[id] = account;
  }
  return local;
}

async function pullDesk(config, fetchImpl) {
  if (!config.ingestUrl || !config.adminHash || !fetchImpl) return null;
  try {
    const response = await fetchImpl(config.ingestUrl, {
      headers: { authorization: `Bearer ${config.adminHash}` },
    });
    if (!response || !response.ok) return null;
    return await response.json();
  } catch (error) {
    log("error", { msg: "desk pull failed", detail: error.message });
    return null;
  }
}

async function pushDesk(config, fetchImpl, snapshot) {
  if (!config.ingestUrl || !config.adminHash || !fetchImpl) return;
  try {
    await fetchImpl(config.ingestUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.adminHash}`,
      },
      body: JSON.stringify(snapshot),
    });
  } catch (error) {
    log("error", { msg: "desk push failed", detail: error.message });
  }
}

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

  const remote = await pullDesk(config, fetchImpl);
  if (remote) await store.replace(remote);

  const targets = await db.listSteamIds();
  const banSources = await db.listBanSources();
  summary.targets = targets.length;
  if (!targets.length) {
    log("info", { msg: "no linked steam ids visible; apply sql/enable-reads.sql if rows exist" });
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

  const state = await store.snapshot();
  for (const target of targets) {
    const account = state.accounts[target.illicitId] || null;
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

  const latestRemote = await pullDesk(config, fetchImpl);
  const snapshot = mergeDecisions(await store.snapshot(), latestRemote);
  await store.replace(snapshot);
  await pushDesk(config, fetchImpl, snapshot);
  return summary;
}

module.exports = { runTrustCheck, mergeDecisions, SOURCES };
