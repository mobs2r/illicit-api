"use strict";

const crypto = require("crypto");

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) {
    crypto.timingSafeEqual(a, a);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function hashKind(hash) {
  if (typeof hash !== "string") return null;
  if (hash.startsWith("$argon2")) return "argon2";
  if (hash.startsWith("$2a$") || hash.startsWith("$2b$") || hash.startsWith("$2y$")) return "bcrypt";
  return null;
}

async function passwordMatches(password, hash) {
  if (!password || !hashKind(hash)) return false;
  if (hash.startsWith("$argon2")) {
    const { argon2Verify } = require("hash-wasm");
    return argon2Verify({ password, hash });
  }
  const { bcryptVerify } = require("hash-wasm");
  return bcryptVerify({ password, hash });
}

function signSession(secret, csrf, exp) {
  const body = `${exp}.${csrf}`;
  const mac = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

function readSession(secret, token, now = Date.now()) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const [expRaw, csrf, mac] = parts;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < now) return null;
  const expected = crypto.createHmac("sha256", secret).update(`${expRaw}.${csrf}`).digest("base64url");
  if (!safeEqual(expected, mac)) return null;
  return { exp, csrf };
}

module.exports = {
  safeEqual,
  hashKind,
  passwordMatches,
  signSession,
  readSession,
};
