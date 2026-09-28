'use strict';
const app = document.getElementById('app');
let sessionToken='', lastSnapshot=null, refreshing=false, setupDirty=false, saving=false;
let snapshotAt=0, timerAvailable=false;
let settingsOpen=false, replayTimer=null;
let historyPage=0;
const matchesPerPage=4;
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const duration = value => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.round(Math.abs(Number(value)||0)/60*10)/10}m`;
const actionsTotal = actions => (actions || []).reduce((n,a)=>n+(a.name==='add_time'?1:a.name==='remove_time'?-1:0)*(Number(a.seconds)||0),0);
const rankNames = ['Unranked','Silver I','Silver II','Silver III','Silver IV','Silver Elite','Silver Elite Master','Gold Nova I','Gold Nova II','Gold Nova III','Gold Nova Master','Master Guardian I','Master Guardian II','Master Guardian Elite','Distinguished Master Guardian','Legendary Eagle','Legendary Eagle Master','Supreme Master First Class','Global Elite'];
const mapNames = {de_dust2:'Dust II',de_mirage:'Mirage',de_inferno:'Inferno',de_nuke:'Nuke',de_ancient:'Ancient',de_anubis:'Anubis',de_overpass:'Overpass',de_train:'Train',de_vertigo:'Vertigo',de_cache:'Cache',de_cbble:'Cobblestone',cs_office:'Office',cs_italy:'Italy'};
const officialMaps = new Set('ar_baggage ar_pool_day ar_shoots ar_shoots_night cs_agency cs_alpine cs_italy cs_office cs_shelter de_ancient de_ancient_night de_anubis de_assembly de_basalt de_boulder de_brewery de_cache de_canals de_cbble de_debris de_dogtown de_dust de_dust2 de_edin de_eldorado de_fachwerk de_golden de_grail de_inferno de_jura de_lake de_memento de_mills de_mirage de_nuke de_overpass de_palacio de_palais de_poseidon de_rooftop de_sanctum de_stronghold de_sugarcane de_thera de_train de_transit de_vertigo de_warden de_whistle'.split(' '));
const mapIconBase = 'https://raw.githubusercontent.com/MurkyYT/cs2-map-icons/55d196b3ac675f84012a343b40bb6cfddba2f943/images/';
officialMaps.add('rush_001');mapNames.rush_001='Rush';
app.addEventListener('error',event=>{
  if(event.target.matches?.('.map-icon img')){event.target.hidden=true;event.target.parentElement.classList.add('map-icon-missing');}
},true);
function mapIcon(map) {
  const known=officialMaps.has(map);
  return `<span class="map-icon${known?'':' map-icon-missing'}" title="${esc(mapNames[map]||map||'Map')}" aria-hidden="true">${known?`<img src="${mapIconBase}${map}.png" alt="" width="40" height="40" referrerpolicy="no-referrer" decoding="async">`:''}<span class="map-icon-fallback">?</span></span>`;
}
function rankBadge(rank) {
  if(!rank || !Number.isInteger(rank.value) || rank.value<0)return '<span class="rank-missing">Not recorded</span>';
  if(rank.value===0)return '<span class="rank-missing">Unranked</span>';
  if(rank.mode==='premier'&&rank.value<=50000)return `<span class="rating-badge rating-tier-${Math.min(6,Math.floor(rank.value/5000))}" aria-label="Premier rating ${rank.value}"><span aria-hidden="true">◈</span>${rank.value.toLocaleString()}</span>`;
  if(['competitive','wingman'].includes(rank.mode)&&rank.value<=18)return `<span class="skill-badge skill-tier-${Math.floor((rank.value-1)/6)}"><span class="skill-emblem" aria-hidden="true">${'✦'.repeat(Math.min(3,Math.ceil(rank.value/6)))}</span><span>${rankNames[rank.value]}</span></span>`;
  return '<span class="rank-missing">Not recorded</span>';
}
function ranksPanel(rows) {
  const ordered=[...rows].sort((a,b)=>(Date.parse(b.playedAt||b.analyzedAt)||0)-(Date.parse(a.playedAt||a.analyzedAt)||0));
  const premier=ordered.find(row=>row.stats?.rank?.mode==='premier');
  const maps=new Map(), wingman=new Map();
  for(const row of ordered){const r=row.stats?.rank;if(r?.mode==='competitive'&&!maps.has(r.map))maps.set(r.map,r);if(r?.mode==='wingman'&&!wingman.has(r.map))wingman.set(r.map,r);}
  const latest=r=>r?{...r,value:r.endValue??r.value}:null;
  const items=list=>[...list].map(([map,rank])=>`<div class="map-rank">${mapIcon(map)}<span class="map-rank-name">${esc(mapNames[map]||map)}</span>${rankBadge(latest(rank))}</div>`).join('');
  return `<section class="ranks-panel" aria-label="Recorded ranks"><div class="premier-rank"><small>Premier</small>${rankBadge(latest(premier?.stats?.rank))}<small>CS Rating · Recent demos</small></div><div class="competitive-ranks"><small>Competitive · Map ranks · Recent demos</small><div class="map-ranks">${items(maps)||'<span class="rank-missing">Appears after a ranked demo.</span>'}</div>${wingman.size?`<small>Wingman · Separate ranks</small><div class="map-ranks">${items(wingman)}</div>`:''}</div></section>`;
}
function updateClock() {
  const value=document.getElementById('lockTime'), note=document.getElementById('lockTimeNote');
  if(!value||!note)return;
  const timer=lastSnapshot?.lock?.timer||{}, age=(performance.now()-snapshotAt)/1000;
  let label='', hint='';
  if(!timerAvailable||age>45)label='Updating…';
  else if(timer.state==='hidden')label='Hidden';
  else if(timer.state==='unavailable'||!Number.isFinite(timer.remainingSeconds))label=timer.state==='frozen'?'Frozen':'Unavailable';
  else {
    const seconds=Math.max(0,Math.floor(timer.remainingSeconds-(timer.state==='frozen'?0:age)));
    const days=Math.floor(seconds/86400), hours=Math.floor(seconds%86400/3600), minutes=Math.floor(seconds%3600/60);
    label=`${days?`${days}d `:''}${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;
    hint=timer.state==='frozen'?'Frozen':seconds===0?'Check Chaster':'';
  }
  value.textContent=label;note.textContent=hint;
}
function holderProfiles(data) {
  if(data.selfLock||!data.holderLinks||!data.lock?.keyholder)return '';
  const rules={steam:/^https:\/\/steamcommunity\.com\/profiles\/7656119\d{10}$/,chaster:/^https:\/\/chaster\.app\/user\/[^/?#]+$/,omerta:/^https:\/\/omerta\.chat\/\?id=[1-9]\d{0,9}$/};
  const labels={steam:'Steam',chaster:'Chaster',omerta:'Omerta'};
  const links=Object.entries(rules).filter(([key,rule])=>rule.test(data.holderLinks[key]||'')).map(([key])=>`<a href="${esc(data.holderLinks[key])}" target="_blank" rel="noopener noreferrer">${labels[key]} ↗</a>`).join('');
  return links?`<section class="holder-profiles" aria-label="Keyholder profiles"><div><small>Keyholder</small><strong>${esc(data.lock.keyholder.username||'Keyholder')}</strong></div><nav aria-label="Keyholder links">${links}</nav></section>`:'';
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
  settingsOpen=open;stopReplay();document.body.classList.toggle('settings-open',open);
  document.getElementById('connectionSection').hidden=!open;
  document.getElementById('openSettings').setAttribute('aria-expanded',String(open));
  if(focus)document.getElementById(open?'closeSettings':'openSettings').focus();
}
addEventListener('keydown',event=>{if(event.key==='Escape'&&settingsOpen){event.preventDefault();showSettings(false,true);}});
function roundView(match,round,button){
  stopReplay();
  const panel=match.querySelector('.round-detail');
  match.querySelectorAll('[data-round]').forEach(el=>el.setAttribute('aria-pressed',String(el===button)));
  const events=round.events||[], seconds=value=>`${value>0?'+':value<0?'−':''}${Math.abs(Number(value)||0)}s`;
  panel.hidden=false;
  panel.innerHTML=`<div class="section-heading"><h3>Round ${Number(round.n)}</h3><span>${Number(round.kills)||0}K / ${Number(round.deaths)||0}D / ${Number(round.assists)||0}A</span></div>${events.length?`<div class="replay-controls"><button type="button" class="button secondary" data-replay>Replay</button><button type="button" class="button secondary" data-next>Next</button><button type="button" class="button secondary" data-all>All</button><span class="field-help">Event-by-event replay</span></div><ol class="killfeed">${events.map(e=>`<li><span class="event-tick">#${Number(e.tick)||0}</span><span class="event-action"><strong>${esc(e.actor||'World')}</strong> <span>${esc(e.label)}</span> ${e.target?`<strong>${esc(e.target)}</strong>`:''}${e.weapon?`<small>${esc(e.weapon)}</small>`:''}</span><strong class="${e.seconds>0?'time-added':e.seconds<0?'relief':''}">${e.seconds===null||e.seconds===undefined?'—':seconds(e.seconds)}</strong></li>`).join('')}</ol><p class="field-help">Ticks show event order. Amounts are scoring contributions, not separate lock changes. Match bonuses and limits appear in Summary.${round.eventsTruncated?' Feed shortened for this round.':''}</p>`:'<p class="field-help">Event replay is unavailable for this older demo.</p>'}`;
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
  return `<details class="match" id="match-${esc(item.id)}"><summary><span class="match-art">${mapIcon(item.mapName)}</span><span class="match-name"><strong>${esc(mapNames[item.mapName]||item.mapName||'CS2')}</strong><small>${esc(time)}</small></span><span class="match-score">${Number(s.kills)||0} / ${Number(s.deaths)||0} / ${Number(s.assists)||0}<small>K / D / A</small></span><span class="match-time ${total<0?'relief':''}">${duration(total)}</span><span class="chevron" aria-hidden="true">⌄</span></summary>
    <div class="match-body"><div class="match-rank"><small>${s.rank?.mode==='premier'?'Premier · Starting rating':s.rank?.mode==='wingman'?'Wingman · Starting rank':s.rank?.mode==='competitive'?'Competitive · Starting map rank':'Rank'}</small>${rankBadge(s.rank)}</div><div class="performance">${metric('K/D',s.kdRatio||0)}${metric('Headshots',`${s.headshotPercent||0}%`)}${metric('MVPs',s.mvps||0)}${metric('Rounds',`${s.roundsWon||0} : ${s.roundsLost||0}`)}${metric('Clutches',s.clutchesWon||0)}</div>
    ${s.kicked?'<p class="event-note">Confirmed kick</p>':''}${s.coop?'<p class="event-note relief">Keyholder Co-Op verified</p>':''}
    ${s.modeWarning?`<p class="event-note">${esc(s.modeWarning)}</p>`:''}
    <div class="round-strip" aria-label="Rounds">${(s.rounds||[]).map((r,i)=>`<button type="button" data-round="${i}" aria-label="Round ${Number(r.n)}" aria-pressed="false" class="${r.won===true?'won':r.won===false?'lost':''}">${Number(r.n)}</button>`).join('')}</div>
    <section class="round-detail" aria-label="Selected round" hidden></section>
    <details class="match-summary"><summary>Summary</summary><div class="breakdown">${(s.breakdown||[]).filter(line=>!line.label.startsWith('ROUND ')).map(line=>`<div><span>${esc(line.label)}</span><strong class="${line.seconds<0?'relief':line.seconds>0?'time-added':''}">${duration(line.seconds)}</strong></div>`).join('')||'<p>Detailed scoring is unavailable for this older match.</p>'}</div></details>
    <p class="field-help">${['failed','partial','processing'].includes(item.actionStatus)?applied?'Only confirmed time changes are shown. Other changes remain unconfirmed.':'Time change unconfirmed. The amount shown is planned, not confirmation; it has not been retried.':applied?'Applied changes are shown above.':item.actionStatus==='skipped'?'No change applied.':'Time shown is planned until application succeeds.'}</p></div></details>`;
}
function notificationSettings(data) {
  if(data.role!=='wearer'||!data.notifications)return '';
  const n=data.notifications;
  const toggle=(key,label,help)=>`<label class="toggle"><input type="checkbox" name="${key}" ${n[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`;
  const states={queued:'Queued',sending:'Sending',sent:'Sent',unknown:'Delivery unconfirmed; not resent',cancelled:'Cancelled',expired:'Expired',rejected:'Not delivered'};
  const status=n.delivery?.reason==='add_friend'?'Add the bot, then Check.':states[n.delivery?.status]||'No messages yet.';
  return `<form id="notificationsForm" class="contract-form"><div class="section-heading"><h2>Steam notifications</h2><a href="https://steamcommunity.com/id/xlsl/" target="_blank" rel="noopener noreferrer">Add bot ↗</a></div>
    <div class="notification-toggles">${toggle('enabled','Notifications','Send match reports to your linked Steam account.')}${toggle('discreet','Discreet','Hide performance and lock details in Steam pop-ups.')}${toggle('performance','Performance','Include stats in detailed reports.')}</div>
    <p class="field-help">For new reports after enabling. Hidden Chaster time stays private. This preference is yours, not your keyholder’s.</p>
    <p class="field-help">Message the bot: <code>!status</code> for connection status, <code>!last</code> for your latest report, <code>!help</code> for commands. Works with Notifications off; Discreet still applies.</p>
    <div class="actions"><button type="submit" class="button" ${!n.enabled&&(!n.available||!data.auth?.signedIn)?'disabled':''}>Save</button><button type="button" class="button secondary" id="checkBot" ${!n.available||!data.auth?.signedIn?'disabled':''}>Check</button><span class="field-help" id="notificationStatus" role="status">${esc(n.available?status:'Messaging unavailable.')}</span></div></form>`;
}
function historyMarkup(rows,ready,linked){
  const pages=Math.max(1,Math.ceil(rows.length/matchesPerPage));
  historyPage=Math.max(0,Math.min(historyPage,pages-1));
  const start=historyPage*matchesPerPage;
  return `<div class="section-heading"><h2>Matches</h2><span class="feed-live" title="Refreshes every 15 seconds"><span class="status-dot"></span>Live</span></div>${rows.length?rows.slice(start,start+matchesPerPage).map(matchRow).join(''):`<div class="feed-empty"><span aria-hidden="true">◎</span><strong>Your next match starts here</strong><p>${ready?'Completed matches appear here after analysis.':linked?'Connect match history and finish a match.':'Connect Steam to start tracking your matches.'}</p></div>`}${rows.length?`<nav class="history-pagination" aria-label="Match history pages"><button type="button" class="button secondary" id="previousMatches" ${historyPage===0?'disabled':''}>Previous</button><span role="status" class="history-page">${start+1}–${Math.min(start+matchesPerPage,rows.length)} of ${rows.length}<small>Recent matches · Page ${historyPage+1} / ${pages}</small></span><button type="button" class="button secondary" id="nextMatches" ${historyPage===pages-1?'disabled':''}>Next</button></nav>`:''}`;
}
function bindHistory(rows,selectedRounds=new Map()){
  document.getElementById('previousMatches')?.setAttribute('aria-label','Previous matches');
  document.getElementById('nextMatches')?.setAttribute('aria-label','Next matches');
  for(const match of app.querySelectorAll('.match')){
    const item=rows.find(row=>'match-'+row.id===match.id);
    match.querySelectorAll('[data-round]').forEach(button=>button.onclick=()=>roundView(match,item.stats.rounds[Number(button.dataset.round)],button));
    const selected=selectedRounds.get(match.id),button=match.querySelector(`[data-round="${selected}"]`);
    if(button)roundView(match,item.stats.rounds[selected],button);
    match.addEventListener('toggle',()=>{if(!match.open)stopReplay();});
  }
  for(const [id,delta] of [['previousMatches',-1],['nextMatches',1]])document.getElementById(id)?.addEventListener('click',()=>{
    stopReplay();historyPage+=delta;
    const data=lastSnapshot,readiness=data.readiness||{},linked=data.auth?.signedIn===true;
    app.querySelector('.feed').innerHTML=historyMarkup(data.analyses||[],readiness.matchHistoryConnected&&readiness.resolverOnline&&readiness.automationEnabled,linked);
    bindHistory(data.analyses||[]);
    const target=document.getElementById(id);
    (target&&!target.disabled?target:app.querySelector('.history-pagination button:not(:disabled)'))?.focus({preventScroll:true});
  });
}
function render(data) {
  stopReplay();
  const readiness=data.readiness||{}, config=data.session?.config||{}, rows=data.analyses||[], identity=data.identity||{};
  const linked=data.auth?.signedIn===true, connected=readiness.matchHistoryConnected===true;
  const ready=connected&&readiness.resolverOnline&&readiness.automationEnabled;
  const open=new Set([...app.querySelectorAll('details[open][id]')].map(e=>e.id));
  const selectedRounds=new Map([...app.querySelectorAll('.match [data-round][aria-pressed="true"]')].map(button=>[button.closest('.match').id,Number(button.dataset.round)]));
  const wins=rows.filter(r=>r.stats?.result==='win').length;
  const netTime=Number.isFinite(data.netTimeSeconds)?data.netTimeSeconds:null;
  app.innerHTML=`<div class="hero-row"><div class="lock-heading"><span class="eyebrow">COUNTER-STRIKE 2</span><h2>${esc(data.selfLock || /^self.lock$/i.test(data.lock?.title||'')?'Self-Lock':data.lock?.title||'Chaster-Strike')}</h2></div><div class="hero-actions"><span class="badge ${ready?'ready':'attention'}"><span class="status-dot"></span>${!linked?'Connect':!connected?'Setup':ready?'Online':'Pending'}</span><span class="session-role">${data.selfLock?'Self-Lock':data.role==='keyholder'?'Keyholder':'Wearer'}</span>${typeof data.lock?.isTestLock==='boolean'?`<span class="session-role lock-type${data.lock.isTestLock?' test-lock':''}">${data.lock.isTestLock?'Test Lock':'Standard Lock'}</span>`:''}<button class="icon-button" id="refreshSession" aria-label="Refresh" title="Refresh">↻</button></div></div>
    <div class="overview"><div class="timer-card" aria-live="off" title="Chaster controls unlocking; other requirements may still apply."><small>Remaining</small><strong id="lockTime" role="timer">Updating…</strong><small id="lockTimeNote"></small></div><div><small>Matches</small><strong>${rows.length}</strong></div><div><small>Wins</small><strong>${wins}</strong></div><div title="Net confirmed Chaster-Strike time changes for this lock. + adds time; − removes time. Pending and unconfirmed changes are excluded."><small>Relief</small><strong id="netTime" class="${netTime>0?'time-added':netTime<0?'relief':''}">${netTime===null?'—':duration(netTime)}</strong></div></div>
    ${holderProfiles(data)}
    <details class="rank-disclosure" id="rankSection"><summary>Ranks</summary>${ranksPanel(rows)}</details>
    ${!linked?'<div class="auth-gate"><div><strong>Connect Steam</strong><p>Sign in once to verify your Steam account.</p></div><button class="button" id="steamLogin">Connect ↗</button></div>':''}
    <section class="connection-section" id="connectionSection" hidden><div class="section-heading settings-heading"><h2>Settings</h2><button type="button" class="button secondary" id="closeSettings">Back</button></div><div class="settings-content">
      ${data.role==='wearer'&&linked?`<form class="match-setup" id="matchSetup"><div class="setup-fields known-steam"><input name="steamId" type="hidden" value="${esc(identity.steamId)}"><label class="code-field"><span class="field-heading">Authentication<a href="https://steamcommunity.com/my/gcpd/730?tab=authcodes" target="_blank" rel="noopener noreferrer">Get ↗</a></span><input name="gameAuthCode" type="password" autocomplete="off" required maxlength="64" placeholder="Authentication code"></label><label class="code-field"><span class="field-heading">Sharecode<a href="steam://run/730" title="Open CS2, then Watch → Your Matches → Share">Get ↗</a></span><input name="latestShareCode" type="text" autocomplete="off" spellcheck="false" required maxlength="180" placeholder="CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx"></label></div><div class="actions"><button class="button" type="submit">Save</button><span class="field-help">${connected?'Match history connected.':'Connect match history to begin.'}</span></div></form>`:''}
      ${data.role==='keyholder'?`<p class="field-help">${identity.holderLinked?'Your Steam account is linked for Co-Op.':'Connect your Steam account above to enable Co-Op rewards.'}</p>`:''}
      <form id="settingsForm" class="contract-form">${controls(config)}<div class="actions"><button class="button" type="submit" ${linked?'':'disabled'}>Save</button>${!data.selfLock&&data.role==='wearer'?'<span class="field-help">Only your keyholder can lower penalties or increase rewards.</span>':''}</div></form>
      ${notificationSettings(data)}
    </div></section>
    <p class="setup-result" id="setupResult" role="status">${esc(readiness.connectionError||'')}</p>
    <section class="feed">${historyMarkup(rows,ready,linked)}</section>
    ${config.leaderboardEnabled&&data.lock?.keyholder?'<details class="connection-section" id="leaderboardSection"><summary>Leaderboard</summary><div id="leaderboardContent" class="leaderboard-content"></div></details>':''}
    <p class="refresh-state" id="refreshState" role="status"></p>`;
  updateClock();
  const gear=document.createElement('button');gear.type='button';gear.id='openSettings';gear.className='icon-button';gear.textContent='⚙';gear.setAttribute('aria-label','Settings');gear.setAttribute('aria-controls','connectionSection');gear.title='Settings';
  const heroTools=document.createElement('span'),refreshButton=document.getElementById('refreshSession');heroTools.className='hero-tools';refreshButton.before(heroTools);heroTools.append(gear,refreshButton);
  gear.onclick=()=>showSettings(!settingsOpen,true);
  document.getElementById('closeSettings').onclick=()=>showSettings(false,true);
  showSettings(settingsOpen);
  bindHistory(rows,selectedRounds);
  for(const id of open) {const el=document.getElementById(id);if(el&&id!=='leaderboardSection')el.open=true;}
  document.getElementById('refreshSession').onclick=()=>refresh();
  const login=document.getElementById('steamLogin'); if(login) login.onclick=loginSteam;
  document.getElementById('matchSetup')?.addEventListener('submit',saveMatches);
  document.getElementById('settingsForm').addEventListener('submit',saveSettings);
  document.getElementById('notificationsForm')?.addEventListener('submit',event=>{
    const fields=new FormData(event.currentTarget);
    saveForm(event,'notifications',Object.fromEntries(['enabled','discreet','performance'].map(key=>[key,fields.has(key)])));
  });
  document.getElementById('checkBot')?.addEventListener('click',async event=>{
    const button=event.currentTarget, status=document.getElementById('notificationStatus');button.disabled=true;status.textContent='Checking…';
    try {const result=await api('notifications/check');status.textContent=({ready:'Friends. Ready to send.',add_friend:'Send the bot a friend request, save Notifications, then Check again.',offline:'Bot reconnecting. Try again shortly.',unavailable:'Messaging unavailable.'})[result.status]||'Connect your linked Steam account.';}
    catch(e){status.textContent=e.message;}finally{button.disabled=false;}
  });
  for(const form of app.querySelectorAll('form')) form.addEventListener('input',()=>{form.dataset.dirty='true';setupDirty=true;});
  document.getElementById('leaderboardSection')?.addEventListener('toggle',async event=>{
    if(!event.target.open)return;
    const target=document.getElementById('leaderboardContent');target.textContent='Loading…';
    try {const result=await api('leaderboard');target.innerHTML=result.leaderboard.length?`<table><thead><tr><th>#</th><th>Player</th><th>Wins</th><th>Matches</th><th>K/D</th></tr></thead><tbody>${result.leaderboard.map(r=>`<tr><td>${r.rank}</td><td>${esc(r.name)}${r.you?' · You':''}</td><td>${r.wins}</td><td>${r.matches}</td><td>${(r.kills/Math.max(1,r.deaths)).toFixed(2)}</td></tr>`).join('')}</tbody></table>`:'No shared matches yet.';}catch(e){target.textContent=e.message;}
  });
}
async function loginSteam() {
  const popup=window.open('about:blank','strike-steam','width=760,height=800');
  try {const data=await api('login');if(popup)popup.location=data.url;else throw new Error('Allow the Steam sign-in window, then retry.');}
  catch(e){popup?.close();document.getElementById('setupResult').textContent=e.message;}
}
async function saveForm(event, action, values) {
  event.preventDefault();if(saving)return;saving=true;
  const form=event.currentTarget, button=form.querySelector('button');button.disabled=true;
  const status=document.getElementById('setupResult');status.textContent='Saving…';
  try {await api(action,values);delete form.dataset.dirty;setupDirty=Boolean(app.querySelector('form[data-dirty="true"]'));saving=false;await refresh();document.getElementById('setupResult').textContent='Saved.';}
  catch(e){status.textContent=e.message;status.classList.add('error');}
  finally{saving=false;if(button.isConnected)button.disabled=false;}
}
function saveMatches(event) {return saveForm(event,'steam-connection',Object.fromEntries(new FormData(event.currentTarget)));}
function saveSettings(event) {
  const config=StrikeSettings.read(event.currentTarget);
  return saveForm(event,'settings',{config});
}
async function refresh() {
  if(refreshing||saving||!sessionToken)return;refreshing=true;
  try {const data=await api('session');lastSnapshot=data;snapshotAt=performance.now();timerAvailable=true;if(!setupDirty&&!replayTimer)render(data);else updateClock();}
  catch(e) {timerAvailable=false;updateClock();if(lastSnapshot){document.getElementById('refreshState').textContent=e.status===401||e.status===403?'Reopen Chaster-Strike from your lock.':'Connection interrupted. Retrying…';}
    else {app.innerHTML=`<div class="loading"><h2>Unavailable</h2><p class="error">${esc(e.message)}</p><button class="button" id="retry">Retry</button></div>`;document.getElementById('retry').onclick=refresh;}}
  finally{refreshing=false;}
}
sessionToken=hashToken('mainToken');
history.replaceState(null, '', location.pathname);
if(sessionToken){refresh();setInterval(()=>{if(!document.hidden&&!saving)refresh();},15000);setInterval(updateClock,1000);addEventListener('focus',()=>refresh());}
else app.innerHTML='<div class="loading"><h2>Chaster-Strike</h2><p>Open this extension from your Chaster lock.</p></div>';
