'use strict';

const STEAM_ID64_PATTERN = /^7656119\d{10}$/;

function normalizeSteamId64(value) {
  const steamId = String(value || '').trim();
  if (!STEAM_ID64_PATTERN.test(steamId)) throw new Error('A 17-digit SteamID64 is required.');
  return steamId;
}

function safeDemosTfUrl(value) {
  let url;
  try { url = new URL(value); } catch (_) { throw new Error('demos.tf returned an invalid demo URL.'); }
  if (url.protocol !== 'https:' || !['freezer.demos.tf', 'static.demos.tf'].includes(url.hostname.toLowerCase()) || !url.pathname.toLowerCase().endsWith('.dem')) {
    throw new Error('demos.tf returned an unapproved demo download URL.');
  }
  return url.toString();
}

function normalizeDemo(value) {
  if (!value || typeof value !== 'object') return null;
  const id = Math.floor(Number(value.id));
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  let url;
  try { url = safeDemosTfUrl(value.url); } catch (_) { return null; }
  return {
    id,
    url,
    name: String(value.name || '').slice(0, 240),
    server: String(value.server || '').slice(0, 240),
    duration: Math.max(0, Math.floor(Number(value.duration) || 0)),
    map: String(value.map || '').slice(0, 120),
    uploadedAt: Number(value.time) > 0 ? Number(value.time) : null,
    red: String(value.red || '').slice(0, 120),
    blue: String(value.blue || '').slice(0, 120),
    redScore: Number.isFinite(Number(value.redScore)) ? Number(value.redScore) : null,
    blueScore: Number.isFinite(Number(value.blueScore)) ? Number(value.blueScore) : null,
    playerCount: Math.max(0, Math.floor(Number(value.playerCount) || 0))
  };
}

function normalizeDemoDetails(value, requiredSteamId) {
  const demo = normalizeDemo(value);
  if (!demo) return null;
  const steamId = normalizeSteamId64(requiredSteamId);
  const players = (Array.isArray(value.players) ? value.players : []).map(player => ({
    steamId: String(player?.steamid || ''),
    name: String(player?.name || '').slice(0, 120),
    team: ['red', 'blue'].includes(String(player?.team || '').toLowerCase()) ? String(player.team).toLowerCase() : null,
    className: String(player?.class || '').slice(0, 40),
    kills: Math.max(0, Math.floor(Number(player?.kills) || 0)),
    assists: Math.max(0, Math.floor(Number(player?.assists) || 0)),
    deaths: Math.max(0, Math.floor(Number(player?.deaths) || 0))
  }));
  const wearer = players.find(player => player.steamId === steamId);
  if (!wearer) throw new Error('The linked Steam account is not present in this TF2 demo.');
  return { ...demo, players, wearer };
}

async function demosTfJson(pathname, fetchImpl = fetch) {
  const url = new URL(pathname, 'https://api.demos.tf');
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Illicit-TF2-Demo-Discovery/1.0 (+https://illicit.page)' },
    signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined
  });
  if (!response.ok) throw Object.assign(new Error(`demos.tf returned HTTP ${response.status}.`), { statusCode: response.status === 429 ? 429 : 502 });
  return response.json();
}

async function listProfileDemos(steamIdValue, options = {}) {
  const steamId = normalizeSteamId64(steamIdValue);
  const url = new URL(`/profiles/${steamId}`, 'https://api.demos.tf');
  if (Number(options.afterId) > 0) {
    url.searchParams.set('after_id', String(Math.floor(Number(options.afterId))));
    url.searchParams.set('order', 'ASC');
  }
  const body = await demosTfJson(`${url.pathname}${url.search}`, options.fetchImpl);
  if (!Array.isArray(body)) throw new Error('demos.tf returned an invalid profile response.');
  return body.slice(0, 100).map(normalizeDemo).filter(Boolean);
}

async function loadDemoDetails(demoId, steamId, options = {}) {
  const id = Math.floor(Number(demoId));
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('A valid demos.tf demo ID is required.');
  const body = await demosTfJson(`/demos/${id}`, options.fetchImpl);
  return normalizeDemoDetails(body, steamId);
}

module.exports = {
  listProfileDemos,
  loadDemoDetails,
  normalizeDemo,
  normalizeDemoDetails,
  normalizeSteamId64,
  safeDemosTfUrl
};
