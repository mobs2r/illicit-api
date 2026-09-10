'use strict';
const CATALOG = Object.freeze([
  { id: 'pearl', name: 'Pearl', slot: 'ball', price: 150, icon: '◉', color: '#e8e9df' },
  { id: 'tidal', name: 'Tidal Blue', slot: 'ball', price: 200, icon: '◉', color: '#3fafff' },
  { id: 'sunbeam', name: 'Sunbeam', slot: 'ball', price: 250, icon: '◉', color: '#ffcc4d' },
  { id: 'navigator', name: 'Navigator', slot: 'badge', price: 350, icon: '✦', color: '#67d8ef' },
  { id: 'trident', name: 'Trident', slot: 'badge', price: 500, icon: '🔱', color: '#ffcc4d' }
].map(Object.freeze));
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
