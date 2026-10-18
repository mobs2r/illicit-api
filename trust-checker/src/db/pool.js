"use strict";

const fs = require("fs");
const { Pool } = require("pg");

function normalizeCa(caCert) {
  const text = String(caCert || "").trim();
  if (!text) return "";
  if (text.includes("BEGIN CERTIFICATE")) return text.replace(/\\n/g, "\n");
  return fs.readFileSync(text, "utf8");
}

function sslOption(connectionString, caCert) {
  const url = String(connectionString || "");
  if (/sslmode=disable/i.test(url)) return false;
  const needsTls = /supabase\.(co|com)/i.test(url) || /sslmode=require/i.test(url);
  if (!needsTls) return undefined;
  const ca = normalizeCa(caCert);
  if (!ca.includes("BEGIN CERTIFICATE")) {
    throw new Error("TRUST_DB_CA_CERT must be the PEM of the database CA");
  }
  return { rejectUnauthorized: true, ca };
}

function createPool(connectionString, caCert) {
  return new Pool({
    connectionString,
    max: 2,
    application_name: "trust_checker",
    ssl: sslOption(connectionString, caCert),
  });
}

module.exports = { createPool, sslOption, normalizeCa };
