'use strict';

const STEAM_ID64_BASE = 76561197960265728n;
const STEAM_ID64_PATTERN = /^7656119\d{10}$/;

function normalizeSteamId64(value) {
  const steamId = toSteamId64(value);
  if (!steamId) throw new Error('A 17-digit SteamID64 is required.');
  return steamId;
}

function toSteamId64(value) {
  const text = String(value || '').trim();
  if (STEAM_ID64_PATTERN.test(text)) return text;
  const steam3 = /^\[U:1:(\d+)\]$/i.exec(text);
  if (steam3) return decimalToSteamId64(BigInt(steam3[1]));
  const steam2 = /^STEAM_[0-5]:([01]):(\d+)$/i.exec(text);
  if (steam2) return decimalToSteamId64(BigInt(steam2[2]) * 2n + BigInt(steam2[1]));
  if (/^\d{1,16}$/.test(text)) {
    const account = BigInt(text);
    if (account > 0n && account < 10000000000000000n) return decimalToSteamId64(account);
  }
  return null;
}

function decimalToSteamId64(accountId) {
  if (accountId < 0n) return null;
  const steamId = STEAM_ID64_BASE + accountId;
  const text = steamId.toString();
  return STEAM_ID64_PATTERN.test(text) ? text : null;
}

function toSteamId3(value) {
  const steamId = toSteamId64(value);
  if (!steamId) return null;
  return `[U:1:${(BigInt(steamId) - STEAM_ID64_BASE).toString()}]`;
}

module.exports = {
  STEAM_ID64_PATTERN,
  normalizeSteamId64,
  toSteamId3,
  toSteamId64
};
