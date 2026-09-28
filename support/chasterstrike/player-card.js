'use strict';
const sharp = require('sharp');
const path = require('node:path');
const { RANK_NAMES, normalizeRank } = require('./ranks');
const names = { de_mirage:'Mirage',de_dust2:'Dust II',de_inferno:'Inferno',de_nuke:'Nuke',de_overpass:'Overpass',de_train:'Train',de_vertigo:'Vertigo',de_cache:'Cache',de_cbble:'Cobblestone',de_anubis:'Anubis',de_ancient:'Ancient',cs_office:'Office',cs_italy:'Italy' };
const backgrounds = new Set('de_mirage de_dust2 de_inferno de_nuke de_overpass de_train de_vertigo de_cache de_cbble de_anubis de_ancient cs_office cs_italy'.split(' '));
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clean = value => [...String(value || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'')].slice(0,30).join('');
const cache = new Map();

function cardData(log, prefs, lock) {
  const privateCard = prefs.discreet !== false;
  const hidden = privateCard || lock.hideTimeLogs !== false;
  const stats = log.stats || {}, rank = normalizeRank(stats.rank, log.map_name);
  const confirmed = ['applied','partial'].includes(log.action_status);
  const seconds = confirmed ? (Array.isArray(log.applied_actions) ? log.applied_actions : []).reduce((sum,a) => sum + (['add_time','remove_time'].includes(a.name) && Number.isSafeInteger(a.seconds) && a.seconds >= 0 && a.seconds <= 31536000 ? a.seconds * (a.name === 'add_time' ? 1 : -1) : 0),0) : null;
  const playedAt = Number.isFinite(stats.matchTime) && stats.matchTime > 0 && stats.matchTime < 4102444800 ? stats.matchTime * 1000 : log.analyzed_at;
  const date = new Date(playedAt);
  return {
    private: privateCard, map: privateCard ? null : Object.hasOwn(names,log.map_name) ? log.map_name : null,
    mapName: privateCard ? 'Match ready' : names[log.map_name] || clean(log.map_name) || 'Counter-Strike 2',
    wearer: privateCard ? '' : clean(lock.user?.username) || 'Player', holder: privateCard ? '' : clean(lock.keyholder?.username),
    selfLock: !privateCard && !lock.keyholder?._id, testLock: !privateCard && lock.isTestLock === true,
    date: privateCard ? '' : Number.isFinite(date.getTime()) ? date.toLocaleString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'UTC'}) + ' UTC' : 'Date unavailable',
    rank: privateCard ? '' : rank ? rank.mode === 'premier' ? `Premier  ${rank.value.toLocaleString('en-US')}` : `${rank.mode === 'wingman' ? 'Wingman' : 'Competitive'}  ${RANK_NAMES[rank.value] || 'Unranked'}` : 'Rank not recorded',
    time: hidden ? privateCard ? 'Private' : 'Hidden' : seconds === null ? log.action_status === 'pending' ? 'Review' : log.action_status === 'skipped' ? '0m' : 'Unconfirmed' : `${seconds > 0 ? '+' : seconds < 0 ? '−' : ''}${Math.round(Math.abs(seconds)/6)/10}m`,
    tone: hidden || seconds === null || seconds === 0 ? 'neutral' : seconds > 0 ? 'added' : 'removed',
    timeLabel: hidden ? 'TIME PRIVATE' : log.action_status === 'partial' ? 'CONFIRMED CHANGE' : 'TIME CHANGE',
    result: privateCard ? '' : ({win:'VICTORY',loss:'MATCH COMPLETE',tie:'DRAW'}[stats.result] || 'MATCH COMPLETE'),
    stats: privateCard || prefs.performance === false ? '' : `${Math.max(0,Math.min(1000,Number(stats.kills)||0))} K  /  ${Math.max(0,Math.min(1000,Number(stats.deaths)||0))} D  /  ${Math.max(0,Math.min(1000,Number(stats.assists)||0))} A`
  };
}

async function background(map) {
  if (!backgrounds.has(map)) return null;
  if (!cache.has(map)) cache.set(map, (async () => {
    try {
      const revision=map==='de_ancient'?'108f1682bf7eeb1420caaf2357da88b614a7e1b0':'7b3f687448014af149377517bf243b87e43ca9a2';
      const response = await fetch(`https://raw.githubusercontent.com/SteamTracking/GameTracking-CS2/${revision}/csgo/pak01_dir/materials/panorama/images/map_icons/screenshots/360p/${map}.png`, { redirect:'error', signal:AbortSignal.timeout(5000) });
      if (!response.ok || Number(response.headers.get('content-length')) > 2000000) return null;
      const parts=[]; let bytes=0;
      for await (const chunk of response.body) { bytes+=chunk.length; if(bytes>2000000)throw Error('Image too large'); parts.push(chunk); }
      return await sharp(Buffer.concat(parts),{limitInputPixels:4000000}).resize(1200,630,{fit:'cover'}).png().toBuffer();
    } catch { return null; }
  })());
  return cache.get(map);
}

