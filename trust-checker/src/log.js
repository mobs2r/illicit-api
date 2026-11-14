"use strict";

function scrub(value) {
  return String(value)
    .replace(/\b7656119\d{10}\b/g, "[steam]")
    .replace(/STEAM_[0-5]:[01]:\d+/gi, "[steam]")
    .replace(/\[U:1:\d+\]/g, "[steam]")
    .replace(/([?&]key=)[^&\s]+/gi, "$1[redacted]")
    .replace(/postgres(ql)?:\/\/[^\s]+/gi, "postgres://[redacted]");
}

function log(level, fields) {
  const line = scrub(JSON.stringify({ level, at: new Date().toISOString(), ...fields }));
  if (level === "error") console.error(line);
  else console.log(line);
}

module.exports = { scrub, log };
