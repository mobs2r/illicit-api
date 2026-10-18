"use strict";

const fs = require("fs");
const { Pool } = require("pg");

function normalizeCa(caCert) {
  const text = String(caCert || "").trim();
  if (!text) return "";
  if (text.includes("BEGIN CERTIFICATE")) return text.replace(/\\n/g, "\n");
  return fs.readFileSync(text, "utf8");
}

function isSslParam(key) {
  return /^ssl/i.test(key);
}

function stripSslParams(connectionString) {
  const raw = String(connectionString || "").trim();
  try {
    const url = new URL(raw);
    if (url.protocol === "postgresql:" || url.protocol === "postgres:") {
      for (const key of [...url.searchParams.keys()]) {
        if (isSslParam(key)) url.searchParams.delete(key);
      }
      return url.toString();
    }
  } catch {
    // Keyword connection strings are not URLs.
  }
  return raw
    .replace(/(^|[\s])ssl[a-z0-9]*=\S+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function connectionConfig(connectionString, caCert) {
  const ca = normalizeCa(caCert);
  if (!ca.includes("BEGIN CERTIFICATE")) {
    throw new Error("TRUST_DB_CA_CERT must be the PEM of the database CA");
  }
  return {
    connectionString: stripSslParams(connectionString),
    ssl: { ca, rejectUnauthorized: true },
  };
}

function createPool(connectionString, caCert, applicationName = "trust_checker") {
  const config = connectionConfig(connectionString, caCert);
  return new Pool({
    connectionString: config.connectionString,
    max: 2,
    application_name: applicationName,
    ssl: config.ssl,
  });
}

module.exports = { createPool, connectionConfig, stripSslParams, normalizeCa };
