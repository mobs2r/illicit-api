"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function createCache(dir, now = Date.now) {
  return {
    async get(key) {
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
    async set(key, value, ttlMs) {
      fs.mkdirSync(dir, { recursive: true });
      const file = filename(dir, key);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ expiresAt: now() + ttlMs, value }));
      fs.renameSync(tmp, file);
    },
  };
}

function createMemoryCache(now = Date.now) {
  const rows = new Map();
  return {
    async get(key) {
      const row = rows.get(key);
      if (!row || row.expiresAt <= now()) return null;
      return row.value;
    },
    async set(key, value, ttlMs) {
      rows.set(key, { expiresAt: now() + ttlMs, value });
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
    async get(key) {
      const value = read()[key];
      return Number.isInteger(value) ? value : 0;
    },
    async set(key, value) {
      const data = read();
      data[key] = value;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);
    },
  };
}

function createMemoryCursor() {
  const rows = new Map();
  return {
    async get(key) {
      return rows.get(key) || 0;
    },
    async set(key, value) {
      rows.set(key, value);
    },
  };
}

module.exports = { createCache, createMemoryCache, createCursor, createMemoryCursor };