function cardSvg(data, image) {
  const color = data.tone === 'added' ? '#ff929e' : data.tone === 'removed' ? '#7ce0b6' : '#edeaff';
  const pill = (x,w,text) => `<rect x="${x}" y="116" width="${w}" height="32" rx="16" fill="#343245" stroke="#66617f"/><text x="${x+w/2}" y="137" text-anchor="middle" font-size="15" fill="#e2def5">${escape(text)}</text>`;
  const relation = data.holder ? `<text x="52" y="202" font-size="27">${escape(data.wearer)}</text><g transform="translate(472 182)" fill="none" stroke="#beb7e9" stroke-width="3"><path d="M5 11V6a7 7 0 0114 0v5"/><rect x="0" y="10" width="24" height="19" rx="4" fill="#beb7e9"/></g><text x="516" y="202" font-size="27">${escape(data.holder)}</text>` : `<text x="52" y="202" font-size="32">${escape(data.wearer)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="630" viewBox="0 0 1200 630"><defs><linearGradient id="shade" x2="1" y2="1"><stop stop-color="#201e2d" stop-opacity=".96"/><stop offset="1" stop-color="#201e2d" stop-opacity=".60"/></linearGradient><linearGradient id="bottom" x2="0" y2="1"><stop stop-color="#201e2d" stop-opacity="0"/><stop offset="1" stop-color="#201e2d"/></linearGradient><clipPath id="clip"><rect x="0" y="0" width="1200" height="630" rx="28"/></clipPath></defs><g clip-path="url(#clip)" font-family="Questrial,DejaVu Sans,sans-serif" fill="#f4f0ff"><rect width="1200" height="630" fill="#2e2c3d"/>${image?`<image xlink:href="data:image/png;base64,${image.toString('base64')}" width="1200" height="630" preserveAspectRatio="xMidYMid slice"/>`:''}<rect width="1200" height="630" fill="url(#shade)"/><rect y="250" width="1200" height="380" fill="url(#bottom)"/><rect x="1" y="1" width="1198" height="628" rx="27" fill="none" stroke="#565064"/><text x="52" y="64" font-size="20" letter-spacing="3" fill="#bab2f1">CHASTER-STRIKE</text><text x="1148" y="63" font-size="17" text-anchor="end" fill="#c6c0d6">${escape(data.date)}</text>${data.selfLock?pill(52,120,'Self-Lock'):''}${data.testLock?pill(data.selfLock?184:52,116,'Test Lock'):''}${relation}<text x="52" y="304" font-size="60">${escape(data.mapName)}</text><text x="55" y="346" font-size="20" letter-spacing="2" fill="#bbb4d9">${escape(data.result)}</text><rect x="764" y="256" width="384" height="178" rx="22" fill="#242232" fill-opacity=".90" stroke="#534d65"/><text x="956" y="294" text-anchor="middle" font-size="15" letter-spacing="2" fill="#bcb5d0">${escape(data.timeLabel)}</text><text x="956" y="378" text-anchor="middle" font-size="${data.time.length>10?34:64}" fill="${color}">${escape(data.time)}</text><path d="M52 476H1148" stroke="#5b536b"/><text x="52" y="522" font-size="24" fill="#d3cdf0">${escape(data.rank)}</text><text x="1148" y="522" text-anchor="end" font-size="24">${escape(data.stats)}</text><text x="52" y="587" font-size="14" letter-spacing="3" fill="#a49bbc">ILLICIT CORPORATION  ×  CHASTER</text><text x="1148" y="587" text-anchor="end" font-size="14" fill="#a49bbc">COUNTER-STRIKE 2</text></g></svg>`;
}
let fontReady;
async function renderCard(data) {
  fontReady ||= sharp({text:{text:'.',font:'Questrial',fontfile:path.join(__dirname,'assets/Questrial-Regular.ttf'),rgba:true}}).png().toBuffer();
  await fontReady;
  return sharp(Buffer.from(cardSvg(data,await background(data.map)))).png().toBuffer();
}
module.exports = { cardData, cardSvg, renderCard };
