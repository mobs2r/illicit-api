'use strict';

const RANK_NAMES = Object.freeze(['Unranked', 'Silver I', 'Silver II', 'Silver III', 'Silver IV', 'Silver Elite', 'Silver Elite Master', 'Gold Nova I', 'Gold Nova II', 'Gold Nova III', 'Gold Nova Master', 'Master Guardian I', 'Master Guardian II', 'Master Guardian Elite', 'Distinguished Master Guardian', 'Legendary Eagle', 'Legendary Eagle Master', 'Supreme Master First Class', 'Global Elite']);

function normalizeRank(value, mapName) {
  if (!value || value.source !== 'demo' || !['premier', 'competitive', 'wingman'].includes(value.mode)) return null;
  const map = typeof mapName === 'string' && /^(de|cs)_[a-z0-9_]{1,40}$/.test(mapName) ? mapName : null;
  if (value.mode !== 'premier' && (!map || value.map !== map)) return null;
  const valid = n => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= (value.mode === 'premier' ? 50000 : 18);
  if (!valid(value.value)) return null;
  return { source: 'demo', mode: value.mode, map, value: value.value, endValue: valid(value.endValue) ? value.endValue : null };
}

function rankEvidence(rows, steamId, map, liveTicks) {
  const selected = rows.filter(row => String(row.steamid ?? row.steam_id ?? '') === steamId && liveTicks.has(Number(row.tick)))
    .sort((a,b) => Number(a.tick) - Number(b.tick));
  const modes = { 6: 'competitive', 7: 'wingman', 11: 'premier', 12: 'competitive' };
  const types = [...new Set(selected.map(row => modes[row.comp_rank_type]).filter(Boolean))];
  if (types.length !== 1) return null;
  const samples = selected.filter(row => modes[row.comp_rank_type] === types[0])
    .map(row => normalizeRank({ source: 'demo', mode: types[0], map, value: row.rank }, map)).filter(Boolean);
  if (!samples.length) return null;
  return { ...samples[0], endValue: samples.at(-1).value };
}

function rankPenalty(stats) {
  const rank = normalizeRank(stats?.rank, stats?.mapName);
  if (!rank || rank.mode !== stats.gameMode || rank.value === 0) return { multiplier: 1, rank: null };
  const multiplier = rank.mode === 'premier'
    ? 1 + Math.min(5, Math.floor(rank.value / 5000)) * .2
    : 1 + (rank.value - 1) / 17;
  return { multiplier: Math.round(multiplier * 100) / 100, rank };
}

function rankIconUrl(rank) {
  if (!rank || !['competitive','wingman'].includes(rank.mode) || !Number.isInteger(rank.value) || rank.value<1 || rank.value>18) return null;
  const base='https://raw.githubusercontent.com/SteamTracking/GameTracking-CS2/7b3f687448014af149377517bf243b87e43ca9a2/csgo/pak01_dir/';
  return base+(rank.mode==='wingman'?'resource/flash/econ/status_icons/skillgroup'+rank.value+'_wingman.png':'materials/panorama/images/icons/skillgroups/skillgroup'+rank.value+'.png');
}

module.exports = { RANK_NAMES, normalizeRank, rankEvidence, rankPenalty, rankIconUrl };
