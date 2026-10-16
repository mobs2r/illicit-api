'use strict';
const sharp = require('sharp');
const path = require('node:path');
const { RANK_NAMES, normalizeRank, rankIconUrl } = require('./ranks');
const { premierBadge } = require('./premier-badge');
const names = { de_mirage:'Mirage',de_dust2:'Dust II',de_inferno:'Inferno',de_nuke:'Nuke',de_overpass:'Overpass',de_train:'Train',de_vertigo:'Vertigo',de_cache:'Cache',de_cbble:'Cobblestone',de_anubis:'Anubis',de_ancient:'Ancient',cs_office:'Office',cs_italy:'Italy' };
const backgrounds = new Set('de_mirage de_dust2 de_inferno de_nuke de_overpass de_train de_vertigo de_cache de_cbble de_anubis de_ancient cs_office cs_italy'.split(' '));
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clean = value => [...String(value || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'')].slice(0,30).join('');
const cache = new Map();

function cardData(log, prefs, lock) {
  const hideIdentity = prefs.discreet !== false;
  const privateCard = hideIdentity && prefs.identityOnly !== true && prefs.identity_only !== true;
  const hidden = privateCard || lock.hideTimeLogs !== false;
  const knownMap = Object.hasOwn(names,log.map_name), stats = log.stats || {}, rank = normalizeRank(stats.rank, knownMap ? log.map_name : null);
  const roundsWon = Number.isInteger(Number(stats.roundsWon)) ? Math.max(0, Number(stats.roundsWon)) : null;
  const roundsLost = Number.isInteger(Number(stats.roundsLost)) ? Math.max(0, Number(stats.roundsLost)) : null;
  const confirmed = ['applied','partial'].includes(log.action_status);
  const seconds = confirmed ? (Array.isArray(log.applied_actions) ? log.applied_actions : []).reduce((sum,a) => sum + (['add_time','remove_time'].includes(a.name) && Number.isSafeInteger(a.seconds) && a.seconds >= 0 && a.seconds <= 31536000 ? a.seconds * (a.name === 'add_time' ? 1 : -1) : 0),0) : null;
  const playedAt = Number.isFinite(stats.matchTime) && stats.matchTime > 0 && stats.matchTime < 4102444800 ? stats.matchTime * 1000 : log.analyzed_at;
  const date = new Date(playedAt);
  return {
    private: privateCard, map: privateCard || !knownMap ? null : log.map_name,
    mapName: privateCard ? 'Match ready' : knownMap ? names[log.map_name] : 'Counter-Strike 2',
    hideIdentity,
    wearer: hideIdentity ? '' : clean(lock.user?.username) || 'Player', holder: hideIdentity ? '' : clean(lock.keyholder?.username),
    selfLock: !privateCard && !lock.keyholder?._id, testLock: !privateCard && lock.isTestLock === true,
    date: privateCard ? '' : Number.isFinite(date.getTime()) ? date.toLocaleString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'UTC'}) + ' UTC' : 'Date unavailable',
    rank: hideIdentity ? '' : rank ? rank.mode === 'premier' ? `Premier  ${rank.value.toLocaleString('en-US')}` : `${rank.mode === 'wingman' ? 'Wingman' : 'Competitive'}  ${RANK_NAMES[rank.value] || 'Unranked'}` : 'Rank not recorded',
    rankValue: hideIdentity ? '' : rank ? rank.mode === 'premier' ? rank.value.toLocaleString('en-US') : RANK_NAMES[rank.value] || 'Unranked' : 'Rank not recorded',
    rankMode: hideIdentity ? null : (rank?.mode || (['premier','competitive','wingman'].includes(stats.gameMode) ? stats.gameMode : null)),
    rankInfo: hideIdentity ? null : rank,
    time: hidden ? privateCard ? 'Private' : 'Hidden' : seconds === null ? log.action_status === 'pending' ? 'Pending' : log.action_status === 'skipped' ? '0m' : 'Unconfirmed' : `${seconds > 0 ? '+' : seconds < 0 ? '−' : ''}${Math.round(Math.abs(seconds)/6)/10}m`,
    tone: hidden || seconds === null || seconds === 0 ? 'neutral' : seconds > 0 ? 'added' : 'removed',
    timeLabel: hidden ? 'TIME PRIVATE' : 'RELIEF',
    outcome: privateCard ? '' : ({win:'WIN',loss:'LOSS',tie:'DRAW'}[stats.result] || 'MATCH'),
    outcomeScore: privateCard ? '' : roundsWon !== null && roundsLost !== null ? `${roundsWon} / ${roundsLost}` : '—',
    outcomeTone: privateCard ? 'neutral' : stats.result === 'win' ? 'win' : stats.result === 'loss' ? 'loss' : stats.result === 'tie' ? 'draw' : 'neutral',
    result: privateCard ? '' : ({win:'VICTORY',loss:'MATCH COMPLETE',tie:'DRAW'}[stats.result] || 'MATCH COMPLETE'),
    stats: privateCard || prefs.performance === false ? '' : `${Math.max(0,Math.min(1000,Number(stats.kills)||0))} K  /  ${Math.max(0,Math.min(1000,Number(stats.deaths)||0))} D  /  ${Math.max(0,Math.min(1000,Number(stats.assists)||0))} A`
  };
}

