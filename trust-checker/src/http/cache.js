"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function createCache(dir, now = Date.now) {
  return {
    get(key) {
      const file = filename(dir, key);
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        if (!parsed || typeof parsed.expiresAt !== "number" || parsed.expiresAt <= now()) {
          return null;
        }
        return parsed.value;
      } catch {
        return null;
      }
    },
    set(key, value, ttlMs) {
      fs.mkdirSync(dir, { recursive: true });
      const file = filename(dir, key);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ expiresAt: now() + ttlMs, value }));
      fs.renameSync(tmp, file);
    },
  };
}

function filename(dir, key) {
  const digest = crypto.createHash("sha256").update(String(key)).digest("hex");
  return path.join(dir, digest);
}

function createCursor(file) {
  function read() {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return {};
    }
  }
  return {
    get(key) {
      const value = read()[key];
      return Number.isInteger(value) ? value : 0;
    },
    set(key, value) {
      const data = read();
      data[key] = value;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);
    },
  };
}

module.exports = { createCache, createCursor };
