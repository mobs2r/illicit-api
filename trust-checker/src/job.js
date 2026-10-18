"use strict";

const { loadConfig, anySourceEnabled, userAgent } = require("./config");
const { createPool } = require("./db/pool");
const { createAdapter } = require("./db/adapter");
const { createHttp } = require("./http/client");
const { createDbStore } = require("./cases/store");
const { runTrustCheck } = require("./run");
const { log, scrub } = require("./log");

async function main() {
  const config = loadConfig();
  if (!config.databaseUrl) {
    log("error", { msg: "TRUST_CHECKER_DATABASE_URL is required" });
    process.exit(1);
  }
  if (!config.dbCaCert) {
    log("error", { msg: "TRUST_DB_CA_CERT is required" });
    process.exit(1);
  }
  const agent = anySourceEnabled(config) ? userAgent(config) : "IllicitTrustChecker/0.1";
  const pool = createPool(config.databaseUrl, config.dbCaCert, "trust_checker");
  const db = createAdapter(pool);
  let code = 0;
  try {
    const http = createHttp({
      fetch: globalThis.fetch,
      cache: db.cache,
      userAgent: agent,
      minIntervalMs: config.minIntervalMs,
    });
    const summary = await runTrustCheck({
      config,
      db,
      store: createDbStore(db),
      http,
      cache: db.cache,
      cursor: db.cursor,
      fetchImpl: globalThis.fetch,
      userAgent: agent,
    });
    log("info", { msg: "trust check finished", ...summary });
  } catch (error) {
    code = 1;
    log("error", { msg: "trust check failed", detail: scrub(error.message) });
  } finally {
    try {
      await pool.end();
    } catch (error) {
      code = 1;
      log("error", { msg: "pool close failed", detail: error.message });
    }
  }
  // undici keeps the event loop open. A Railway cron must exit or the next run is skipped.
  process.exit(code);
}

if (require.main === module) {
  main().catch((error) => {
    log("error", { msg: "trust check failed", detail: scrub(error.message) });
    process.exit(1);
  });
}

module.exports = { main };
