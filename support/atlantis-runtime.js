"use strict";
const { createHmac } = require("node:crypto");
const { assertNotOmertaDatabase } = require("./atlantis-db-guard");
const {
  exactOrigin,
  embedOrigins,
  releaseMode,
} = require("../apps/atlantis/config");
function configure(env = process.env) {
  if (env.PRODUCT_PROFILE !== "atlantis") return;
  releaseMode(env);
  for (const name of [
    "ATLANTIS_DATABASE_URL",
    "ATLANTIS_SESSION_SECRET",
    "ATLANTIS_ORIGIN",
  ])
    if (!env[name]) throw new Error(`${name} is required`);
  if (env.ATLANTIS_SESSION_SECRET.length < 32)
    throw new Error("Atlantis needs its own 32-character session secret");
  const origin = exactOrigin(
    env.ATLANTIS_ORIGIN,
    env.NODE_ENV !== "production",
  );
  // Keep the published Tumblr relay usable even when Railway has not yet
  // received the optional environment override.  These are frame-only
  // origins; the server still keeps credentialed API access first-party.
  const publicEmbedOrigins = [
    "https://mobs2r.tumblr.com",
    "https://www.tumblr.com",
    env.ATLANTIS_EMBED_ALLOWED_ORIGINS,
  ]
    .filter(Boolean)
    .join(",");
  embedOrigins(publicEmbedOrigins);
  // Fails closed: the built-in Omerta denylist applies even when
  // OMERTA_SUPABASE_PROJECT_REF is unset, and an unreadable ref is refused.
  assertNotOmertaDatabase(env.ATLANTIS_DATABASE_URL, env);
  const db = new URL(env.ATLANTIS_DATABASE_URL);
  for (const key of ["sslmode", "sslcert", "sslkey", "sslrootcert"])
    db.searchParams.delete(key);
  env.DATABASE_URL = db.href;
  // server.js falls back to these when DATABASE_URL is empty; never let an
  // inherited value route Atlantis to another database.
  env.SUPABASE_DB_URL = "";
  env.POSTGRES_URL = "";
  assertNotOmertaDatabase(env.DATABASE_URL, env);
  env.SESSION_SECRET = env.ATLANTIS_SESSION_SECRET;
  env.API_SECRET = createHmac("sha256", env.ATLANTIS_SESSION_SECRET)
    .update("atlantis:server-api:v1")
    .digest("hex");
  env.API_BASE_URL = origin;
  env.ALLOWED_ORIGINS = origin;
  env.EMBED_ALLOWED_ORIGINS = [origin, publicEmbedOrigins]
    .filter(Boolean)
    .join(",");
  // No provider secrets or callback overrides inherited from another service.
  for (const key of Object.keys(env))
    if (
      !key.startsWith("ATLANTIS_") &&
      /(?:CLIENT_ID|CLIENT_SECRET|OAUTH_|CALLBACK|REDIRECT_URI|STEAM.*(?:KEY)|CHASTER|E621|LOVENSE|PISHOCK)/.test(
        key,
      )
    )
      delete env[key];
  for (const key of [
    "STEAM_API_KEY",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "DISCORD_CLIENT_ID",
    "DISCORD_CLIENT_SECRET",
    "TWITCH_CLIENT_ID",
    "TWITCH_CLIENT_SECRET",
  ])
    env[key] = env[`ATLANTIS_${key}`] || "";
}
async function verifyDatabase() {
  if (process.env.PRODUCT_PROFILE !== "atlantis") return;
  assertNotOmertaDatabase(process.env.DATABASE_URL, process.env);
  const fs = require("node:fs");
  const path = require("node:path");
  const { Pool } = require("pg");
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 10000,
    ssl:
      process.env.NODE_ENV === "production"
        ? {
            rejectUnauthorized: true,
            ca: fs.readFileSync(
              path.join(
                __dirname,
                "../apps/atlantis/certs/supabase-prod-ca-2021.crt",
              ),
              "utf8",
            ),
          }
        : false,
  });
  try {
    const result = await pool.query(
      "SELECT product FROM atlantis_installation WHERE singleton = true",
    );
    if (result.rows[0]?.product !== "atlantis")
      throw new Error("Wrong database product");
    const installed = await pool.query(
      "SELECT to_regclass('public.atlantis_runtime') AS installed",
    );
    if (!installed.rows[0]?.installed) {
      throw Object.assign(new Error('Apply the Atlantis shared-interface migration with the database administrator before starting this release'), {code:'ATLANTIS_MIGRATION_REQUIRED'});
    }
    const version = await pool.query('SELECT version FROM atlantis_runtime WHERE version=1');
    if (!version.rowCount) throw Object.assign(new Error('Unsupported Atlantis schema'), {code:'ATLANTIS_MIGRATION_REQUIRED'});
    await pool.query("SELECT steam_id, b1_count FROM players LIMIT 0");
    await pool.query("SELECT id FROM chess_rooms LIMIT 0");
    await pool.query("SELECT x FROM place_world_pixels LIMIT 0");
    const old = await pool.query(
      "SELECT count(*)::integer AS count FROM atlantis_accounts",
    );
    if (old.rows[0].count)
      throw new Error(
        "Prototype accounts need explicit migration before starting the shared interface",
      );
  } finally {
    await pool.end();
  }
}
module.exports = { configure, verifyDatabase };
