"use strict";

// Keyword map only. Callers must not keep the source sentence.
function categoryFromToken(value) {
  const t = String(value || "").toLowerCase();
  if (!t.trim()) return "minor";
  if (/\bvac\b/.test(t)) return "vac";
  if (/econom/.test(t)) return "economy";
  if (/evas|evad|\balt\b/.test(t)) return "evasion";
  if (/toxic|harass|abuse|racis/.test(t)) return "toxicity";
  if (/anticheat|\bsmac\b/.test(t)) return "anticheat";
  if (/cheat|hack|aimbot|wallhack|spinbot/.test(t)) return "admin_cheating";
  if (/\bgame\s*ban\b|\bgameban\b/.test(t)) return "game";
  if (/spam|\bmic\b|language|disrespect|\bminor\b/.test(t)) return "minor";
  return "minor";
}

module.exports = { categoryFromToken };
