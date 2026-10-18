"use strict";

function flag(value) {
  return value === "1" || value === "true";
}

function positiveInt(value, fallback) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return fallback;
  return n;
}

// mobs2r, the owner. core.has_role treats the owner as satisfying every role.
const DESK_OWNER_ID = "b306bd00-43e4-46a2-a6b2-919b192f6145";

function loadConfig(env = process.env) {
  const contact = String(env.TRUST_CHECKER_CONTACT || "").trim();
  const privateRaw = String(env.TRUST_PRIVATE_PORT || "").trim();
  return {
    databaseUrl: String(env.TRUST_CHECKER_DATABASE_URL || "").trim(),
    deskDatabaseUrl: String(env.TRUST_DESK_DATABASE_URL || "").trim(),
    dbCaCert: String(env.TRUST_DB_CA_CERT || "").trim(),
    trustedProxy: String(env.TRUST_TRUSTED_PROXY || "").trim(),
    steamApiKey: String(env.STEAM_API_KEY || "").trim(),
    steamHistoryKey: String(env.STEAMHISTORY_API_KEY || "").trim(),
    steamHistoryUrl: String(env.STEAMHISTORY_API_URL || "").trim(),
    contact,
    adminHash: String(env.TRUST_ADMIN_HASH || "").trim(),
    sessionSecret: String(env.TRUST_SESSION_SECRET || "").trim(),
    ingestToken: String(env.TRUST_INGEST_TOKEN || "").trim(),
    deskAdminId: String(env.TRUST_DESK_ADMIN_ID || DESK_OWNER_ID).trim(),
    flags: {
      steam: flag(env.TRUST_SOURCE_STEAM),
      steamhistory: flag(env.TRUST_SOURCE_STEAMHISTORY),
      gokz: flag(env.TRUST_SOURCE_GOKZ),
      communitybanlist: flag(env.TRUST_SOURCE_COMMUNITYBANLIST),
      sourcebans: flag(env.TRUST_SOURCE_SOURCEBANS),
    },
    cblApiUrl: String(env.TRUST_CBL_API_URL || "").trim(),
    webhookUrl: String(env.TRUST_CASE_WEBHOOK_URL || "").trim(),
    publicBase: String(env.TRUST_ADMIN_PUBLIC_URL || "").trim().replace(/\/$/, ""),
    port: positiveInt(env.PORT, 3000),
    privatePort: privateRaw ? positiveInt(privateRaw, 0) : 0,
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

function secretLooksRandom(value) {
  return typeof value === "string" && value.length >= 32 && !/[\r\n]/.test(value);
}

module.exports = {
  DESK_OWNER_ID,
  loadConfig,
  anySourceEnabled,
  userAgent,
  secretLooksRandom,
};
