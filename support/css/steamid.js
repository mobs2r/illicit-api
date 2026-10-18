'use strict';

// Public Steam universe used by CS 1.6 and CS:S. STEAM_0 and STEAM_1 are the
// same account; GoldSrc builds differ on which universe digit they print.
const STEAM64_BASE = 76561197960265728n;
const STEAM64_RE = /^7656119\d{10}$/;

function formatAccount(account) {
  if (typeof account !== 'bigint' || account < 0n || account > 9999999999n) return null;
  const id = (STEAM64_BASE + account).toString();
  return STEAM64_RE.test(id) ? id : null;
}

function toSteamId64(value) {
  const text = String(value || '').trim();
  if (STEAM64_RE.test(text)) return text;
  const steam2 = /^STEAM_[01]:([01]):(\d{1,10})$/i.exec(text);
  if (steam2) return formatAccount((BigInt(steam2[2]) * 2n) + BigInt(steam2[1]));
  const steam3 = /^\[U:1:(\d{1,10})\]$/i.exec(text);
  if (steam3) return formatAccount(BigInt(steam3[1]));
  return null;
}

function steamAliases(value) {
  const id = toSteamId64(value);
  if (!id) return [];
  const account = BigInt(id) - STEAM64_BASE;
  const y = account % 2n;
  const z = account / 2n;
  return [id, `STEAM_0:${y}:${z}`, `STEAM_1:${y}:${z}`, `[U:1:${account.toString()}]`];
}

module.exports = { STEAM64_BASE, STEAM64_RE, toSteamId64, steamAliases };
