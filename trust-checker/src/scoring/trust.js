"use strict";

// Desk score. core.compute_trust uses a different formula (severity points,
// 730-day half-life, bands at 80/50/30). This module is what queues a human.
// Unreviewed flags count at half weight. Dismissed flags are omitted by the caller.

const BASE_SCORE = 80;

const TYPE_WEIGHT = {
  vac: 30,
  game: 25,
  anticheat: 20,
  admin_cheating: 18,
  economy: 15,
  evasion: 10,
  toxicity: 8,
  community: 8,
  minor: 2,
};

const SOURCE_RELIABILITY = {
  steam_api: 1,
  gokz: 0.9,
  steamhistory: 0.7,
};

const BIG_SOURCEBANS = new Set([
  "sb_houseofclimb",
  "sb_snksrv",
  "sb_blackwonder",
  "sb_panda",
  "sb_loos",
  "sb_gmodgaming",
]);

const SERIOUS = new Set(["vac", "game", "anticheat", "admin_cheating", "economy"]);

const BANDS = { trusted: 70, normal: 50, watch: 30 };

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function durationFactor(ban) {
  if (ban.permanent) return 1;
  const days = ban.durationDays;
  if (days == null || !Number.isFinite(days)) return 0.7;
  if (days >= 30) return 0.7;
  if (days >= 7) return 0.4;
  return 0.15;
}

function durationClass(ban) {
  if (ban.permanent) return "perm";
  const days = ban.durationDays;
  if (days == null || !Number.isFinite(days)) return "unknown";
  if (days >= 30) return "ge30";
  if (days >= 7) return "ge7";
  return "lt7";
}

function recencyFactor(bannedAt, now) {
  if (!bannedAt) return 0.2;
  const ageDays = (now - new Date(bannedAt).getTime()) / 86400000;
  if (!Number.isFinite(ageDays)) return 0.2;
  if (ageDays <= 0) return 1;
  const t = Math.min(1, ageDays / 365);
  return Math.max(0.2, 1 - 0.8 * t);
}

function statusFactor(status) {
  if (status === "expired") return 0.5;
  if (status === "overturned") return 0.1;
  return 1;
}

function reliabilityFor(sourceKey) {
  if (SOURCE_RELIABILITY[sourceKey] != null) return SOURCE_RELIABILITY[sourceKey];
  if (BIG_SOURCEBANS.has(sourceKey)) return 0.6;
  return 0.3;
}

function ageAdjust(accountAgeDays) {
  if (accountAgeDays == null || !Number.isFinite(accountAgeDays)) return 0;
  if (accountAgeDays > 5 * 365.25) return 8;
  if (accountAgeDays < 30) return -10;
  return 0;
}

function bandFor(score) {
  if (score >= BANDS.trusted) return "trusted";
  if (score >= BANDS.normal) return "normal";
  if (score >= BANDS.watch) return "watch";
  return "review";
}

function scoreTrust({ bans, accountAgeDays, now = Date.now() }) {
  const lines = [];
  const sources = new Set();
  let sum = 0;
  for (const ban of bans || []) {
    const weight = TYPE_WEIGHT[ban.category] ?? TYPE_WEIGHT.minor;
    const part = weight
      * durationFactor(ban)
      * reliabilityFor(ban.sourceKey)
      * recencyFactor(ban.bannedAt, now)
      * statusFactor(ban.status)
      * (ban.reviewed ? 1 : 0.5);
    if (part > 0) sources.add(ban.sourceKey);
    sum += part;
    lines.push({
      sourceKey: ban.sourceKey,
      category: ban.category,
      status: ban.status,
      durationClass: durationClass(ban),
      contribution: round2(part),
    });
  }
  let corroboration = 1;
  if (sources.size >= 3) corroboration = 1.5;
  else if (sources.size === 2) corroboration = 1.25;
  const penalty = sum * corroboration;
  const age = ageAdjust(accountAgeDays);
  const score = clamp(round2(BASE_SCORE - penalty + age), 0, 100);
  return {
    score,
    band: bandFor(score),
    penalty: round2(penalty),
    ageAdjust: age,
    corroboration,
    sourceCount: sources.size,
    lines,
  };
}

function dbBanType(category) {
  if (category === "vac" || category === "game" || category === "economy" || category === "community") {
    return category;
  }
  if (category === "anticheat" || category === "admin_cheating") return "sourcebans";
  if (category === "toxicity") return "community";
  return "other";
}

function dbSeverity(category) {
  switch (category) {
    case "vac": return 5;
    case "game":
    case "anticheat": return 4;
    case "admin_cheating":
    case "economy": return 3;
    case "evasion":
    case "toxicity":
    case "community": return 2;
    default: return 1;
  }
}

function weightRows() {
  const rows = [
    ["checker_base", BASE_SCORE, "desk score base"],
    ["checker_unreviewed", 0.5, "unreviewed flag multiplier"],
    ["checker_recency_floor", 0.2, "recency floor after about a year"],
    ["checker_corroboration_2", 1.25, "two sources"],
    ["checker_corroboration_3", 1.5, "three or more sources"],
    ["checker_age_5y", 8, "steam account older than five years"],
    ["checker_age_30d", -10, "steam account younger than 30 days"],
    ["checker_band_trusted", BANDS.trusted, "score >= trusted"],
    ["checker_band_normal", BANDS.normal, "score >= normal"],
    ["checker_band_watch", BANDS.watch, "score >= watch; below is review"],
    ["checker_duration_perm", 1, "permanent"],
    ["checker_duration_30d", 0.7, "duration >= 30 days or unknown"],
    ["checker_duration_7d", 0.4, "duration >= 7 days"],
    ["checker_duration_short", 0.15, "duration under 7 days"],
    ["checker_status_active", 1, "active"],
    ["checker_status_expired", 0.5, "expired"],
    ["checker_status_overturned", 0.1, "overturned"],
    ["checker_source_steam", 1, "Steam"],
    ["checker_source_gokz", 0.9, "GOKZ"],
    ["checker_source_steamhistory", 0.7, "SteamHistory"],
    ["checker_source_sourcebans_big", 0.6, "approved SourceBans"],
    ["checker_source_sourcebans_small", 0.3, "any other source"],
  ];
  for (const [key, value] of Object.entries(TYPE_WEIGHT)) {
    rows.push([`checker_ban_${key}`, value, `ban type ${key}`]);
  }
  return rows;
}

module.exports = {
  BASE_SCORE,
  TYPE_WEIGHT,
  SOURCE_RELIABILITY,
  BIG_SOURCEBANS,
  SERIOUS,
  BANDS,
  scoreTrust,
  durationClass,
  durationFactor,
  recencyFactor,
  reliabilityFor,
  ageAdjust,
  bandFor,
  dbBanType,
  dbSeverity,
  weightRows,
  round2,
};
