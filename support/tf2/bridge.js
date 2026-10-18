'use strict';

const { emptyStats } = require('./logs-tf');
const { toSteamId64 } = require('./steam-id');

const EVENT_TYPES = new Set([
  'tf2.death', 'tf2.backstab', 'tf2.headshot', 'tf2.uber', 'tf2.cap',
  'tf2.building', 'tf2.domination', 'tf2.revenge', 'tf2.chat'
]);

function cleanWeapon(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9_:-]/g, '').slice(0, 80);
}

function acceptBridgeEvent(event, sessionSteamId) {
  const wearer = toSteamId64(sessionSteamId);
  const type = String(event?.eventType || event?.type || '').toLowerCase();
  const payload = event?.payload && typeof event.payload === 'object' ? event.payload : {};
  const subject = toSteamId64(payload.steamId || payload.steam_id);
  if (!wearer || !EVENT_TYPES.has(type) || subject !== wearer) return null;
  const role = String(payload.role || '').toLowerCase();
  const stats = emptyStats('bridge');
  const playedAt = Number(payload.playedAt || event.playedAt);
  stats.playedAt = Number.isFinite(playedAt) && playedAt > 0 ? Math.floor(playedAt) : Math.floor(Date.now() / 1000);
  const weapon = cleanWeapon(payload.weapon);
  const backstab = payload.backstab === true || type === 'tf2.backstab' || weapon === 'backstab';
  const headshot = payload.headshot === true || type === 'tf2.headshot' || weapon === 'headshot';
  if (type === 'tf2.death' || type === 'tf2.backstab' || type === 'tf2.headshot') {
    if (role === 'attacker') {
      stats.kills = 1;
      if (backstab) stats.backstabs = 1;
      if (headshot) stats.headshots = 1;
    } else {
      stats.deaths = 1;
      const key = backstab ? 'backstab' : headshot ? 'headshot' : weapon;
      if (key) stats.weaponDeaths[key] = 1;
    }
  } else if (type === 'tf2.uber') {
    if (role === 'drop') stats.uberDrops = 1;
    else stats.ubers = 1;
    stats.classes.medic.played = true;
  } else if (type === 'tf2.cap') {
    stats.caps = 1;
    stats.classes.scout.played = true;
  } else if (type === 'tf2.building') {
    if (role === 'lost') stats.buildingsLost = 1;
    else stats.buildingsDestroyed = 1;
    stats.classes.engineer.played = true;
  } else if (type === 'tf2.domination') stats.dominations = 1;
  else if (type === 'tf2.revenge') stats.revenges = 1;
  else if (type === 'tf2.chat') {
    const text = String(payload.text || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
    if (!text) return null;
    stats.chat = [text];
  }
  return { type, steamId: wearer, stats };
}

module.exports = { EVENT_TYPES, acceptBridgeEvent };
