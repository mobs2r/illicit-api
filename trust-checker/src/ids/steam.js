"use strict";

const BASE = 76561197960265728n;

function parseSteamId(value) {
  const text = String(value || "").trim();
  if (/^7656119\d{10}$/.test(text)) return text;
  const steam2 = /^STEAM_[0-5]:([01]):(\d+)$/i.exec(text);
  if (steam2) {
    return (BASE + BigInt(steam2[2]) * 2n + BigInt(steam2[1])).toString();
  }
  const steam3 = /^\[U:1:(\d+)\]$/i.exec(text);
  if (steam3) return (BASE + BigInt(steam3[1])).toString();
  return null;
}

function formats(id64) {
  const id = parseSteamId(id64);
  if (!id) throw new Error("bad steam id");
  const account = BigInt(id) - BASE;
  if (account < 0n) throw new Error("bad steam id");
  const y = account % 2n;
  const z = account / 2n;
  return {
    id64: id,
    steam2: `STEAM_0:${y}:${z}`,
    steam3: `[U:1:${account}]`,
  };
}

function isId64(value) {
  return /^[0-9]{17}$/.test(String(value || ""));
}

module.exports = { parseSteamId, formats, isId64, BASE };
