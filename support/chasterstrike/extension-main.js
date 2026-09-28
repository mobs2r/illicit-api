'use strict';
const app = document.getElementById('app');
let sessionToken='', lastSnapshot=null, refreshing=false, setupDirty=false, saving=false;
let snapshotAt=0, timerAvailable=false;
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const duration = value => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.round(Math.abs(Number(value)||0)/60*10)/10}m`;
const actionsTotal = actions => (actions || []).reduce((n,a)=>n+(a.name==='add_time'?1:a.name==='remove_time'?-1:0)*(Number(a.seconds)||0),0);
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
const option=(value,label,selected)=>`<option value="${value}" ${Number(selected)===value?'selected':''}>${label}</option>`;
function controls(config) {
  const number=(key,label,max,help)=>`<label class="field"><span>${label}</span><div class="input-unit"><input name="${key}" type="number" min="0" max="${max}" step="1" required value="${Number(config[key])||0}"><span>sec</span></div><small>${help}</small></label>`;
  const toggle=(key,label,help)=>`<label class="toggle"><input name="${key}" type="checkbox" ${config[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`;
  return `<input name="assistFraction" type="hidden" value="${Number(config.assistFraction)||0}"><div class="settings-grid">
    <label class="field"><span>Preset</span><select name="preset">${['merciful','balanced','strict'].map(p=>`<option ${config.preset===p?'selected':''}>${p}</option>`).join('')}</select><small>Match and round scoring.</small></label>
    <label class="field"><span>Relief</span><select name="dailyReliefCapSeconds">${option(0,'Off',config.dailyReliefCapSeconds)}${option(900,'15m / day',config.dailyReliefCapSeconds)}${option(1800,'30m / day',config.dailyReliefCapSeconds)}</select><small>Maximum relief per UTC day.</small></label>
    ${number('killCredit','Kills',600,'Relief per kill.')}${number('deathTax','Deaths',1200,'Penalty per death.')}
    ${number('kickPenaltySeconds','Kicks',7200,'Confirmed kick only; 0 disables.')}${number('coopBonusSeconds','Keyholder Co-Op',900,'Same team for at least half the recorded rounds; 0 disables.')}
  </div><div class="settings-toggles">${toggle('officialOnly','Competitive','Relief requires a recognized competitive mode.')}${toggle('clutchFreeze','Freeze','Freeze on a qualifying severe loss.')}${toggle('manualApproval','Review','Hold results for manual review.')}${toggle('leaderboardEnabled','Leaderboard','Share results with this keyholder’s group.')}</div>`;
}
function matchRow(item) {
  const s=item.stats||{}, applied=item.appliedActions?.length>0, total=actionsTotal(applied?item.appliedActions:item.plannedActions);
  const date=new Date(item.analyzedAt); const time=Number.isNaN(date.getTime())?'':date.toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const metric=(label,value)=>`<div><small>${label}</small><strong>${esc(value)}</strong></div>`;
  return `<details class="match" id="match-${esc(item.id)}"><summary><span class="result-mark ${esc(s.result)}">${s.result==='win'?'W':s.result==='loss'?'L':s.result==='tie'?'D':'·'}</span><span class="match-name"><strong>${esc(item.mapName||'CS2')}</strong><small>${esc(time)}</small></span><span class="match-score">${Number(s.kills)||0} / ${Number(s.deaths)||0} / ${Number(s.assists)||0}<small>K / D / A</small></span><span class="match-time ${total<0?'relief':''}">${duration(total)}<small>${esc(item.actionStatus||'pending')}</small></span><span class="chevron" aria-hidden="true">⌄</span></summary>
    <div class="match-body"><div class="performance">${metric('K/D',s.kdRatio||0)}${metric('Headshots',`${s.headshotPercent||0}%`)}${metric('MVPs',s.mvps||0)}${metric('Rounds',`${s.roundsWon||0} : ${s.roundsLost||0}`)}${metric('Clutches',s.clutchesWon||0)}</div>
    ${s.kicked?'<p class="event-note">Confirmed kick</p>':''}${s.coop?'<p class="event-note relief">Keyholder Co-Op verified</p>':''}
    <div class="round-strip" aria-label="Rounds">${(s.rounds||[]).map(r=>`<span class="${r.won===true?'won':r.won===false?'lost':''}" title="Round ${r.n}: ${r.kills}K / ${r.deaths}D / ${r.assists}A">${r.n}</span>`).join('')}</div>
    <div class="breakdown">${(s.breakdown||[]).map(line=>`<div><span>${esc(line.label)}</span><strong class="${line.seconds<0?'relief':''}">${duration(line.seconds)}</strong></div>`).join('')||'<p>Detailed scoring is unavailable for this older match.</p>'}</div>
    <p class="field-help">${applied?'Applied changes are shown above.':item.actionStatus==='skipped'?'No change applied.':'Time shown is planned until application succeeds.'}</p></div></details>`;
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
function render(data) {
  const readiness=data.readiness||{}, config=data.session?.config||{}, rows=data.analyses||[], identity=data.identity||{};
  const linked=data.auth?.signedIn===true, connected=readiness.matchHistoryConnected===true;
  const ready=connected&&readiness.resolverOnline&&readiness.automationEnabled;
  const open=new Set([...app.querySelectorAll('details[open][id]')].map(e=>e.id));
  const wins=rows.filter(r=>r.stats?.result==='win').length;
  const relief=rows.reduce((n,r)=>n+(r.appliedActions||[]).filter(a=>a.name==='remove_time').reduce((m,a)=>m+Number(a.seconds||0),0),0);
  app.innerHTML=`<div class="hero-row"><div class="lock-heading"><span class="eyebrow">COUNTER-STRIKE 2</span><h2>${esc(data.selfLock || /^self.lock$/i.test(data.lock?.title||'')?'Self-Lock':data.lock?.title||'Chaster-Strike')}</h2></div><div class="hero-actions"><span class="badge ${ready?'ready':'attention'}"><span class="status-dot"></span>${!linked?'Connect':!connected?'Setup':ready?'Online':'Pending'}</span><span class="session-role">${data.selfLock?'Self-Lock':data.role==='keyholder'?'Keyholder':'Wearer'}</span><button class="icon-button" id="refreshSession" aria-label="Refresh" title="Refresh">↻</button></div></div>
    <div class="overview"><div class="timer-card" aria-live="off" title="Chaster controls unlocking; other requirements may still apply."><small>Remaining</small><strong id="lockTime" role="timer">Updating…</strong><small id="lockTimeNote"></small></div><div><small>Matches</small><strong>${rows.length}</strong></div><div><small>Wins</small><strong>${wins}</strong></div><div><small>Relief</small><strong class="relief">${duration(-relief)}</strong></div></div>
    ${holderProfiles(data)}
    ${!linked?'<div class="auth-gate"><div><strong>Connect Steam</strong><p>Sign in once to verify your Steam account.</p></div><button class="button" id="steamLogin">Connect ↗</button></div>':''}
    <details class="connection-section" id="connectionSection" ${open.has('connectionSection')||linked&&!connected?'open':''}><summary>Settings<span class="summary-note">${identity.steamId?'Steam linked':'Steam required'}</span></summary><div class="settings-content">
      ${data.role==='wearer'&&linked?`<form class="match-setup" id="matchSetup"><div class="setup-fields known-steam"><input name="steamId" type="hidden" value="${esc(identity.steamId)}"><label class="code-field"><span class="field-heading">Authentication<a href="https://steamcommunity.com/my/gcpd/730?tab=authcodes" target="_blank" rel="noopener noreferrer">Get ↗</a></span><input name="gameAuthCode" type="password" autocomplete="off" required maxlength="64" placeholder="Authentication code"></label><label class="code-field"><span class="field-heading">Sharecode<a href="steam://run/730" title="Open CS2, then Watch → Your Matches → Share">Get ↗</a></span><input name="latestShareCode" type="text" autocomplete="off" spellcheck="false" required maxlength="180" placeholder="CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx"></label></div><div class="actions"><button class="button" type="submit">Save</button><span class="field-help">${connected?'Match history connected.':'Connect match history to begin.'}</span></div></form>`:''}
      ${data.role==='keyholder'?`<p class="field-help">${identity.holderLinked?'Your Steam account is linked for Co-Op.':'Connect your Steam account above to enable Co-Op rewards.'}</p>`:''}
      <form id="settingsForm" class="contract-form">${controls(config)}<div class="actions"><button class="button" type="submit" ${linked?'':'disabled'}>Save</button>${!data.selfLock&&data.role==='wearer'?'<span class="field-help">Only your keyholder can lower penalties or increase rewards.</span>':''}</div></form>
      ${notificationSettings(data)}
    </div></details>
    <p class="setup-result" id="setupResult" role="status">${esc(readiness.connectionError||'')}</p>
    <section class="feed"><div class="section-heading"><h2>Matches</h2><span class="feed-live" title="Refreshes every 15 seconds"><span class="status-dot"></span>Live</span></div>${rows.length?rows.map(matchRow).join(''):`<div class="feed-empty"><span aria-hidden="true">◎</span><strong>Your next match starts here</strong><p>${ready?'Completed matches appear here after analysis.':linked?'Connect match history and finish a match.':'Connect Steam to start tracking your matches.'}</p></div>`}</section>
    ${config.leaderboardEnabled&&data.lock?.keyholder?'<details class="connection-section" id="leaderboardSection"><summary>Leaderboard</summary><div id="leaderboardContent" class="leaderboard-content"></div></details>':''}
    <p class="refresh-state" id="refreshState" role="status"></p>`;
  updateClock();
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
  document.querySelector('[name="preset"]').addEventListener('change',event=>{
    const defaults={merciful:[120,120,.35],balanced:[150,180,.3],strict:[150,300,.25]}[event.target.value];
    document.querySelector('[name="killCredit"]').value=defaults[0];document.querySelector('[name="deathTax"]').value=defaults[1];
    document.querySelector('[name="assistFraction"]').value=defaults[2];
  });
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
  const fields=new FormData(event.currentTarget), config={...lastSnapshot.session.config};
  for(const [key,value] of fields) config[key]=key==='preset'?value:Number(value);
  for(const key of ['officialOnly','clutchFreeze','manualApproval','leaderboardEnabled'])config[key]=fields.has(key);
  return saveForm(event,'settings',{config});
}
async function refresh() {
  if(refreshing||saving||!sessionToken)return;refreshing=true;
  try {const data=await api('session');lastSnapshot=data;snapshotAt=performance.now();timerAvailable=true;if(!setupDirty)render(data);else updateClock();}
  catch(e) {timerAvailable=false;updateClock();if(lastSnapshot){document.getElementById('refreshState').textContent=e.status===401||e.status===403?'Reopen Chaster-Strike from your lock.':'Connection interrupted. Retrying…';}
    else {app.innerHTML=`<div class="loading"><h2>Unavailable</h2><p class="error">${esc(e.message)}</p><button class="button" id="retry">Retry</button></div>`;document.getElementById('retry').onclick=refresh;}}
  finally{refreshing=false;}
}
sessionToken=hashToken('mainToken');
history.replaceState(null, '', location.pathname);
if(sessionToken){refresh();setInterval(()=>{if(!document.hidden&&!saving)refresh();},15000);setInterval(updateClock,1000);addEventListener('focus',()=>refresh());}
else app.innerHTML='<div class="loading"><h2>Chaster-Strike</h2><p>Open this extension from your Chaster lock.</p></div>';