async function media(map, icon = false) {
  if (!backgrounds.has(map)) return null;
  const key = (icon ? 'icon:' : 'background:') + map;
  if (!cache.has(key)) cache.set(key, (async () => {
    try {
      const revision = map === 'de_ancient' ? '108f1682bf7eeb1420caaf2357da88b614a7e1b0' : '7b3f687448014af149377517bf243b87e43ca9a2';
      const url = icon
        ? 'https://raw.githubusercontent.com/MurkyYT/cs2-map-icons/55d196b3ac675f84012a343b40bb6cfddba2f943/images/' + map + '.png'
        : 'https://raw.githubusercontent.com/SteamTracking/GameTracking-CS2/' + revision + '/csgo/pak01_dir/materials/panorama/images/map_icons/screenshots/360p/' + map + '.png';
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok || Number(response.headers.get('content-length')) > 2000000) { await response.body?.cancel(); return null; }
      const parts = []; let bytes = 0;
      for await (const chunk of response.body) { bytes += chunk.length; if (bytes > 2000000) throw Error('Image too large'); parts.push(chunk); }
      return await sharp(Buffer.concat(parts), { limitInputPixels: 4000000 })
        .resize(icon ? 104 : 1200, icon ? 104 : 630, { fit: icon ? 'contain' : 'cover', background: '#00000000' }).png().toBuffer();
    } catch { return null; }
  })());
  return cache.get(key);
}

const lockPath = 'M400 224h-24v-72C376 68.2 307.8 0 224 0S72 68.2 72 152v72H48c-26.5 0-48 21.5-48 48v192c0 26.5 21.5 48 48 48h352c26.5 0 48-21.5 48-48V272c0-26.5-21.5-48-48-48zm-104 0H152v-72c0-39.7 32.3-72 72-72s72 32.3 72 72v72z';
async function rankMedia(rank) {
  const url=rankIconUrl(rank);if(!url)return null;
  if(!cache.has(url))cache.set(url,(async()=>{
    try{
      const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(5000)});
      if(!r.ok||Number(r.headers.get('content-length'))>2000000){await r.body?.cancel();return null;}
      const parts=[];let size=0;for await(const chunk of r.body){size+=chunk.length;if(size>2000000)throw Error('Too large');parts.push(chunk);}
      return await sharp(Buffer.concat(parts),{limitInputPixels:4000000}).resize(108,42,{fit:'contain',background:'#00000000'}).png().toBuffer();
    }catch{return null;}
  })());
  return cache.get(url);
}

