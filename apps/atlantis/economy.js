'use strict';
const CATALOG = require('./public/catalog');
function dailyQuote(lastDay, previousStreak, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid clock');
  const day = now.toISOString().slice(0, 10);
  if (lastDay && lastDay >= day) return { available: false, day, streak: previousStreak, coins: 0 };
  const yesterday = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  const streak = lastDay === yesterday ? previousStreak + 1 : 1;
  const streakBonusBps = Math.min(30, streak - 1) * 100;
  return { available: true, day, streak, streakBonusBps, coins: Math.floor(100 * (10000 + streakBonusBps) / 10000) };
}
module.exports = { CATALOG, dailyQuote };
