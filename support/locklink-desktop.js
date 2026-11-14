'use strict';

const crypto = require('node:crypto');

function normalizeLoopbackCallback(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { throw Object.assign(new Error('Invalid LockLink callback.'), { statusCode: 400 }); }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/oauth/callback'
      || url.username || url.password || url.hash) {
    throw Object.assign(new Error('LockLink callbacks must use a temporary 127.0.0.1 port.'), { statusCode: 400 });
  }
  url.search = '';
  return url.toString();
}

function digest(value, secret) {
  return crypto.createHmac('sha256', String(secret || '')).update(String(value || '')).digest('base64url');
}

function desktopRedirect(record, values = {}) {
  const target = new URL(record.return_to);
  target.searchParams.set('state', record.desktop_state);
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined && value !== null) target.searchParams.set(name, String(value).slice(0, 500));
  }
  return target.toString();
}

function validSteamId(value) {
  return /^7656119\d{10}$/.test(String(value || ''));
}

function sanitizeTelemetry(value) {
  const source = value && typeof value === 'object' ? value : {};
  const stats = source.stats && typeof source.stats === 'object' ? source.stats : {};
  const matchId = String(source.matchId || '').toLowerCase();
  const playerSteamId = String(source.playerSteamId || '');
  if (!/^[a-f0-9]{64}$/.test(matchId)) throw Object.assign(new Error('Invalid LockLink match ID.'), { statusCode: 400 });
  if (!validSteamId(playerSteamId)) throw Object.assign(new Error('Invalid SteamID64.'), { statusCode: 400 });
  const count = (value, max = 200) => Math.max(0, Math.min(max, Math.floor(Number(value) || 0)));
  const result = ['win', 'loss', 'tie', 'unknown'].includes(stats.result) ? stats.result : 'unknown';
  return {
    matchId,
    playerSteamId,
    stats: {
      mapName: String(stats.mapName || 'Unknown map').slice(0, 120),
      gameMode: String(stats.gameMode || 'unknown').toLowerCase().slice(0, 40),
      playerName: String(stats.playerName || 'CS2 player').slice(0, 120),
      kills: count(stats.kills),
      deaths: count(stats.deaths),
      assists: count(stats.assists),
      headshots: count(stats.headshots),
      mvps: count(stats.mvps, 100),
      roundsWon: count(stats.roundsWon, 100),
      roundsLost: count(stats.roundsLost, 100),
      result,
      automation: { provider: 'valve_gsi', client: 'locklink' }
    }
  };
}

function hudFromExtension(source) {
  const lock = source?.lock || {};
  return {
    lockTitle: String(lock.title || 'Chaster-Strike').slice(0, 160),
    timerVisible: lock.timer?.state === 'active' || lock.timer?.state === 'frozen',
    endDate: lock.endDate || null
  };
}

module.exports = { desktopRedirect, digest, hudFromExtension, normalizeLoopbackCallback, sanitizeTelemetry, validSteamId };