function cardFooter(){
  return '<rect x="0" y="542" width="1200" height="88" fill="#201e2d"/><path d="M48 542H1152" stroke="#51495f"/>' +
    '<g aria-label="Illicit Corporation"><text x="48" y="580" font-family="Inter,sans-serif" font-weight="900" font-size="23" letter-spacing="2.8">ILLICIT</text><text x="48" y="601" font-family="Inter,sans-serif" font-size="10" letter-spacing="3.5" fill="#c4bdd5">CORPORATION</text></g>' +
    '<text x="188" y="590" text-anchor="middle" font-size="25" fill="#a89cbf">×</text><g aria-label="Chaster" color="#f7f7fb"><svg x="222" y="567" width="24.5" height="28" viewBox="0 0 448 512"><path fill="currentColor" d="'+lockPath+'"/></svg><text x="256" y="590" font-family="Nunito,DejaVu Sans,sans-serif" font-weight="500" font-size="31">Chaster</text></g>' +
    '<text x="1152" y="590" text-anchor="end" font-size="14" letter-spacing="1.5" fill="#bcb4cf">COUNTER-STRIKE 2</text>';
}
function cardSvg(data, image, icon, rankIcon) {
  if (data.hideIdentity) { data={...data,wearer:'',holder:'',rank:'',rankValue:'',rankInfo:null};rankIcon=null; }
  const color = data.tone === 'added' ? '#ff929e' : data.tone === 'removed' ? '#7ce0b6' : '#edeaff';
  const outcomeColor = data.outcomeTone === 'win' ? '#7ce0b6' : data.outcomeTone === 'loss' ? '#ff929e' : data.outcomeTone === 'draw' ? '#f8d36b' : '#edeaff';
  const pill = (x, w, text) => '<rect x="' + x + '" y="96" width="' + w + '" height="30" rx="15" fill="#353145" stroke="#58516c"/><text x="' + (x+w/2) + '" y="116" text-anchor="middle" font-size="15" fill="#e2def5">' + escape(text) + '</text>';
  const lock = (x,y,size) => '<svg x="' + x + '" y="' + y + '" width="' + (size*.875) + '" height="' + size + '" viewBox="0 0 448 512"><path fill="currentColor" d="' + lockPath + '"/></svg>';
  const key = (x,y,size) => '<svg x="' + x + '" y="' + y + '" width="' + size + '" height="' + size + '" viewBox="0 0 24 24"><path d="M14 7a5 5 0 1 1-3.5 8.5L3 23H1v-4l7.5-7.5A5 5 0 0 1 14 7Z" transform="translate(1 -4)" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="16" cy="7" r="1.2" fill="currentColor"/></svg>';
  const fit = (value, max, size) => [...String(value || '')].length > max ? ' textLength="' + (max*size*.55) + '" lengthAdjust="spacingAndGlyphs"' : '';
  const nameLabel = value => {
    const chars = [...String(value || '')];
    let units = 0, result = '';
    for (const char of chars) {
      const width = /[MW@]|[^\x00-\x7f]/.test(char) ? 1.05 : .65;
      if (units + width > 13.6) return result.trimEnd() + '…';
      units += width; result += char;
    }
    return result;
  };
  const mapX = icon && !data.private ? 170 : 48;
  const bitmap = (buffer,x,y,w,h) => '<image x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" xlink:href="data:image/png;base64,' + buffer.toString('base64') + '"/>';
  const rating = !data.private && data.rankInfo?.mode === 'premier' ? premierBadge(data.rankInfo.value,48,478,120,48) : '';
  const rankLabel = data.rankMode === 'premier' ? 'PREMIER' : data.rankMode === 'wingman' ? 'WINGMAN' : data.rankMode === 'competitive' ? 'COMPETITIVE' : data.rank ? 'RANK' : '';
  const rankDisplay = data.hideIdentity ? '' : '<text x="48" y="470" class="label">' + escape(rankLabel) + '</text>' +
    (rating || (rankIcon&&!data.private?bitmap(rankIcon,48,480,108,42):'') + '<text x="' + (rankIcon&&!data.private?172:48) + '" y="511" font-size="23"' + fit(data.rankValue ?? data.rank,45,23) + '>' + escape(data.rankValue ?? data.rank) + '</text>');
  const identities = data.private || data.hideIdentity ? '' : '<g aria-label="Wearer" color="#b5abd8">' + lock(48,322,24) + '</g><text x="84" y="345" font-size="26" clip-path="url(#wearer)">' + escape(nameLabel(data.wearer)) + '</text>' +
    (data.holder ? '<g aria-label="Keyholder" color="#b5abd8">' + key(48,367,24) + '</g><text x="84" y="390" font-size="26" clip-path="url(#holder)">' + escape(nameLabel(data.holder)) + '</text>' : '');
  return '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="630" viewBox="0 0 1200 630">' +
    '<defs><linearGradient id="shade" x2="1" y2="0"><stop stop-color="#201e2d" stop-opacity=".94"/><stop offset="1" stop-color="#201e2d" stop-opacity=".54"/></linearGradient>' +
    '<linearGradient id="bottom" x2="0" y2="1"><stop stop-color="#201e2d" stop-opacity="0"/><stop offset="1" stop-color="#201e2d"/></linearGradient>' +
    '<clipPath id="clip"><rect width="1200" height="630" rx="28"/></clipPath>' +
    '<clipPath id="wearer"><rect x="84" y="317" width="384" height="36"/></clipPath><clipPath id="holder"><rect x="84" y="362" width="384" height="36"/></clipPath>' +
    '<style>.label{font-size:15px;letter-spacing:2px;fill:#bcb4cf}</style></defs>' +
    '<g clip-path="url(#clip)" font-family="Questrial,DejaVu Sans,sans-serif" fill="#f4f0ff">' +
    '<rect width="1200" height="630" fill="#2e2c3d"/>' + (image && !data.private ? bitmap(image,0,0,1200,630) : '') +
    '<rect width="1200" height="630" fill="url(#shade)"/><rect y="210" width="1200" height="420" fill="url(#bottom)"/>' +
    '<text x="48" y="58" font-size="22" letter-spacing="2.5" fill="#c8bff0">CHASTER-STRIKE</text>' +
    '<text x="1152" y="57" font-size="16" text-anchor="end" fill="#d0c9df">' + escape(data.date) + '</text>' +
    (data.selfLock ? pill(48,118,'Self-Lock') : '') + (data.testLock ? pill(data.selfLock?178:48,114,'Test Lock') : '') +
    (icon && !data.private ? bitmap(icon,48,174,104,104) : '') +
    '<text x="' + mapX + '" y="231" font-size="58"' + fit(data.mapName,18,58) + '>' + escape(data.mapName) + '</text>' +
    '<text x="' + (mapX+2) + '" y="271" font-size="17" letter-spacing="2" fill="#c5bdda">' + escape(data.result) + '</text>' +
    identities +
    '<rect x="500" y="167" width="314" height="224" rx="22" fill="#201e2d" fill-opacity=".85" stroke="#585065"/>' +
    '<rect x="530" y="200" width="4" height="16" rx="2" fill="' + outcomeColor + '"/><text x="547" y="214" font-size="14" letter-spacing="1.5" fill="#c7bfd8">RESULT</text>' +
    '<text x="657" y="300" text-anchor="middle" font-size="58" fill="' + outcomeColor + '">' + escape(data.outcome) + '</text><text x="657" y="348" text-anchor="middle" font-size="26" fill="#edeaff">' + escape(data.outcomeScore) + '</text>' +
    '<rect x="838" y="167" width="314" height="224" rx="22" fill="#201e2d" fill-opacity=".85" stroke="#585065"/>' +
    '<rect x="868" y="200" width="4" height="16" rx="2" fill="' + color + '"/><text x="885" y="214" font-size="14" letter-spacing="1.5" fill="#c7bfd8">' + escape(data.timeLabel) + '</text>' +
    '<text x="995" y="318" text-anchor="middle" font-size="' + (data.time.length>10?35:data.time.length>7?53:76) + '" fill="' + color + '">' + escape(data.time) + '</text>' +
    '<path d="M48 437H1152" stroke="#51495f"/>' +
    rankDisplay +
    '<text x="1152" y="473" text-anchor="end" class="label">' + (data.stats ? 'K / D / A' : '') + '</text><text x="1152" y="509" text-anchor="end" font-size="25">' + escape(data.stats.replace(/ K| D| A/g,'')) + '</text>' +
    cardFooter() +
    '<rect x="1" y="1" width="1198" height="628" rx="27" fill="none" stroke="#5b526c"/></g></svg>';
}
let fontReady;
async function prepareFonts() {
  fontReady ||= Promise.all([['Questrial-Regular.ttf','Questrial'],['Nunito.ttf','Nunito'],['Inter.ttf','Inter']].map(([file,font]) =>
    sharp({text:{text:'.',font,fontfile:path.join(__dirname,'assets',file),rgba:true}}).png().toBuffer()));
  await fontReady;
}
async function renderCard(data) {
  await prepareFonts();
  const [image, icon, rankIcon] = data.private ? [null,null,null] : await Promise.all([media(data.map),media(data.map,true),rankMedia(data.rankInfo)]);
  return sharp(Buffer.from(cardSvg(data,image,icon,rankIcon))).png().toBuffer();
}
module.exports = { cardData, cardSvg, renderCard, cardFooter, prepareFonts };
