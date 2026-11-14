"use strict";

const { Pool } = require("pg");

function sslOption(connectionString) {
  if (/sslmode=disable/i.test(connectionString)) return false;
  if (/supabase\.(co|com)/i.test(connectionString) || /sslmode=require/i.test(connectionString)) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

function createPool(connectionString) {
  return new Pool({
    connectionString,
    max: 2,
    application_name: "trust_checker",
    ssl: sslOption(connectionString),
  });
}

module.exports = { createPool, sslOption };
