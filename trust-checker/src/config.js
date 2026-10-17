"use strict";

const path = require("path");

function flag(value) {
  return value === "1" || value === "true";
}

function positiveInt(value, fallback) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return fallback;
  return n;
}

function loadConfig(env = process.env) {
  const contact = String(env.TRUST_CHECKER_CONTACT || "").trim();
  return {
    databaseUrl: String(env.TRUST_CHECKER_DATABASE_URL || "").trim(),
    steamApiKey: String(env.STEAM_API_KEY || "").trim(),
    steamHistoryKey: String(env.STEAMHISTORY_API_KEY || "").trim(),
    steamHistoryUrl: String(env.STEAMHISTORY_API_URL || "").trim(),
    contact,
    adminHash: String(env.TRUST_ADMIN_HASH || "").trim(),
    flags: {
      steam: flag(env.TRUST_SOURCE_STEAM),
      steamhistory: flag(env.TRUST_SOURCE_STEAMHISTORY),
      gokz: flag(env.TRUST_SOURCE_GOKZ),
      communitybanlist: flag(env.TRUST_SOURCE_COMMUNITYBANLIST),
      sourcebans: flag(env.TRUST_SOURCE_SOURCEBANS),
    },
    cblApiUrl: String(env.TRUST_CBL_API_URL || "").trim(),
    caseFile: env.TRUST_CASE_FILE
      ? path.resolve(env.TRUST_CASE_FILE)
      : path.resolve("data", "cases.json"),
    cacheDir: env.TRUST_CACHE_DIR
      ? path.resolve(env.TRUST_CACHE_DIR)
      : path.resolve(".cache"),
    webhookUrl: String(env.TRUST_CASE_WEBHOOK_URL || "").trim(),
    publicBase: String(env.TRUST_ADMIN_PUBLIC_URL || "").trim().replace(/\/$/, ""),
    ingestUrl: String(env.TRUST_ADMIN_INGEST_URL || "").trim(),
    port: positiveInt(env.PORT, 3000),
    fetchLimit: positiveInt(env.TRUST_FETCH_LIMIT, 20),
    steamLimit: positiveInt(env.TRUST_STEAM_LIMIT, 500),
    minIntervalMs: 5000,
    cookieSecure: env.NODE_ENV === "production" || env.TRUST_COOKIE_SECURE === "1",
  };
}

function anySourceEnabled(config) {
  return Object.values(config.flags).some(Boolean);
}

function userAgent(config) {
  if (!config.contact || /[\r\n]/.test(config.contact) || config.contact.length > 180) {
    throw new Error("TRUST_CHECKER_CONTACT is required before any external fetch");
  }
  return `IllicitTrustChecker/0.1 (+${config.contact})`;
}

module.exports = {
  loadConfig,
  anySourceEnabled,
  userAgent,
};
