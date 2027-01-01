'use strict';
const app = document.getElementById('app');
let sessionToken='', lastSnapshot=null, refreshing=false, setupDirty=false, saving=false;
let snapshotAt=0, timerAvailable=false;
let settingsOpen=false, replayTimer=null;
let communityOpen=false,communityPage=0,communityRequest=0;
let insightsOpen=false,insightsPeriod='lock',insightsRequest=0,insightsOrigin='openInsights';
let historyPage=0;
let reliefOnly=false;
const matchesPerPage=5;
const lockLinkDownload='https://github.com/mobs2r/locklink-releases/releases/latest';
const cardPreviews=new Map();
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const duration = value => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.round(Math.abs(Number(value)||0)/60*10)/10}m`;
const breakdownLabel = value => String(value||'').replace(/^MATCH\s*·\s*/,'').replace(/^RANK\s*·\s*/,'').replace(/\b[a-z][a-z-]*\b/g,word=>word[0].toUpperCase()+word.slice(1));
function rosterPlayer(p) {
  const steam=/^https:\/\/steamcommunity\.com\/profiles\/7656119\d{10}\/?$/.test(p.steamUrl||'')?p.steamUrl:null;
  const chaster=p.chasterShared===true&&/^https:\/\/chaster\.app\/user\/[^/?#]+$/.test(p.chasterUrl||'')?p.chasterUrl:null;
  const link=(url,body,cls='')=>`<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${body}</a>`;
  const timer=p.timer||{},time=Number.isFinite(timer.remainingSeconds)&&['active','frozen'].includes(timer.state)?`${timer.state==='frozen'?'❄ ':''}${clockLabel(timer.remainingSeconds)}`:timer.state==='hidden'?'Hidden':'—';
  return `<tr><td>${Number(p.rank)}</td><td>${steam?link(steam,esc(p.name)):esc(p.name)}${p.you?' <span class="field-help">(You)</span>':''}</td><td>${Number(p.kills)} / ${Number(p.deaths)} / ${Number(p.assists)}</td><td><div class="roster-pills">${chaster?`${link(chaster,'Connected','badge ready')}${link(chaster,esc(time),'badge roster-timer')}`:p.chasterShared===true?'<span class="badge ready">Connected</span>':'<span class="field-help">Null</span>'}</div></td></tr>`;
}
const actionsTotal = actions => (actions || []).reduce((n,a)=>n+(a.name==='add_time'?1:a.name==='remove_time'?-1:0)*(Number(a.seconds)||0),0);
const timerStateMarkup = state => state==='hidden'
  ? '<span class="timer-hidden-visual" aria-hidden="true"><span class="timer-blur-block"></span><svg class="timer-eye-off" viewBox="0 0 24 24" focusable="false"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A10.8 10.8 0 0 1 12 5c5 0 8.7 3.4 10 7-.4 1.2-1.1 2.3-2 3.3M6.6 6.6C4.3 7.8 2.7 9.7 2 12c1.3 3.6 5 7 10 7 1 0 2-.2 2.9-.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span class="sr-only">Hidden</span>'
  : `<span class="timer-frozen-visual" aria-hidden="true">${StrikeExperience.snowflakeIcon('')}</span><span class="sr-only">Frozen</span>`;
const rankNames = ['Unranked','Silver I','Silver II','Silver III','Silver IV','Silver Elite','Silver Elite Master','Gold Nova I','Gold Nova II','Gold Nova III','Gold Nova Master','Master Guardian I','Master Guardian II','Master Guardian Elite','Distinguished Master Guardian','Legendary Eagle','Legendary Eagle Master','Supreme Master First Class','Global Elite'];
const mapNames = {de_dust2:'Dust II',de_mirage:'Mirage',de_inferno:'Inferno',de_nuke:'Nuke',de_ancient:'Ancient',de_anubis:'Anubis',de_overpass:'Overpass',de_train:'Train',de_vertigo:'Vertigo',de_cache:'Cache',de_cbble:'Cobblestone',cs_office:'Office',cs_italy:'Italy'};
const officialMaps = new Set('ar_baggage ar_pool_day ar_shoots ar_shoots_night cs_agency cs_alpine cs_italy cs_office cs_shelter de_ancient de_ancient_night de_anubis de_assembly de_basalt de_boulder de_brewery de_cache de_canals de_cbble de_debris de_dogtown de_dust de_dust2 de_edin de_eldorado de_fachwerk de_golden de_grail de_inferno de_jura de_lake de_memento de_mills de_mirage de_nuke de_overpass de_palacio de_palais de_poseidon de_rooftop de_sanctum de_stronghold de_sugarcane de_thera de_train de_transit de_vertigo de_warden de_whistle'.split(' '));
const mapIconBase = 'https://raw.githubusercontent.com/MurkyYT/cs2-map-icons/55d196b3ac675f84012a343b40bb6cfddba2f943/images/';
officialMaps.add('rush_001');mapNames.rush_001='Rush';
app.addEventListener('error',event=>{
  if(event.target.matches?.('.map-icon img')){event.target.hidden=true;event.target.parentElement.classList.add('map-icon-missing');}
  if(event.target.matches?.('.insight-map-icon img')){event.target.hidden=true;event.target.parentElement.classList.add('is-fallback');}
  if(event.target.matches?.('.official-rank,.feed-icon'))event.target.hidden=true;
  if(event.target.matches?.('.profile-avatar img'))event.target.hidden=true;
},true);
const weaponIcons=new Set('ak47 aug awp bayonet bizon cz75a deagle decoy elite famas fiveseven flashbang g3sg1 galil galilar glock hegrenade hkp2000 inferno knife knife_butterfly knife_canis knife_cord knife_default_ct knife_default_t knife_falchion knife_flip knife_gut knife_karambit knife_m9_bayonet knife_push knife_survival_bowie knife_tactical knife_ursus m249 m4a1 m4a1_silencer m4a1_silencer_off mac10 mag7 molotov mp5sd mp7 mp9 negev nova p250 p90 revolver sawedoff scar20 sg556 smokegrenade ssg08 taser tec9 ump45 usp usp_silencer usp_silencer_off xm1014'.split(' '));
function eventIcon(name,label){
  const asset=({bomb:'radar/c4_sml.png',hostage:'radar/icon-hostage-rescued.png',mvp:'winpanel/mvp-star-shape.png'})[name]||`deathnotice/icon-${name}.png`;
  return `<img class="feed-icon" src="https://raw.githubusercontent.com/SteamTracking/GameTracking-CS2/7b3f687448014af149377517bf243b87e43ca9a2/csgo/pak01_dir/materials/panorama/images/hud/${asset}" alt="${esc(label)}" title="${esc(label)}" referrerpolicy="no-referrer">`;
}
function feedEvent(e){
  const weapon=String(e.weapon||'').toLowerCase().replace(/^weapon_/,'').replace(/-/g,'');
  const icon=weaponIcons.has(weapon)?weapon:({player_blind:'flashbang',bomb_defused:'defuser',bomb_begindefuse:'defuser',bomb_planted:'bomb',bomb_beginplant:'bomb',hostage_rescued:'hostage',hostage_follows:'hostage',round_mvp:'mvp',clutch:'mvp'})[e.kind];
  const death=e.kind==='player_death',seconds=value=>`${value>0?'+':value<0?'−':''}${Math.abs(Number(value)||0)}s`;
  return `<li class="${death?'feed-elimination':'feed-event'}${e.involved?' feed-own':''}"><span class="event-tick" title="Demo tick">${Number(e.tick)||0}</span><span class="event-action"><strong class="feed-actor">${esc(e.actor||'World')}</strong>${e.assistName?`<strong class="feed-assist">+ ${esc(e.assistName)}</strong>`:''}${icon?eventIcon(icon,e.weapon||e.label):''}${e.headshot?eventIcon('headshot','Headshot'):''}${!death||!icon?`<span class="event-label">${esc(e.label)}</span>`:`<span class="sr-only">${esc(e.label)}</span>`}${e.target?`<strong class="feed-target">${esc(e.target)}</strong>`:''}</span><strong class="${e.seconds>0?'time-added':e.seconds<0?'relief':''}">${e.seconds===null||e.seconds===undefined?'—':seconds(e.seconds)}</strong></li>`;
}
function clearPreviews(){for(const entry of cardPreviews.values())if(entry.url)URL.revokeObjectURL(entry.url);cardPreviews.clear();}
function exportSessionData(){
  const snapshot=lastSnapshot;if(!snapshot)return;
  const payload={
    schemaVersion:1,
    exportedAt:new Date().toISOString(),
    lock:snapshot.lock||null,
    role:snapshot.role||null,
    selfLock:snapshot.selfLock===true,
    time:{
      remainingSeconds:snapshot.lock?.timer?.remainingSeconds??null,
      elapsedSeconds:snapshot.lock?.elapsed?.seconds??null,
      netConfirmedSeconds:Number.isFinite(snapshot.netTimeSeconds)?snapshot.netTimeSeconds:null,
      unconfirmedChanges:Number.isSafeInteger(snapshot.unconfirmedChanges)?snapshot.unconfirmedChanges:0
    },
    analyses:Array.isArray(snapshot.analyses)?snapshot.analyses:[]
  };
  const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});
  const date=new Date().toISOString().slice(0,10),name=`chaster-strike-${date}.json`,link=document.createElement('a');
  link.href=URL.createObjectURL(blob);link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
async function showPlayercard(match,item){
  const target=match.querySelector('.playercard-preview');if(!target)return;
  const key=JSON.stringify([item.id,item.actionStatus,item.appliedActions,item.stats?.rank,lastSnapshot?.notifications,lastSnapshot?.lock]);
  let entry=cardPreviews.get(key);
  if(!entry){
    if(cardPreviews.size>=8)clearPreviews();
    entry={};cardPreviews.set(key,entry);
    entry.promise=(async()=>{
      const response=await fetch('/api/chasterstrike/extension/playercard',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mainToken:sessionToken,analysisId:item.id})});
      if(!response.ok||!response.headers.get('content-type')?.startsWith('image/png'))throw Error('Playercard unavailable.');
      const blob=await response.blob();if(blob.size>4000000)throw Error('Playercard unavailable.');
      if(cardPreviews.get(key)!==entry)throw Error('Preview expired.');
      entry.url=URL.createObjectURL(blob);return entry.url;
    })();
  }
  target.textContent='Loading playercard…';
  try{const url=await entry.promise;if(!target.isConnected)return;const img=document.createElement('img');img.src=url;img.alt='Match playercard with rank and confirmed time change';img.width=1200;img.height=630;target.replaceChildren(img);}
  catch{
    if(cardPreviews.get(key)===entry)cardPreviews.delete(key);
    if(!target.isConnected)return;
    const note=document.createElement('span');note.textContent='Playercard unavailable.';
    const retry=document.createElement('button');retry.type='button';retry.className='button secondary';retry.textContent='Retry preview';
    retry.onclick=()=>{retry.disabled=true;showPlayercard(match,item);};
    target.replaceChildren(note,document.createTextNode(' '),retry);
  }
}
async function showMatchLeaderboard(match,item){
  const target=match.querySelector('.match-roster');if(!target||target.dataset.loading==='true')return;
  target.dataset.loading='true';target.textContent='Loading players…';
  try{
    const result=await api('match-leaderboard',{analysisId:item.id});
    if(!target.isConnected)return;
    target.innerHTML=result.players?.length?`<table><thead><tr><th>#</th><th>Player</th><th>K / D / A</th><th>Chaster</th></tr></thead><tbody>${result.players.map(rosterPlayer).join('')}</tbody></table>`:result.disabled?'Leaderboard disabled.':'Standings unavailable.';
  }catch(error){target.textContent=error.message;}
  finally{delete target.dataset.loading;}
}
function mapIcon(map) {
  const known=officialMaps.has(map);
  return `<span class="map-icon${known?'':' map-icon-missing'}" title="${esc(mapNames[map]||map||'Map')}" aria-hidden="true">${known?`<img src="${mapIconBase}${map}.png" alt="" width="40" height="40" referrerpolicy="no-referrer" decoding="async">`:''}<span class="map-icon-fallback">?</span></span>`;
}
function rankBadge(rank) {
  if(!rank || !Number.isInteger(rank.value) || rank.value<0)return '';
  if(rank.mode==='premier'&&rank.value<=50000)return `<span class="rating-badge">${premierBadge(rank.value)}</span>`;
  if(['competitive','wingman'].includes(rank.mode)&&rank.value<=18){
    const base='https://raw.githubusercontent.com/Juknum/counter-strike-icons/master/cs2/panorama/images/icons/skillgroups/';
    const asset=rank.mode==='wingman'?(rank.value===0?'wingman_none.svg':`wingman${rank.value}.svg`):(rank.value===0?'skillgroup_none.svg':`skillgroup${rank.value}.svg`);
    const label=`${rank.mode==='wingman'?'Wingman':'Competitive'} · ${rankNames[rank.value]}`;
    return `<span class="skill-badge" title="${label}"><img class="official-rank" src="${base}${asset}" width="72" height="28" alt="${label}" referrerpolicy="no-referrer"></span>`;
  }
  return '';
}
function clockLabel(value){
  const seconds=Math.max(0,Math.floor(value)),days=Math.floor(seconds/86400),hours=Math.floor(seconds%86400/3600),minutes=Math.floor(seconds%3600/60);
  return `${days?`${days}d `:''}${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;
}
function updateClock() {
  const value=document.getElementById('lockTime');
  if(!value)return;
  const timer=lastSnapshot?.lock?.timer||{}, age=(performance.now()-snapshotAt)/1000;
  let label='';
  const frozenVisible=timer.state==='frozen'&&Number.isFinite(timer.remainingSeconds);
  if(!timerAvailable||age>45&&!frozenVisible)label='—';
  else if(timer.state==='hidden')label='Hidden';
  else if(timer.state==='unavailable'||!Number.isFinite(timer.remainingSeconds))label=timer.state==='frozen'?'Frozen':'Unavailable';
  else {
    const seconds=Math.max(0,Math.floor(timer.remainingSeconds-(timer.state==='frozen'?0:age)));
    label=clockLabel(seconds);
  }
  if(timerAvailable&&timer.state==='hidden'){value.innerHTML=timerStateMarkup('hidden');value.setAttribute('aria-label','Hidden');}
  else if(timerAvailable&&frozenVisible){value.innerHTML=`<span class="frozen-countdown">${timerStateMarkup('frozen')}<span>${esc(label)}</span></span>`;value.setAttribute('aria-label',`Frozen · ${label}`);}
  else{value.textContent=label;value.removeAttribute('aria-label');}
  const elapsed=lastSnapshot?.lock?.elapsed||{},total=document.getElementById('totalTime');
  if(total)total.textContent=!timerAvailable||age>45?'—':!Number.isFinite(elapsed.seconds)?'Unavailable':clockLabel(elapsed.seconds+(elapsed.state==='running'?age:0));
  const net=document.getElementById('netTime'),netTime=lastSnapshot?.netTimeSeconds;
  const unconfirmed=lastSnapshot?.unconfirmedChanges||0;
  if(net){net.textContent=Number.isFinite(netTime)&&!(netTime===0&&unconfirmed)?duration(netTime):'—';net.className=netTime>0?'time-added':netTime<0?'relief':'';}
  const netNote=document.getElementById('netTimeNote');
  if(netNote)netNote.textContent=unconfirmed?`${unconfirmed} unconfirmed`:'';
  const playerTime=document.getElementById('profileRemaining'),playerTotal=document.getElementById('profileTotal'),playerRelief=document.getElementById('profileRelief');
  if(playerTime){playerTime.innerHTML=value.innerHTML;playerTime.setAttribute('aria-label',label);}
  if(playerTotal&&total)playerTotal.textContent=total.textContent;
  if(playerRelief&&net){playerRelief.textContent=net.textContent;playerRelief.className=net.className;}
}
function holderProfiles(data) {
  const links=data.holderLinks||{},name=data.lock?.keyholder?.username;
  if(data.selfLock||!name)return `<span class="holder-value">${data.selfLock?'Self-Lock':'None'}</span>`;
  const chaster=/^https:\/\/chaster\.app\/user\/[^/?#]+$/.test(links.chaster||''),steam=/^https:\/\/steamcommunity\.com\/profiles\/7656119\d{10}$/.test(links.steam||'');
  return `<span class="holder-value">${chaster?`<a class="holder-name" href="${esc(links.chaster)}" target="_blank" rel="noopener noreferrer">${esc(name)}</a>`:`<span class="holder-name">${esc(name)}</span>`}${steam?`<a class="holder-steam" href="${esc(links.steam)}" target="_blank" rel="noopener noreferrer" aria-label="Keyholder Steam profile" title="Steam"><img src="https://steamcommunity.com/favicon.ico" alt="" width="20" height="20" referrerpolicy="no-referrer"></a>`:''}</span>`;
}
function hashToken(name) { try {return String(JSON.parse(decodeURIComponent(location.hash.slice(1)))?.[name] || '');} catch {return '';} }
async function api(action,body={}) {
  const response=await fetch(`/api/chasterstrike/extension/${action}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mainToken:sessionToken,...body})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw Object.assign(new Error(data.error || 'Please try again.'),{status:response.status});
  return data;
}
function controls(config) {
  return StrikeSettings.render(config);
}
function stopReplay(){clearInterval(replayTimer);replayTimer=null;app.querySelectorAll('[data-replay]').forEach(button=>button.textContent='Replay');}
function showSettings(open,focus=false){
  if(open&&insightsOpen)showInsights(false);
  if(open&&communityOpen)showCommunity(false);
  settingsOpen=open;stopReplay();document.body.classList.toggle('settings-open',open);
  document.getElementById('connectionSection').hidden=!open;
  document.getElementById('openSettings').setAttribute('aria-expanded',String(open));
  if(open)app.scrollTop=0;
  if(focus)document.getElementById(open?'closeSettings':'openSettings').focus({preventScroll:true});
}
function showCommunity(open,focus=false){
  if(open&&insightsOpen)showInsights(false);
  if(open&&settingsOpen)showSettings(false);
  communityOpen=open;stopReplay();document.body.classList.toggle('community-open',open);
  document.getElementById('communitySection').hidden=!open;
  document.getElementById('openCommunity').setAttribute('aria-expanded',String(open));
  if(open)loadCommunity();else communityRequest++;
  if(focus)document.getElementById(open?'closeCommunity':'openCommunity').focus();
}
function showInsights(open,focus=false){
  if(open&&settingsOpen)showSettings(false);
  if(open&&communityOpen)showCommunity(false);
  insightsOpen=open;stopReplay();document.body.classList.toggle('insights-open',open);
  document.getElementById('insightsSection').hidden=!open;
  document.getElementById('openInsights')?.setAttribute('aria-expanded',String(open));
  if(open)loadInsights();else insightsRequest++;
  if(focus)(document.getElementById(open?'closeInsights':insightsOrigin)||document.getElementById('openInsights'))?.focus();
}
async function loadInsights(){
  const request=++insightsRequest,target=document.getElementById('insightsContent'),download=document.getElementById('downloadRecap');
  target.textContent='Loading…';target.setAttribute('aria-busy','true');download.disabled=true;
  document.getElementById('recapStatus').textContent='';
  try{
    const result=await api('insights',{period:insightsPeriod});
    if(request!==insightsRequest||!insightsOpen||!target.isConnected)return;
    target.innerHTML=StrikeInsights.markup(result.stats);download.disabled=!result.stats.coverage.matches;
  }catch{
    if(request!==insightsRequest||!target.isConnected)return;
    target.innerHTML='<p>Stats unavailable.</p><button type="button" class="button secondary" id="retryInsights">Retry</button>';
    target.querySelector('button').onclick=loadInsights;
  }finally{if(request===insightsRequest)target.removeAttribute('aria-busy');}
}
async function downloadRecap(event){
  const button=event.currentTarget,status=document.getElementById('recapStatus'),selected=insightsPeriod;
  button.disabled=true;status.textContent='Preparing image…';
  try{
    const response=await fetch('/api/chasterstrike/extension/recap',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mainToken:sessionToken,period:selected})});
    if(!response.ok||!response.headers.get('content-type')?.startsWith('image/png'))throw Error();
    const blob=await response.blob();if(blob.size>5000000)throw Error();
    const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`chaster-strike-${selected}${selected==='locktober'?'-'+lastSnapshot.recap.locktoberYear:''}.png`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    status.textContent='Downloaded.';
  }catch{status.textContent='Download unavailable. Try again.';}
  finally{if(button.isConnected&&selected===insightsPeriod)button.disabled=false;}
}
async function loadCommunity(){
  const request=++communityRequest,target=document.getElementById('communityContent');
  target.textContent='Loading…';
  const previous=document.getElementById('communityPrevious'),next=document.getElementById('communityNext');
  previous.disabled=true;next.disabled=true;
  try{
    const result=await api('community',{page:communityPage});
    if(request!==communityRequest||!communityOpen)return;
    const rows=result.items||[];
    target.innerHTML=rows.length?rows.map(communityMatchMarkup).join(''):'<div class="community-empty"><strong>No shared matches yet.</strong><p>Public matches will appear here.</p></div>';
    previous.disabled=communityPage===0;next.disabled=!result.hasNext;
    previous.parentElement.hidden=communityPage===0&&!result.hasNext;
    if(communityPage>0)target.scrollIntoView({block:'nearest'});
  }catch(error){if(request===communityRequest)target.textContent=error.message;}
}
function communityPeopleMarkup(data){
  // Personal context only: never derive people from old sessions or publish them in feed responses.
  const people=[['Wearer',data.lock?.wearer,data.role==='wearer'],['Keyholder',data.lock?.keyholder,data.role==='keyholder']].filter(([,profile])=>profile?.username);
  return people.length?`<aside class="community-people" aria-label="Your lock"><small>Your lock</small>${people.map(([role,profile,you])=>`<a href="https://chaster.app/user/${encodeURIComponent(profile.username)}" target="_blank" rel="noopener noreferrer">${profileAvatar(profile.avatarUrl,profile.username)}<span><strong>${esc(profile.username)}${you?' <small>(You)</small>':''}</strong><small>${role}</small></span></a>`).join('')}</aside>`:'';
}
function communityMatchMarkup(row){
  const date=new Date(row.analyzedAt),dateText=Number.isFinite(date.getTime())?date.toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
  const name=esc(row.displayName||'Anonymous');
  const profile=row.displayName&&/^https:\/\/steamcommunity\.com\/profiles\/7656119\d{10}$/.test(row.steamUrl||'')?`<a href="${esc(row.steamUrl)}" target="_blank" rel="noopener noreferrer">${name}</a>`:name;
  const result={win:['WIN','relief'],loss:['LOSS','time-added'],tie:['DRAW','draw']}[row.result]||['MATCH',''];
  const score=Number.isInteger(row.roundsWon)&&Number.isInteger(row.roundsLost)?`${row.roundsWon} / ${row.roundsLost}`:'—';
  const mode={premier:'Premier',competitive:'Competitive',wingman:'Wingman'}[row.gameMode]||'CS2';
  const own=(lastSnapshot?.analyses||[]).find(item=>item.id===row.id);
  const confirmed=own?.appliedActions?.length&&['applied','partial'].includes(own.actionStatus)?actionsTotal(own.appliedActions):null;
  const extra=[['Headshots',row.headshots],['MVPs',row.mvps],['Clutches',row.clutchesWon]].filter(([,value])=>Number.isInteger(value));
  return `<article class="community-match" data-feed-id="${esc(row.id)}"><header class="community-match-heading">${mapIcon(row.mapName)}<div><h3>${esc(mapNames[row.mapName]||row.mapName||'CS2')}</h3><small>${mode}${dateText?` · ${esc(dateText)}`:''}</small></div><div class="community-result ${result[1]}"><strong>${result[0]}</strong><span>${score}</span></div></header><div class="community-player"><strong>${profile}</strong>${rankBadge(row.rank)}</div><div class="community-stats"><div><small>K / D / A</small><strong>${Number(row.kills)||0} / ${Number(row.deaths)||0} / ${Number(row.assists)||0}</strong></div>${extra.map(([label,value])=>`<div><small>${label}</small><strong>${value}</strong></div>`).join('')}${confirmed!==null?`<div><small>Relief</small><strong class="${confirmed>0?'time-added':confirmed<0?'relief':''}">${duration(confirmed)}</strong></div>`:''}</div></article>`;
}
addEventListener('keydown',event=>{if(event.key==='Escape'){if(settingsOpen){event.preventDefault();showSettings(false,true);}else if(communityOpen){event.preventDefault();showCommunity(false,true);}}});
function roundView(match,round,button){
  stopReplay();
  const panel=match.querySelector('.round-detail');
  match.querySelectorAll('[data-round]').forEach(el=>el.setAttribute('aria-pressed',String(el===button)));
  const allEvents=round.events||[],events=allEvents.filter(e=>!reliefOnly||e.involved&&Number.isFinite(e.seconds)&&e.seconds!==0);
  panel.hidden=false;
  panel.innerHTML=`<div class="section-heading"><h3>Round ${Number(round.n)}</h3><span>${Number(round.kills)||0}K / ${Number(round.deaths)||0}D / ${Number(round.assists)||0}A</span></div><label class="feed-filter" title="Only your time-changing events"><input type="checkbox" data-relief-only ${reliefOnly?'checked':''}> Relief</label>${events.length?`<div class="replay-controls"><button type="button" class="button secondary" data-replay>Replay</button><button type="button" class="button secondary" data-next>Next</button><button type="button" class="button secondary" data-all>All</button></div><ol class="killfeed">${events.map(feedEvent).join('')}</ol><p class="field-help">Event scores · confirmed total in Summary.${round.eventsTruncated?' Feed shortened.':''}</p>`:`<p class="field-help">${allEvents.length?'No relief events.':'Replay unavailable.'}</p>`}`;
  panel.querySelector('[data-relief-only]').onchange=event=>{reliefOnly=event.target.checked;roundView(match,round,button);};
  let visible=events.length;
  const draw=()=>panel.querySelectorAll('.killfeed li').forEach((el,i)=>el.hidden=i>=visible);
  panel.querySelector('[data-replay]')?.addEventListener('click',event=>{
    if(replayTimer){stopReplay();return;}
    visible=0;draw();event.currentTarget.textContent='Pause';
    replayTimer=setInterval(()=>{if(!match.open||document.hidden||!panel.isConnected){stopReplay();return;}visible++;draw();if(visible>=events.length)stopReplay();},700);
  });
  panel.querySelector('[data-next]')?.addEventListener('click',()=>{stopReplay();visible=visible>=events.length?1:visible+1;draw();});
  panel.querySelector('[data-all]')?.addEventListener('click',()=>{stopReplay();visible=events.length;draw();});
}
function matchRow(item) {
  const s=item.stats||{}, applied=item.appliedActions?.length>0, total=actionsTotal(applied?item.appliedActions:item.plannedActions);
  const date=new Date(item.playedAt||item.analyzedAt); const time=Number.isNaN(date.getTime())?'':date.toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const metric=(label,value)=>`<div><small>${label}</small><strong>${esc(value)}</strong></div>`;
  const rank=rankBadge(s.rank);
  return `<details class="match" id="match-${esc(item.id)}"><summary><span class="match-art">${mapIcon(item.mapName)}</span><span class="match-name"><strong>${esc(mapNames[item.mapName]||item.mapName||'CS2')}</strong><small>${esc(time)}</small>${rank?`<span class="listing-rank">${rank}</span>`:''}</span><span class="match-score">${Number(s.kills)||0} / ${Number(s.deaths)||0} / ${Number(s.assists)||0}<small>K / D / A</small></span><span class="match-time ${total<0?'relief':total>0?'time-added':''}">${duration(total)}</span><span class="chevron" aria-hidden="true">⌄</span></summary>
    <div class="match-body">${StrikeExperience.matchProgress(item,lastSnapshot?.presentation?.deliveries?.[item.id])}<div class="performance">${metric('K/D',s.kdRatio||0)}${metric('Headshots',`${s.headshotPercent||0}%`)}${metric('MVPs',s.mvps||0)}${metric('Rounds',`${s.roundsWon||0} : ${s.roundsLost||0}`)}${metric('Clutches',s.clutchesWon||0)}</div>
    ${s.kicked?'<p class="event-note">Kicked</p>':''}${s.coop?'<p class="event-note relief">Keyholder Co-Op</p>':''}
    ${s.modeWarning?`<p class="event-note">${esc(s.modeWarning)}</p>`:''}
    <div class="round-strip" aria-label="Rounds">${(s.rounds||[]).map((r,i)=>`<button type="button" data-round="${i}" aria-label="Round ${Number(r.n)}" aria-pressed="false" class="${r.won===true?'won':r.won===false?'lost':''}">${Number(r.n)}</button>`).join('')}</div>
    <section class="round-detail" aria-label="Selected round" hidden></section>
    <section class="match-summary"><div class="section-heading"><h3>Summary</h3></div><div class="playercard-preview" aria-live="polite"></div><div class="breakdown">${(s.breakdown||[]).filter(line=>!line.label.startsWith('ROUND ')).map(line=>`<div><span>${esc(breakdownLabel(line.label))}</span><strong class="${line.seconds<0?'relief':line.seconds>0?'time-added':''}">${duration(line.seconds)}</strong></div>`).join('')||'<p>Detailed scoring is unavailable for this older match.</p>'}</div></section>
    <section class="match-leaderboard"><h3>Leaderboard</h3><div class="match-roster field-help" aria-live="polite">Open the match to load players.</div></section>
    ${lastSnapshot?.role==='wearer'&&item.actionStatus==='pending'?`<section class="dispute-panel"><h3>Dispute</h3><p class="field-help">Flag a cheater or griefer for your keyholder. Time stays unchanged until they decide.</p><form class="dispute-form" data-analysis-id="${esc(item.id)}"><label><span>Scope</span><select name="scope"><option value="match">Whole match</option><option value="round">Round</option><option value="kill">Kill</option></select></label><label class="dispute-round"><span>Round</span><select name="roundNumber">${(s.rounds||[]).map(r=>`<option value="${Number(r.n)}">${Number(r.n)}</option>`).join('')}</select></label><label class="dispute-event" hidden><span>Event</span><select name="eventIndex">${(s.rounds||[]).flatMap(r=>(r.events||[]).map((e,i)=>`<option value="${i}">Round ${Number(r.n)} · ${esc(e.label||e.kind||'Event')}</option>`)).join('')}</select></label><label><span>Message</span><textarea name="message" maxlength="1200" required placeholder="What should your keyholder review?"></textarea></label><button class="button secondary" type="submit">Submit</button><span class="field-help dispute-status" role="status"></span></form></section>`:''}
    ${item.actionStatus==='applied'?'':`<p class="field-help">${item.actionStatus==='review'?'Under review. Existing applied changes remain in place.':['failed','partial','processing'].includes(item.actionStatus)?applied?'Only confirmed time changes are shown. Other changes remain unconfirmed.':'Time change unconfirmed. The amount shown is planned, not confirmation; it has not been retried.':item.actionStatus==='skipped'?'No change applied.':'Time shown is planned until application succeeds.'}</p>`}</div></details>`;
}
function disputeQueue(data) {
  if (data.role !== 'keyholder') return '';
  const rows=(data.disputes||[]).filter(row=>row.status==='pending');
  if(!rows.length)return '';
  return `<section class="dispute-queue"><div class="section-heading"><h2>Disputes</h2><span class="badge ${rows.length?'attention':'ready'}">${rows.length?`${rows.length} pending`:'Clear'}</span></div>${rows.length?rows.map(row=>`<article class="dispute-card"><strong>${esc(row.analysis?.mapName||'CS2')} · ${esc(row.scope==='match'?'Whole match':`${row.scope} ${row.roundNumber||''}`)}</strong><p>${esc(row.message)}</p><small>${Number(row.analysis?.kills)||0} K / ${Number(row.analysis?.deaths)||0} D / ${Number(row.analysis?.assists)||0} A</small><div class="actions"><button class="button" data-dispute-decision="allow" data-dispute-id="${esc(row.id)}">Allow</button><button class="button secondary" data-dispute-decision="reject" data-dispute-id="${esc(row.id)}">Reject</button></div></article>`).join(''):'<p class="field-help">Wearer disputes will appear here when your review is needed.</p>'}</section>`;
}
function profileAvatar(url,name) {
  return `<span class="profile-avatar"><span aria-hidden="true">${esc((name||'?').slice(0,1).toUpperCase())}</span>${url?`<img src="${esc(url)}" alt="" width="44" height="44" referrerpolicy="no-referrer">`:''}</span>`;
}
function steamProfileMarkup(profile) {
  if(!/^https:\/\/steamcommunity\.com\/profiles\/7656119\d{10}$/.test(profile?.profileUrl||''))return '';
  return `<a class="settings-steam-profile" href="${esc(profile.profileUrl)}" target="_blank" rel="noopener noreferrer" title="Steam profile">${profileAvatar(profile.avatarUrl,profile.username||'Steam')}<span>${esc(profile.username||'Steam')}</span><small class="steam-service-icon">Steam ↗</small></a>`;
}
function keyholderCardMarkup(data) {
  if(!data.auth?.signedIn||data.role!=='wearer'||data.selfLock||!data.lock?.keyholder?.username)return '';
  const profile=data.lock.keyholder,link=data.holderLinks?.chaster;
  if(!/^https:\/\/chaster\.app\/user\/[^/?#]+$/.test(link||''))return '';
  return `<section class="holder-setting profile-setting" aria-label="Keyholder profile"><div class="profile-heading"><a class="profile-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${profileAvatar(profile.avatarUrl,profile.username)}<strong>${esc(profile.username)}</strong></a><span class="session-role">Keyholder</span></div>${steamProfileMarkup(data.holderSteamProfile)||'<small class="field-help">Steam not linked</small>'}</section>`;
}
function connectedProfileMarkup(data) {
  if(!data.auth?.signedIn||!data.identity?.steamId||!['wearer','keyholder'].includes(data.role))return '';
  const holder=data.role==='keyholder',profile=holder?data.lock?.keyholder:data.lock?.wearer;
  if(!profile?.username)return '';
  const link=`https://chaster.app/user/${encodeURIComponent(profile.username)}`;
  const wearer=data.lock?.wearer?.username;
  const relation=holder?`<span>Wearer</span> ${wearer?`<a href="https://chaster.app/user/${encodeURIComponent(wearer)}" target="_blank" rel="noopener noreferrer">${esc(wearer)}</a>`:'—'}`:data.selfLock?'<span class="session-role">Self-Lock</span>':'';
  return `<section class="player-setting profile-setting" aria-label="Your Chaster-Strike profile"><div class="profile-heading"><a class="profile-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${profileAvatar(profile.avatarUrl,profile.username)}<strong>${esc(profile.username)}</strong></a><span class="session-role">${holder?'Keyholder':'Wearer'}</span></div>${steamProfileMarkup(data.identity.steamProfile)}<div class="profile-stats"><div><small>Remaining</small><strong id="profileRemaining">—</strong></div><div><small>Total</small><strong id="profileTotal">—</strong></div><div><small>Relief</small><strong id="profileRelief">—</strong></div></div><div class="profile-relation">${relation}</div></section>`;
}
function botProfileMarkup(bot = {}) {
  const online=bot.online===true,label=online?'Online':bot.online===false?'Offline':'Unknown';
  const level=Number.isInteger(bot.level)?bot.level:null, count=Number.isInteger(bot.friendCount)?bot.friendCount:null;
  const capacity=Number.isInteger(bot.friendCapacity)?bot.friendCapacity:null;
  const known=count!==null&&capacity!==null;
  return `<div class="profile-heading"><a class="profile-link" href="https://steamcommunity.com/id/ChasterStrike/" target="_blank" rel="noopener noreferrer" title="Add Chaster-Strike on Steam">${profileAvatar(bot.avatarUrl,'Chaster-Strike')}<strong>Chaster-Strike</strong></a><span class="steam-level" aria-label="Steam level ${level??'unavailable'}" title="Steam level">${level??'—'}</span></div>
    <div class="bot-capacity"><div><span id="botOnline" class="bot-status ${online?'relief':''}" role="status"><span class="status-dot"></span>${label}</span><strong title="Friends / capacity">${count??'—'} <span>/ ${capacity??'—'}</span><span class="sr-only"> friends</span></strong></div>${known?`<progress value="${Math.min(count,capacity)}" max="${capacity}" aria-label="Friend capacity"></progress>`:''}</div>`;
}
function xBotMarkup(bot = {}) {
  const connected=bot.connected===true;
  const label=connected?'Connected':bot.configured===false?'Not configured':'Grant missing';
  const health={ready:'Ready',paused:'Paused',offline:'Offline',unavailable:'Unavailable'}[bot.health]||'Unavailable';
  const feature=(name,value)=>`<div><span>${esc(name)}</span>${value==='enabled'?'<strong>On</strong>':'<span class="coming-soon">(Coming soon!)</span>'}</div>`;
  return `<div class="profile-heading"><a class="profile-link" href="https://x.com/ChasterStrike" target="_blank" rel="noopener noreferrer" title="@ChasterStrike on X">${profileAvatar(null,'X')}<strong>@ChasterStrike</strong></a></div>
    <div class="bot-capacity"><div><span class="bot-status ${connected?'relief':''}" role="status"><span class="status-dot"></span>${label}</span></div>${feature('Inbox',bot.inbox)}${feature('Posts',bot.posts)}<div><span>Health</span><strong>${esc(health)}</strong></div></div>`;
}
function xReportSettings(data) {
  const x=data.notifications?.xReports;if(!x)return '';
  const states={queued:'Queued',preparing:'Preparing',sending:'Sending',sent:'Sent',unknown:'Unconfirmed; not resent',cancelled:'Cancelled',rejected:'Needs attention',expired:'Expired'};
  const status=!x.linked?'X account is not linked.':!x.available?'Xwitter bot unavailable.':(x.deliveries||[]).map(row=>`${row.channel==='public'?'Public':'DM'} · ${states[row.status]||'Waiting'}`).join(' / ');
  const postsOpen=data.notifications?.xBot?.posts==='enabled';
  const dm=`<div class="toggle-soon"><label class="toggle is-disabled"><input type="checkbox" name="dm" disabled aria-disabled="true"><span><strong>DM reports</strong><small>Receive your Steam-style card from @ChasterStrike. Uses your current card privacy settings.</small></span></label><span class="coming-soon">(Coming soon!)</span></div>`;
  const postBody=`<span><strong>Public posts</strong><small>Publish the full Steam-style card: Chaster username, keyholder, rank, stats, result and relief. Private links and credentials are never included.</small></span>`;
  const post=x.canPublish?(postsOpen?`<label class="toggle"><input type="checkbox" name="public" ${x.public?'checked':''} ${!x.public&&(!x.available||!x.linked)?'disabled':''}>${postBody}</label>`:`<div class="toggle-soon"><label class="toggle is-disabled"><input type="checkbox" name="public" disabled aria-disabled="true">${postBody}</label><span class="coming-soon">(Coming soon!)</span></div>`):'';
  const note=postsOpen?'Public posts do not include links. Direct messages and !commands are paused.':'Public posts, direct messages, and !commands are paused.';
  return `<form id="xReportsForm" class="contract-form"><div class="section-heading"><h3><a href="https://x.com/ChasterStrike" target="_blank" rel="noopener noreferrer">Xwitter</a></h3></div><div class="notification-toggles">${dm}${post}</div><div class="actions"><button type="submit" class="button">Save</button><span class="field-help" role="status">${esc(status)}</span></div><p class="field-help">${note} <span class="coming-soon">(Coming soon!)</span></p></form>`;
}
function discordBotMarkup(bot = {}) {
  const connected=bot.connected===true;
  const label=bot.health==='paused'?'Paused':connected?'Connected':bot.configured===false?'Not configured':'Offline';
  const health={ready:'Ready',paused:'Paused',offline:'Offline',unavailable:'Unavailable'}[bot.health]||'Unavailable';
  const id=/^[0-9]{17,20}$/.test(String(bot.applicationId||''))?bot.applicationId:'';
  const invite=connected&&id?`https://discord.com/oauth2/authorize?client_id=${id}&permissions=117760&scope=bot%20applications.commands`:'';
  const name=esc(bot.username||'Chaster-Strike');
  const heading=invite?`<a class="profile-link" href="${invite}" target="_blank" rel="noopener noreferrer" title="Invite Chaster-Strike">${profileAvatar(null,'D')}<strong>${name}</strong></a>`:`<div class="profile-link">${profileAvatar(null,'D')}<strong>${name}</strong></div>`;
  const commands=bot.commands==='enabled'?'<strong>On</strong>':'<span class="coming-soon">(Coming soon!)</span>';
  const linked=bot.linked===true;
  const action=linked?'<p class="field-help">Discord is linked to this Steam account.</p>':'<p class="field-help"><button type="button" class="button secondary" id="discordLink">Link Discord</button></p>';
  return `<div class="profile-heading">${heading}</div><div class="bot-capacity"><div><span class="bot-status ${connected?'relief':''}" role="status"><span class="status-dot"></span>${label}</span></div><div><span>Commands</span>${commands}</div><div><span>Health</span><strong>${esc(health)}</strong></div></div>${action}<p class="field-help">Link Discord to the Steam account used by this lock. Server commands run only in age-restricted channels. Lock details are sent by DM.</p>`;
}
function omertaBotMarkup(bot = {}) {
  const connected=bot.connected===true;
  const label=bot.health==='paused'?'Paused':connected?'Connected':bot.configured===false?'Not configured':'Offline';
  const health={ready:'Ready',paused:'Paused',offline:'Offline',unavailable:'Unavailable'}[bot.health]||'Unavailable';
  const commands=bot.commands==='enabled'?'<strong>On</strong>':'<span class="coming-soon">(Coming soon!)</span>';
  const name=esc(bot.username||'Chaster-Strike');
  return `<div class="profile-heading"><div class="profile-link">${profileAvatar(null,'O')}<strong>${name}</strong></div></div><div class="bot-capacity"><div><span class="bot-status ${connected?'relief':''}" role="status"><span class="status-dot"></span>${label}</span></div><div><span>Commands</span>${commands}</div><div><span>Health</span><strong>${esc(health)}</strong></div></div><p class="field-help">Direct messages and @mentions. Lock details stay in a DM, and only a verified adult receives them.</p>`;
}
function notificationSettings(data) {
  if(!data.notifications)return '';
  const n=data.notifications;
  const toggle=(key,label,help)=>`<label class="toggle"><input type="checkbox" name="${key}" ${n[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`;
  const states={queued:'Queued',sending:'Sending',sent:'Sent',unknown:'Delivery unconfirmed; not resent',cancelled:'Cancelled',expired:'Expired',rejected:'Not delivered'};
  const deliveryStatus=n.delivery?.reason==='add_friend'?'Add the bot to receive cards.':n.delivery?`Latest card · ${states[n.delivery.status]||'Waiting'}`:'No card sent yet.';
  const cardMode=n.discreet?'Private card · wearer, keyholder and rank hidden.':'Full card · names, rank and stats shown.';
  const status=`${deliveryStatus} ${cardMode}`;
  const bot=n.bot||{};
  const holderCard=keyholderCardMarkup(data);
  const botCards={
    steam:`<section class="bot-setting profile-setting" aria-label="Steam bot">${botProfileMarkup(bot)}<p class="field-help">The BOT has limited slots, which means when they are filled, we are at capacity.</p></section>`,
    x:`<section class="bot-setting profile-setting" aria-label="X bot">${xBotMarkup(n.xBot)}</section>`,
    discord:`<section class="bot-setting profile-setting" aria-label="Discord bot">${discordBotMarkup(n.discordBot)}</section>`,
    omerta:`<section class="bot-setting profile-setting" aria-label="Omerta bot">${omertaBotMarkup(n.omertaBot)}</section>`
  };
  const visibleBots=StrikeExperience.configuredBots(n);
  const botRow=visibleBots.length?`<div class="bot-status-row">${visibleBots.map(id=>botCards[id]).join('')}</div>`:'';
  return `<form id="notificationsForm" class="contract-form">
    <div class="settings-profiles${holderCard?' has-holder':''}">${botRow}${connectedProfileMarkup(data)}${holderCard}</div>
    <div class="notification-toggles">${toggle('enabled','Cards',data.role==='keyholder'?'Receive your wearer’s match cards on Steam.':'Receive a card after each match.')}${toggle('discreet','Private','Hide the wearer, keyholder and rank on Steam, X, and Discord DMs. Public X posts stay full when separately enabled.')}
    ${toggle('shareConnection','Share connection','Show my Chaster connection on match leaderboards. Off by default; Private also hides it.')}${toggle('publicFeed','Public feed','Share this lock’s public match cards with the Chaster-Strike community. Names and ranks stay hidden while Private is on.')}</div>
    <div class="actions"><button type="submit" class="button" ${!n.enabled&&(!n.available||!data.auth?.signedIn)?'disabled':''}>Save</button><span class="field-help" id="notificationStatus" role="status">${esc(n.available?status:'Messaging unavailable.')}</span></div></form>${n.xBot?.configured===true?xReportSettings(data):''}`;
}
function matchSetupMarkup(identity, compact = false){
  const paste=(field,label)=>`<button type="button" class="clipboard-button" data-clipboard-paste="${field}" aria-label="Paste ${label}" title="Paste ${label}"><span aria-hidden="true">▣</span></button>`;
  return `<form class="match-setup${compact?' match-setup-front':''}" id="matchSetup"><div class="setup-inline-heading"><strong>Match history</strong></div><div class="setup-fields known-steam"><input name="steamId" type="hidden" value="${esc(identity?.steamId||'')}"><label class="code-field"><span class="field-heading"><span>Authentication</span><span class="field-actions"><a href="https://steamcommunity.com/my/gcpd/730?tab=authcodes" target="_blank" rel="noopener noreferrer">Get ↗</a>${paste('gameAuthCode','authentication code')}</span></span><span class="input-with-action"><input name="gameAuthCode" type="password" autocomplete="off" required maxlength="64" placeholder="Authentication code">${paste('gameAuthCode','authentication code')}</span></label><label class="code-field"><span class="field-heading"><span>Sharecode</span><span class="field-actions"><a href="steam://run/730" title="Open CS2, then Watch → Your Matches → Share">Get ↗</a>${paste('latestShareCode','share code')}</span></span><span class="input-with-action"><input name="latestShareCode" type="text" autocomplete="off" spellcheck="false" required maxlength="220" placeholder="Steam link or CSGO- code">${paste('latestShareCode','share code')}</span></label></div><small class="field-help">Paste a recent CS2 match share code to link Steam. Only new matches started after this lock began will count.</small><div class="actions"><button class="button" type="submit">Save</button><span class="field-help clipboard-status" role="status" aria-live="polite"></span></div></form>`;
}
function normalizeShareCodeInput(value) {
  let decoded=String(value||'');try{decoded=decodeURIComponent(decoded);}catch(_){}
  return decoded.match(/CSGO(?:-[A-Za-z0-9]{5}){5}/)?.[0] || String(value||'');
}
function historyMarkup(rows,ready,linked,setupMarkup=''){
  const pages=Math.max(1,Math.ceil(rows.length/matchesPerPage));
  historyPage=Math.max(0,Math.min(historyPage,pages-1));
  const start=historyPage*matchesPerPage;
  return `<div class="section-heading"><h2>Matches</h2></div>${rows.length?`${setupMarkup}${rows.slice(start,start+matchesPerPage).map(matchRow).join('')}`:`<div class="feed-empty"><span class="chaster-lock-mark" aria-hidden="true"><svg viewBox="0 0 448 512" focusable="false"><path fill="currentColor" d="M400 224h-24v-72C376 68.2 307.8 0 224 0S72 68.2 72 152v72H48c-26.5 0-48 21.5-48 48v192c0 26.5 21.5 48 48 48h352c26.5 0 48-21.5 48-48V272c0-26.5-21.5-48-48-48zm-104 0H152v-72c0-39.7 32.3-72 72-72s72 32.3 72 72v72z"/></svg></span><strong>Your next match shows here!</strong><p>${ready?'Completed matches appear here after analysis.':linked?'Connect match history and finish a match.':'Connect Steam to start tracking your matches.'}</p>${setupMarkup}</div>`}${rows.length&&pages>1?`<nav class="history-pagination" aria-label="Match history pages"><button type="button" class="button secondary" id="previousMatches" ${historyPage===0?'disabled':''}>Previous</button><button type="button" class="button secondary" id="nextMatches" ${historyPage===pages-1?'disabled':''}>Next</button></nav>`:''}`;
}
function bindHistory(rows,selectedRounds=new Map()){
  for(const button of app.querySelectorAll('[data-retry-card]'))button.onclick=async()=>{
    const status=button.closest('.delivery-panel').querySelector('.delivery-feedback');
    button.disabled=true;status.textContent='Queueing card…';
    try{await api('retry-card',{deliveryId:button.dataset.retryCard});status.textContent='Card queued. Lock result unchanged.';button.textContent='Queued';const chip=button.closest('.delivery-recipient').querySelector('.experience-chip');chip.textContent='Queued';chip.classList.remove('is-attention');}
    catch(error){status.textContent=error.message;button.disabled=false;}
  };
  document.getElementById('previousMatches')?.setAttribute('aria-label','Previous matches');
  document.getElementById('nextMatches')?.setAttribute('aria-label','Next matches');
  for(const match of app.querySelectorAll('.match')){
    const item=rows.find(row=>'match-'+row.id===match.id);
    const load=()=>{showPlayercard(match,item);showMatchLeaderboard(match,item);};
    if(match.open)load();
    match.querySelectorAll('[data-round]').forEach(button=>button.onclick=()=>roundView(match,item.stats.rounds[Number(button.dataset.round)],button));
    const selected=selectedRounds.get(match.id),button=match.querySelector(`[data-round="${selected}"]`);
    if(button)roundView(match,item.stats.rounds[selected],button);
    match.addEventListener('toggle',()=>{if(!match.open)stopReplay();else load();});
  }
  for(const [id,delta] of [['previousMatches',-1],['nextMatches',1]])document.getElementById(id)?.addEventListener('click',()=>{
    stopReplay();historyPage+=delta;
    const data=lastSnapshot,readiness=data.readiness||{},linked=data.auth?.signedIn===true;
    const showFrontSetup=StrikeExperience.needsFrontSetup(data);
    app.querySelector('.feed').innerHTML=historyMarkup(data.analyses||[],readiness.matchHistoryConnected&&readiness.resolverOnline&&readiness.automationEnabled,linked,showFrontSetup?matchSetupMarkup(data.identity,true):'');
    bindHistory(data.analyses||[]);
    const target=document.getElementById(id);
    (target&&!target.disabled?target:app.querySelector('.history-pagination button:not(:disabled)'))?.focus({preventScroll:true});
  });
}
function openHistoryMatch(id){
  const data=lastSnapshot,rows=data?.analyses||[],index=rows.findIndex(row=>row.id===id);if(index<0)return;
  stopReplay();historyPage=Math.floor(index/matchesPerPage);
  const readiness=data.readiness||{},linked=data.auth?.signedIn===true;
  app.querySelector('.feed').innerHTML=historyMarkup(rows,readiness.matchHistoryConnected&&readiness.resolverOnline&&readiness.automationEnabled,linked,StrikeExperience.needsFrontSetup(data)?matchSetupMarkup(data.identity,true):'');
  bindHistory(rows);
  const match=document.getElementById('match-'+id);if(!match)return;
  match.open=true;match.querySelector('summary')?.focus({preventScroll:true});match.scrollIntoView({block:'start',behavior:'instant'});
}
async function loadDailyTasks(){
  const target=document.getElementById('dailyTasks');if(!target)return;
  target.setAttribute('aria-busy','true');target.innerHTML='<span class="field-help">Loading Daily Tasks…</span>';
  try{
    const data=await api('daily-tasks');if(!target.isConnected)return;
    target.hidden=!data.enabled;
    target.innerHTML=StrikeDailyTasks.markup(data,(lastSnapshot?.analyses||[]).map(row=>row.id));
    target.querySelectorAll('[data-task-match]').forEach(button=>button.onclick=()=>openHistoryMatch(button.dataset.taskMatch));
  }catch(error){
    if(!target.isConnected)return;
    target.innerHTML=`<span class="field-help" role="status">${esc(error.message)}</span> <button class="button secondary" type="button" id="retryDailyTasks">Retry</button>`;
    target.querySelector('button').onclick=loadDailyTasks;
  }finally{if(target.isConnected)target.removeAttribute('aria-busy');}
}
function legacyStatusLabel(data){
  const readiness=data.readiness||{},linked=data.auth?.signedIn===true,connected=readiness.matchHistoryConnected===true;
  const ready=connected&&readiness.resolverOnline&&readiness.automationEnabled;
  return !linked?'Connect':!connected?(StrikeExperience.historyConfigured(data)?'Attention':'Setup'):ready?'Online':'Pending';
}
function render(data) {
  stopReplay();
  const readiness=data.readiness||{}, config=data.session?.config||{}, rows=data.analyses||[], identity=data.identity||{};
  const linked=data.auth?.signedIn===true, connected=readiness.matchHistoryConnected===true;
  const canEditRules=data.role==='keyholder'||(data.role==='wearer'&&data.selfLock===true);
  const showFrontSetup=StrikeExperience.needsFrontSetup(data);
  const ready=connected&&readiness.resolverOnline&&readiness.automationEnabled;
  const open=new Set([...app.querySelectorAll('details[open][id]')].map(e=>e.id));
  const selectedRounds=new Map([...app.querySelectorAll('.match [data-round][aria-pressed="true"]')].map(button=>[button.closest('.match').id,Number(button.dataset.round)]));
  const netTime=Number.isFinite(data.netTimeSeconds)?data.netTimeSeconds:null;
  const username=(data.role==='keyholder'?data.lock?.keyholder:data.lock?.wearer)?.username;
  const season=data.recap?.locktoberYear;
  if(insightsPeriod==='locktober'&&!season)insightsPeriod='lock';
  app.innerHTML=`<div class="hero-row"><div class="lock-heading"><span class="eyebrow">COUNTER-STRIKE 2</span><h2>${username?`Welcome, ${esc(username)}!`:'Welcome!'}</h2></div><div class="hero-actions">${typeof StrikeExperience.statusBadge==='function'?StrikeExperience.statusBadge(data):`<span class="badge" role="status">${esc(legacyStatusLabel(data))}</span>`}${typeof StrikeExperience.lockPills==='function'?StrikeExperience.lockPills(data):''}<button class="icon-button" id="refreshSession" aria-label="Refresh" title="Refresh">↻</button></div></div>
    <div class="overview"><div class="timer-card" aria-live="off" title="Chaster controls unlocking; other requirements may still apply."><small>Remaining</small><strong id="lockTime" role="timer">Updating…</strong></div><div title="Elapsed time in this lock, including frozen time."><small>Total</small><strong id="totalTime">Updating…</strong></div><div class="keyholder-card"><small>Keyholder</small>${holderProfiles(data)}</div><div class="relief-card" title="Net confirmed Chaster-Strike time changes for this lock. + adds time; − removes time. Pending and unconfirmed changes are excluded."><span class="metric-label"><small>Relief</small><button type="button" class="copy-inline" id="copyRelief" aria-label="Copy relief amount" title="Copy relief amount"><svg class="pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="8" y="7" width="11" height="13" rx="2"/><path d="M8 11H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v2"/></svg></button></span><strong id="netTime" class="${netTime>0?'time-added':netTime<0?'relief':''}">${netTime===null?'—':duration(netTime)}</strong><small id="netTimeNote"></small></div></div>
    ${!linked?'<div class="auth-gate"><div><strong>Connect Steam</strong><p>Sign in once to verify your Steam account.</p></div><button class="button" id="steamLogin">Connect ↗</button></div>':''}
    <aside class="locklink-companion" aria-label="Optional LockLink Windows companion"><div class="locklink-copy"><span class="eyebrow">OPTIONAL WINDOWS COMPANION</span><strong>Chaster-Strike works without LockLink.</strong><p>Install LockLink only if you want live CS2 actions, a draggable timer HUD, automatic SteamID64 detection, and separate match attribution for main and alternate accounts.</p><small>Windows 10/11 · latest release</small></div><a class="button locklink-download" href="${lockLinkDownload}" target="_blank" rel="noopener noreferrer" aria-label="Download LockLink for Windows">Download LockLink ↗</a></aside>
    <section class="connection-section" id="connectionSection" hidden><div class="section-heading settings-heading"><h2>Settings</h2><button type="button" class="button secondary" id="closeSettings">Back</button></div><div class="settings-content">
      ${notificationSettings(data)}${StrikeExperience.optionsMarkup(data)}
      ${StrikeExperience.historyConfigured(data)&&!connected?`<p class="field-help error" id="historyConnectionError">${esc(data.role==='wearer'?(readiness.connectionError||'Match history needs attention. Check your saved connection below.'):'The wearer’s match-history connection needs attention.')}</p>`:''}
      ${data.role==='wearer'&&linked&&!showFrontSetup?matchSetupMarkup(identity):''}
    ${data.role==='keyholder'&&!identity.holderLinked?'<p class="field-help">Link Steam for Co-Op.</p>':''}
      ${canEditRules?`<form id="settingsForm" class="contract-form">${controls(config)}<div class="actions"><button class="button" type="submit" ${linked?'':'disabled'}>Save</button></div></form>`:StrikeSettings.preview(config)}
    </div></section>
    <section class="connection-section" id="communitySection" hidden><div class="section-heading"><h2>Community</h2><button class="button secondary" id="closeCommunity" type="button">Back</button></div>${communityPeopleMarkup(data)}<div id="communityContent" class="community-feed" aria-live="polite" aria-label="Shared matches"></div><nav class="history-pagination" aria-label="Community pages" hidden><button class="button secondary" id="communityPrevious" type="button">Previous</button><button class="button secondary" id="communityNext" type="button">Next</button></nav></section>
    <p class="setup-result" id="setupResult" role="status"></p>
    <section class="connection-section" id="insightsSection" hidden><div class="section-heading"><h2>Stats & Recap</h2><button class="button secondary" id="closeInsights" type="button">Back</button></div><div class="insights-toolbar"><label class="sr-only" for="insightsPeriod">Stats period</label><select id="insightsPeriod">${[['7','7 days'],['30','30 days'],['lock','This lock'],...(season?[['locktober',`Locktober ${season}`]]:[])].map(([key,label])=>`<option value="${key}" ${insightsPeriod===key?'selected':''}>${label}</option>`).join('')}</select><button class="button secondary" id="downloadRecap" type="button" disabled>Download recap</button><span id="recapStatus" class="field-help" role="status"></span></div><div id="insightsContent" class="insights-content" aria-live="polite"></div></section>
    ${StrikeExperience.noticesMarkup(data,disputeQueue(data))}
    ${StrikeExperience.queueMarkup(data)}
    ${config.dailyTasks?.length?'<section class="daily-tasks" id="dailyTasks" aria-label="Daily Tasks"></section>':''}
    <section class="feed">${historyMarkup(rows,ready,linked,showFrontSetup?matchSetupMarkup(identity,true):'')}</section>
    <p class="refresh-state" id="refreshState" role="status"></p>`;
  updateClock();
  const gear=document.createElement('button');gear.type='button';gear.id='openSettings';gear.className='icon-button';gear.textContent='⚙';gear.setAttribute('aria-label','Settings');gear.setAttribute('aria-controls','connectionSection');gear.title='Settings';
  const exportButton=document.createElement('button');exportButton.type='button';exportButton.id='exportData';exportButton.className='icon-button';exportButton.textContent='⇩';exportButton.setAttribute('aria-label','Export data');exportButton.title='Export data';
  const heroTools=document.createElement('span'),refreshButton=document.getElementById('refreshSession');heroTools.className='hero-tools';refreshButton.before(heroTools);heroTools.append(exportButton,gear,refreshButton);
  refreshButton.innerHTML='<span aria-hidden="true">↻</span>';
  const communityButton=document.createElement('button');communityButton.type='button';communityButton.id='openCommunity';communityButton.className='icon-button';communityButton.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 5v2"/></svg>';communityButton.title='Community';communityButton.setAttribute('aria-label','Community');communityButton.setAttribute('aria-controls','communitySection');heroTools.prepend(communityButton);
  communityButton.onclick=()=>showCommunity(true,true);
  const statsButton=document.createElement('button');statsButton.type='button';statsButton.id='openInsights';statsButton.className='icon-button';statsButton.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 3v17h17M8 16v-4M13 16V8M18 16V4"/></svg>';statsButton.title='Stats';statsButton.setAttribute('aria-label','Stats');statsButton.setAttribute('aria-controls','insightsSection');communityButton.before(statsButton);
  statsButton.onclick=()=>{insightsOrigin='openInsights';showInsights(true,true);};
  if(season){const pill=document.createElement('span');pill.id='locktoberPill';pill.className='badge locktober-pill';pill.innerHTML=StrikeExperience.pumpkinIcon()+'<span>Locktober</span>';pill.title=`Locktober ${season}`;app.querySelector('.hero-actions>.badge').after(pill);}
  document.getElementById('closeInsights').onclick=()=>showInsights(false,true);
  document.getElementById('insightsPeriod').onchange=event=>{insightsPeriod=event.target.value;loadInsights();};
  document.getElementById('downloadRecap').onclick=downloadRecap;
  document.getElementById('closeCommunity').onclick=()=>showCommunity(false,true);
  document.getElementById('communityPrevious').onclick=()=>{communityPage=Math.max(0,communityPage-1);loadCommunity();};
  document.getElementById('communityNext').onclick=()=>{communityPage++;loadCommunity();};
  gear.onclick=()=>showSettings(!settingsOpen,true);
  app.querySelector('[data-notice-settings]')?.addEventListener('click',()=>{showSettings(true,true);const target=document.querySelector('#matchSetup input[name="gameAuthCode"]')||document.getElementById('historyConnectionError');target?.scrollIntoView({block:'center',behavior:'instant'});target?.focus({preventScroll:true});});
  const retryProcessing=document.getElementById('retryProcessing');
  if(retryProcessing)retryProcessing.onclick=async()=>{
    retryProcessing.disabled=true;
    const status=document.getElementById('refreshState');
    try{
      await api('retry');
      await refresh();
      const note=document.getElementById('refreshState');
      if(note)note.textContent='Failed matches were queued again. Use ↻ to check progress.';
    }catch(error){
      const note=document.getElementById('refreshState');
      if(note)note.textContent=error.message;
      if(document.getElementById('retryProcessing'))document.getElementById('retryProcessing').disabled=false;
    }
  };
  app.querySelectorAll('[data-notice-match]').forEach(button=>button.onclick=()=>openHistoryMatch(button.dataset.noticeMatch));
  exportButton.onclick=exportSessionData;
  document.getElementById('closeSettings').onclick=()=>showSettings(false,true);
  showSettings(settingsOpen);
  showCommunity(communityOpen);
  showInsights(insightsOpen);
  bindHistory(rows,selectedRounds);
  loadDailyTasks();
  for(const id of open) {const el=document.getElementById(id);if(el&&id!=='leaderboardSection')el.open=true;}
  document.getElementById('refreshSession').onclick=()=>refresh();
  async function copyText(value){
    try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(value);return true;}}catch{}
    const area=document.createElement('textarea');
    area.value=value;area.setAttribute('readonly','');area.style.position='fixed';area.style.left='-9999px';
    document.body.appendChild(area);area.select();
    let ok=false;try{ok=document.execCommand('copy');}catch{}
    area.remove();return ok;
  }
  document.getElementById('copyRelief')?.addEventListener('click',async()=>{
    const button=document.getElementById('copyRelief'),value=document.getElementById('netTime')?.textContent?.trim();
    if(!button||!value||value==='—')return;
    if(await copyText(value)){
      button.classList.add('is-copied');button.setAttribute('aria-label','Relief amount copied');
      setTimeout(()=>{if(!button.isConnected)return;button.classList.remove('is-copied');button.setAttribute('aria-label','Copy relief amount');},1600);
    }else{const status=document.getElementById('refreshState');if(status)status.textContent='Could not copy. Select the relief amount instead.';}
  });
  const login=document.getElementById('steamLogin'); if(login) login.onclick=loginSteam;
  const discordLogin=document.getElementById('discordLink'); if(discordLogin) discordLogin.onclick=linkDiscord;
  document.getElementById('matchSetup')?.addEventListener('submit',saveMatches);
  document.getElementById('matchSetup')?.elements.latestShareCode?.addEventListener('input',event=>{
    const normalized=normalizeShareCodeInput(event.target.value);
    if(normalized!==event.target.value)event.target.value=normalized;
  });
  for(const button of app.querySelectorAll('[data-clipboard-paste]'))button.addEventListener('click',async event=>{
    const b=event.currentTarget,form=b.closest('form'),field=form?.elements[b.dataset.clipboardPaste],status=form?.querySelector('.clipboard-status');
    if(!field)return;
    b.disabled=true;
    try{
      if(!navigator.clipboard?.readText)throw new Error();
      const value=await navigator.clipboard.readText();
      if(!value.trim())throw new Error();
      field.value=value.trim();field.dispatchEvent(new Event('input',{bubbles:true}));field.focus();
      if(status){status.classList.remove('error');status.textContent='Pasted.';setTimeout(()=>{if(status.isConnected&&status.textContent==='Pasted.')status.textContent='';},1800);}
    }catch{field.focus();if(status){status.classList.add('error');status.textContent='Clipboard blocked. Paste with Ctrl+V.';}}
    finally{b.disabled=false;}
  });
  document.getElementById('settingsForm')?.addEventListener('submit',saveSettings);
  document.getElementById('settingsForm')?.addEventListener('input', event => {
    if (event.target.matches('input[type="range"]')) event.target.parentElement.querySelector('output').value = event.target.value;
    StrikeSettings.updatePreview(event.currentTarget);
  });
  document.getElementById('notificationsForm')?.addEventListener('submit',event=>{
    const fields=new FormData(event.currentTarget);
    const privacy=event.currentTarget.elements.discreet;
    const discreet=fields.has('discreet'),privacyChanged=privacy.dataset.changed==='true';
    saveForm(event,'notifications',{enabled:fields.has('enabled'),discreet,performance:data.notifications.performance!==false,shareConnection:fields.has('shareConnection'),publicFeed:fields.has('publicFeed'),identityOnly:privacyChanged?discreet:(data.notifications.identityOnly===true||discreet)});
  });
  document.getElementById('notificationOptionsForm')?.addEventListener('submit',event=>{
    const fields=new FormData(event.currentTarget);
    saveForm(event,'notification-options',{options:Object.fromEntries(['disputes','processing','deliveryErrors'].map(key=>[key,fields.has(key)]))});
  });
  document.getElementById('xReportsForm')?.addEventListener('submit',event=>{
    const fields=new FormData(event.currentTarget);
    saveForm(event,'x-reports',{dm:fields.has('dm'),public:fields.has('public')});
  });
  for(const form of app.querySelectorAll('.dispute-form'))form.addEventListener('submit',async event=>{event.preventDefault();const status=form.querySelector('.dispute-status'),fields=new FormData(form),scope=fields.get('scope');status.textContent='Sending…';form.querySelector('button').disabled=true;try{await api('dispute',{analysisId:form.dataset.analysisId,scope,roundNumber:fields.get('roundNumber'),eventIndex:fields.get('eventIndex'),message:fields.get('message')});status.textContent='Sent for review.';await refresh();}catch(error){status.textContent=error.message;form.querySelector('button').disabled=false;}});
  for(const select of app.querySelectorAll('.dispute-form select[name="scope"]'))select.addEventListener('change',event=>{const form=event.target.closest('form');form.querySelector('.dispute-round').hidden=event.target.value==='match';form.querySelector('.dispute-event').hidden=event.target.value!=='kill';});
  for(const button of app.querySelectorAll('[data-dispute-decision]'))button.addEventListener('click',async event=>{const b=event.currentTarget;b.disabled=true;try{await api('dispute-decision',{disputeId:b.dataset.disputeId,decision:b.dataset.disputeDecision});await refresh();}catch(error){b.disabled=false;alert(error.message);}});
  const privacyToggle=document.querySelector('#notificationsForm [name="discreet"]');
  if(privacyToggle){privacyToggle.addEventListener('change',()=>{privacyToggle.dataset.changed='true';});if(data.notifications.discreet&&!data.notifications.identityOnly)privacyToggle.title='Your previous full-privacy setting stays active until you change this switch.';}
  for(const form of app.querySelectorAll('form')) form.addEventListener('input',()=>{form.dataset.dirty='true';setupDirty=true;});
}
async function loginSteam() {
  const popup=window.open('about:blank','strike-steam','width=760,height=800');
  try {const data=await api('login');if(popup)popup.location=data.url;else throw new Error('Allow the Steam sign-in window, then retry.');}
  catch(e){popup?.close();document.getElementById('setupResult').textContent=e.message;}
}
async function linkDiscord() {
  const popup=window.open('about:blank','strike-discord','width=520,height=780');
  try {const data=await api('discord-link');if(!popup)throw new Error('Allow the Discord sign-in window, then retry.');if(!/^\/auth\/chasterstrike\/discord\?ticket=[a-f0-9]{64}$/.test(data.url||''))throw new Error('Discord linking is unavailable.');popup.location=data.url;}
  catch(e){popup?.close();const status=document.getElementById('setupResult');if(status)status.textContent=e.message;}
}
async function saveForm(event, action, values, savedMessage='Saved.') {
  event.preventDefault();if(saving)return;saving=true;
  const form=event.currentTarget, button=form.querySelector('button[type="submit"]')||form.querySelector('button');button.disabled=true;
  const status=document.getElementById('setupResult');status.classList.remove('error');status.textContent='Saving…';
  try {await api(action,values);delete form.dataset.dirty;setupDirty=Boolean(app.querySelector('form[data-dirty="true"]'));saving=false;await refresh();document.getElementById('setupResult').textContent=savedMessage;}
  catch(e){status.textContent=e.message;status.classList.add('error');}
  finally{saving=false;if(button.isConnected)button.disabled=false;}
}
function saveMatches(event) {return saveForm(event,'steam-connection',Object.fromEntries(new FormData(event.currentTarget)),'Match history linked. New CS2 matches started after this lock began will track automatically.');}
function saveSettings(event) {
  const config=StrikeSettings.read(event.currentTarget);
  return saveForm(event,'settings',{config});
}
async function refresh() {
  if(refreshing||saving||!sessionToken)return;refreshing=true;
  const refreshButton=document.getElementById('refreshSession');
  if(refreshButton){refreshButton.disabled=true;refreshButton.setAttribute('aria-busy','true');}
  try {const data=await api('session');lastSnapshot=data;snapshotAt=performance.now();timerAvailable=true;if(!setupDirty&&!replayTimer)render(data);else updateClock();}
  catch(e) {timerAvailable=false;updateClock();if(lastSnapshot){document.getElementById('refreshState').textContent=e.status===401||e.status===403?'Reopen Chaster-Strike from your lock.':'Connection interrupted. Use ↻ to try again.';}
    else {app.innerHTML=`<div class="loading" role="alert"><h2>Unavailable</h2><p class="error">${esc(e.message)}</p><button class="button" id="retry">Retry</button></div>`;document.getElementById('retry').onclick=refresh;}}
  finally{refreshing=false;if(refreshButton?.isConnected){refreshButton.disabled=false;refreshButton.removeAttribute('aria-busy');}}
}
sessionToken=hashToken('mainToken');
history.replaceState(null, '', location.pathname);
if(sessionToken){refresh();setInterval(updateClock,1000);}
else app.innerHTML='<div class="loading"><span class="chaster-lock-mark" aria-hidden="true"><svg viewBox="0 0 448 512" focusable="false"><path fill="currentColor" d="M400 224h-24v-72C376 68.2 307.8 0 224 0S72 68.2 72 152v72H48c-26.5 0-48 21.5-48 48v192c0 26.5 21.5 48 48 48h352c26.5 0 48-21.5 48-48V272c0-26.5-21.5-48-48-48zm-104 0H152v-72c0-39.7 32.3-72 72-72s72 32.3 72 72v72z"/></svg></span><h2>Chaster-Strike</h2><p>Open this extension from your Chaster lock.</p></div>';
