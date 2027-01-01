'use strict';
// Presentation only. This module cannot make network requests or apply lock actions.
const StrikeExperience = (() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const deliveryLabels = {queued:'Queued',sending:'Sending',sent:'Sent',unknown:'Unconfirmed',cancelled:'Cancelled',expired:'Expired',rejected:'Not delivered',disabled:'Cards off',not_connected:'Not connected',not_queued:'Not queued'};
  const actionLabels = {applied:'Applied',partial:'Partly confirmed',failed:'Unconfirmed',pending:'Awaiting review',review:'Under review',processing:'Confirming',skipped:'No change'};
  const chip = (label,kind='') => `<span class="experience-chip ${kind}">${esc(label)}</span>`;
  function deliveryMarkup(rows=[]) {
    if(!rows.length)return '';
    return `<section class="delivery-panel" aria-label="Playercard delivery"><h4>Playercard delivery</h4><div class="delivery-grid">${rows.map(row=>`<div class="delivery-recipient"><span>${row.role==='keyholder'?'Keyholder':'Wearer'}${row.own?' <small>(You)</small>':''}</span>${chip(deliveryLabels[row.status]||'Unavailable',row.status==='sent'?'is-done':['unknown','expired','rejected'].includes(row.status)?'is-attention':'')}<small>${row.reason==='add_friend'?'Add the bot on Steam.':row.status==='unknown'?'May have arrived; not automatically resent.':row.status==='not_queued'?'No automatic delivery recorded.':row.phase==='review'?'Review card':''}</small>${row.own&&row.retryId?`<button type="button" class="button secondary" data-retry-card="${esc(row.retryId)}">Retry my card</button>`:''}</div>`).join('')}</div><p class="field-help">Sent means accepted by Steam, not read. Card retries never reapply a match.</p><p class="delivery-feedback field-help" role="status"></p></section>`;
  }
  function matchProgress(item,rows=[]) {
    const completed=['applied','skipped'].includes(item.actionStatus);
    const stages=[['Demo ready',true],['Analyzed',true],[actionLabels[item.actionStatus]||'Result pending',completed]];
    return `<section class="match-progress" aria-label="Match progress"><ol class="processing-steps">${stages.map(([label,done])=>`<li class="${done?'is-done':'is-current'}"><span aria-hidden="true">${done?'✓':'•'}</span>${esc(label)}</li>`).join('')}</ol>${deliveryMarkup(rows)}</section>`;
  }
  function queueMarkup(data) {
    const raw=data.presentation?.queue||[];
    if(!raw.length)return '';
    let seenPreSession=false;
    const rows=raw.filter(row=>{
      if(row.status==='expired'&&row.preSession===true){if(seenPreSession)return false;seenPreSession=true;}
      return true;
    });
    const onlyPreSession=rows.every(row=>row.status==='expired'&&row.preSession===true);
    const canRetry=rows.some(row=>row.status==='failed');
    return `<section class="processing-panel" aria-label="Processing status"><h3>${onlyPreSession?'Match history':'Processing'}</h3>${rows.map(row=>{
      if(row.status==='expired'&&row.preSession===true){
        return `<div class="processing-row">${chip('History linked','is-done')}<span>Pre-lock match skipped — only new matches after this lock started count</span></div>`;
      }
      const label=row.status==='analyzing'?'Downloading / Parsing':row.status==='failed'?'Processing failed':row.status==='expired'?'Demo expired':row.waiting?'Waiting for service':'Queued';
      const detail=row.status==='queued'?'Automatic retry pending':row.status==='analyzing'?'Demo in progress':row.status==='expired'?'Valve replay is no longer available':'Check match history in Settings';
      return `<div class="processing-row">${chip(label,['failed','expired'].includes(row.status)?'is-attention':'')}<span>${detail}</span></div>`;
    }).join('')}${canRetry?'<button type="button" class="button secondary" id="retryProcessing">Retry failed matches</button><small class="field-help">Retry downloads the demo again. It does not change the lock.</small>':''}<small class="field-help">${onlyPreSession?'Play a CS2 match and use ↻ after it finishes to check progress.':'Use ↻ to check progress. This page will not reload automatically.'}</small></section>`;
  }
  function freezeMarkup(data,icon='❄') {
    if(data.lock?.isFrozen!==true)return '';
    const recorded=(data.analyses||[]).find(item=>['applied','partial'].includes(item.actionStatus)&&item.appliedActions?.some(action=>action.name==='freeze'));
    const action=data.selfLock?'Manage the freeze in Chaster.':data.role==='keyholder'?'Unfreeze in Chaster when you decide.':'Your keyholder must unfreeze it in Chaster.';
    return `<aside class="state-notice notice-frozen freeze-banner" aria-label="Frozen lock"><details class="freeze-details"><summary>${noticeIcon('frozen')}<span>Timer is frozen.</span></summary><div class="notice-body"><p>${action} Playing another match does not automatically unfreeze it.</p>${recorded?`<small>Latest recorded freeze: ${esc(recorded.mapName||'CS2 match')}. This may not be the current cause.</small>`:''}</div></details></aside>`;
  }
  function snowflakeIcon(className='notice-icon'){
    return `<svg class="${esc(className)}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2v20M4.9 4.9l14.2 14.2M2 12h20M4.9 19.1 19.1 4.9M8 4l4 3 4-3M8 20l4-3 4 3M4 8l3 4-3 4M20 8l-3 4 3 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  // Chaster uses Font Awesome 5 Pro Regular jack-o-lantern (U+F30E).
  // Glyph source: https://chaster.app/webfonts/fa-regular-400.svg
  function pumpkinIcon(){
    return `<svg class="locktober-icon" viewBox="0 0 576 512" aria-hidden="true" focusable="false"><path fill="currentColor" transform="translate(0 448) scale(1 -1)" d="M494.59 343.72c52.5 -50 81.4102 -116.66 81.4102 -187.72s-28.9102 -137.72 -81.4102 -187.72c-37.6797 -35.8301 -95.6494 -42.54 -141.09 -16.3105c-2.12988 1.23047 -4.87988 1.08008 -7.41016 -0.389648c-17.1494 -10.3301 -36.71 -15.5801 -58.0898 -15.5801 s-40.9404 5.25 -58.0898 15.5801c-2.5 1.46973 -5.25 1.62012 -7.41016 0.389648c-45.4697 -26.2295 -103.43 -19.5 -141.09 16.2998c-52.5 50.0107 -81.4102 116.671 -81.4102 187.73s28.9102 137.72 81.4102 187.71c39.5596 37.6699 99.5596 42.5205 144.59 14.25 c8.83008 5.86035 18.6104 10.2402 28.8496 13.2305l26.7002 66.7393c3.46973 8.69043 13.6406 12.5605 22.0098 8.37012l39.6006 -19.7998c5.41992 -2.70996 8.83984 -8.25 8.83984 -14.3096v-53.1904c44.7998 26.9297 103.6 21.8496 142.59 -15.2803zM461.47 3.0498 c42.9102 40.8398 66.5303 95.1504 66.5303 152.95s-23.6201 112.11 -66.5303 152.96c-26.0293 24.7998 -69 25.1602 -95.7197 0.910156l-16.5898 -15.0898l-16.1904 15.5293c-24.75 23.8105 -65.1895 23.8105 -89.9395 0l-16.1904 -15.5293l-16.5898 15.0898 c-13.1904 11.9902 -30.3203 17.9697 -47.4404 17.9697c-17.5596 0 -35.0898 -6.30957 -48.2793 -18.8701c-42.9102 -40.8594 -66.5303 -95.1699 -66.5303 -152.97s23.6201 -112.11 66.5195 -152.97c22.2803 -21.25 56.8105 -25.1406 83.9707 -9.5 c17.2197 9.97949 38.75 9.64941 56.1602 -0.830078c19.4395 -11.7197 47.25 -11.7197 66.6895 0c17.3506 10.4199 38.8799 10.8301 56.1602 0.830078c27.0898 -15.6406 61.6904 -11.75 83.9697 9.51953zM249.15 176h-82.3008c-2.84961 0 -4.85938 1.09961 -6 3.33008 c-1.13965 2.22949 -1.13965 4.43945 0 6.66992l41.1504 66.6699c1.13965 2.21973 3 3.33008 5.57031 3.33008c2.56934 0 4.71973 -1.09961 6.42969 -3.33008l41.1504 -66.6699c1.13965 -2.23047 1.13965 -4.4502 0 -6.66992 c-1.14062 -2.21973 -3.15039 -3.33008 -6 -3.33008zM409.15 176h-82.3008c-2.84961 0 -4.85938 1.09961 -6 3.33008c-1.13965 2.22949 -1.13965 4.43945 0 6.66992l41.1504 66.6699c1.13965 2.21973 3 3.33008 5.57031 3.33008c2.56934 0 4.71973 -1.09961 6.42969 -3.33008 l41.1504 -66.6699c1.13965 -2.23047 1.13965 -4.4502 0 -6.66992c-1.14062 -2.21973 -3.15039 -3.33008 -6 -3.33008zM446.55 157.73c12.6699 7.47949 28.1006 -4.76074 23.2402 -18.6406c-5.9502 -17.0303 -12.75 -28.6094 -18.7002 -36.96 c-9.37988 -12.9502 -21.3398 -23.7998 -35.1895 -32.9902c-0.25 8.62012 -7.23047 15.5508 -15.9102 15.5508h-16c-8.83984 0 -16 -7.16016 -16 -16v-21.4805c-23.46 -6.87988 -50.1504 -10.5195 -79.9805 -10.5195c-29.8496 0 -56.5693 3.64941 -80.0195 10.5098v21.4902 c0 8.83984 -7.16016 16 -16 16h-16c-8.7002 0 -15.71 -6.98047 -15.9199 -15.6309c-13.71 9.08008 -25.54 19.79 -34.75 32.5107c-6.12012 8.58984 -13.0205 20.3096 -19.04 37.46c-4.87012 13.8896 10.5596 26.1494 23.2393 18.6699 c32.9404 -19.4404 70.3906 -32.7402 110.471 -38.8398v-18.1807c0 -8.83984 7.16016 -16 16 -16h16c8.83984 0 16 7.16016 16 16v14.2607h0.0195312c58.3799 0 112.721 15.7393 158.54 42.79z"/></svg>`;
  }
  function noticeIcon(kind){
    if(kind==='frozen')return snowflakeIcon();
    const paths={history:'M12 8v5M12 16h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',loss:'M12 3 2 21h20L12 3ZM12 9v5M12 17h.01',hidden:'M3 3l18 18M10 10a3 3 0 0 0 4 4M7 6c-2 1-4 3-5 6 2 5 6 7 10 7 2 0 3 0 5-1M11 5h1c4 0 8 2 10 7-.5 1.5-1 2.5-2 3.5',review:'M6 3h12v18H6V3ZM9 8h6M9 12h6M9 16h3'};
    return `<svg class="notice-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${paths[kind]||paths.history}"/></svg>`;
  }
  function historyConfigured(data){
    return data.readiness?.matchHistoryConfigured===true||data.readiness?.matchHistoryConnected===true;
  }
  function needsFrontSetup(data){return data.role==='wearer'&&data.auth?.signedIn===true&&!historyConfigured(data);}
  function noticesMarkup(data,reviewMarkup=''){
    const notices=[],readiness=data.readiness||{},rows=data.analyses||[];
    notices.push(freezeMarkup(data));
    const latest=rows[0];
    if(latest?.severeLoss===true)notices.push(`<button type="button" class="state-notice notice-loss" data-notice-match="${esc(latest.id)}">${noticeIcon('loss')}<span>Severe loss recorded!</span></button>`);
    if(historyConfigured(data)&&!readiness.matchHistoryConnected){
      notices.push(`<button type="button" class="state-notice notice-history" data-notice-settings>${noticeIcon('history')}<span>Match history needs attention.</span></button>`);
    }
    if(data.lock?.timer?.state==='hidden')notices.push(`<details class="state-notice notice-hidden"><summary>${noticeIcon('hidden')}<span>Timer is hidden.</span></summary><div class="notice-body"><p>Chaster controls timer visibility.</p></div></details>`);
    const disputed=(data.disputes||[]).filter(row=>row.status==='pending'),reviewed=rows.filter(row=>row.actionStatus==='review'||data.session?.config?.manualApproval===true&&row.actionStatus==='pending');
    if(data.lock?.keyholder&&(disputed.length||reviewed.length)){
      const ids=[...new Set([...reviewed.map(row=>row.id),...disputed.map(row=>row.analysisId||row.analysis?.id)].filter(Boolean))];
      const links=ids.filter(id=>rows.some(row=>row.id===id)).map(id=>`<button class="task-match-link" type="button" data-notice-match="${esc(id)}">${esc(rows.find(row=>row.id===id).mapName||'Match')}</button>`).join('');
      notices.push(`<details class="state-notice notice-review" id="reviewNotice"><summary>${noticeIcon('review')}<span>${data.role==='keyholder'?'Match awaiting your review.':'Match awaiting keyholder review.'}</span></summary><div class="notice-body">${reviewMarkup||`<div class="notice-match-links">${links||'<span>Review pending.</span>'}</div>`}</div></details>`);
    }
    return notices.some(Boolean)?`<section class="state-notices" aria-label="Lock notices">${notices.join('')}</section>`:'';
  }
  function pillIcon(kind) {
    const paths = {
      attention: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>',
      test: '<path d="M9 3h6M10 3v5.2L5.4 19.2A2 2 0 0 0 7.2 22h9.6a2 2 0 0 0 1.8-2.8L14 8.2V3"/><path d="M8.2 14h7.6"/>',
      self: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'
    };
    return `<svg class="pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths[kind] || ''}</svg>`;
  }
  function statusBadge(data) {
    const readiness = data?.readiness || {};
    const linked = data?.auth?.signedIn === true;
    const connected = readiness.matchHistoryConnected === true;
    const ready = connected && readiness.resolverOnline === true && readiness.automationEnabled === true;
    const label = !linked ? 'Connect' : !connected ? (historyConfigured(data) ? 'Attention' : 'Setup') : ready ? 'Online' : 'Pending';
    const attention = label === 'Attention';
    const icon = attention ? pillIcon('attention') : '<span class="status-dot" aria-hidden="true"></span>';
    return `<span class="badge ${ready ? 'ready' : 'attention'}${attention ? ' lock-pill attention-pill' : ''}" role="status" aria-label="${esc(label)}">${icon}<span class="pill-label">${esc(label)}</span></span>`;
  }
  function lockPills(data) {
    const pills = [];
    if (data?.selfLock === true) pills.push(lockPill('self', 'Self-Lock', 'Self-lock. You hold this lock yourself.'));
    if (data?.lock?.isTestLock === true) pills.push(lockPill('test', 'Test Lock', 'Test lock'));
    return pills.join('');
  }
  function lockPill(kind, label, description) {
    const cls = kind === 'test' ? 'session-role lock-type test-lock lock-pill' : 'session-role lock-pill self-lock';
    return `<span class="${cls}" role="status" aria-label="${esc(description)}">${pillIcon(kind)}<span class="pill-label">${esc(label)}</span></span>`;
  }
  // Only bots whose server credentials are present. Anything else is omitted.
  function configuredBots(notifications) {
    const source = notifications && typeof notifications === 'object' ? notifications : {};
    return [['steam', source.bot], ['x', source.xBot], ['discord', source.discordBot], ['omerta', source.omertaBot]]
      .filter(([, bot]) => bot?.configured === true).map(([id]) => id);
  }
  function optionsMarkup(data) {
    if(!data.notifications)return '';
    const options=data.notifications.options||{};
    const choices=[['disputes','Dispute updates','Review requests and decisions.'],['processing','Processing failures','When a demo cannot finish.'],['deliveryErrors','Delivery alerts','When a card needs attention.']];
    return `<form id="notificationOptionsForm" class="contract-form notification-options"><div class="section-heading"><h3>My notifications</h3><span class="field-help">Steam · Only for you</span></div><div class="notification-toggles">${choices.map(([key,label,help])=>`<label class="toggle"><input type="checkbox" name="${key}" ${options[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`).join('')}</div><div class="actions"><button type="submit" class="button" ${!data.auth?.signedIn?'disabled':''}>Save notifications</button><span class="field-help">Match cards use the Cards switch above.</span></div></form>`;
  }
  // Older cached main bundles still call this; keep the removed block empty.
  return {matchProgress,queueMarkup,freezeMarkup,noticesMarkup,snowflakeIcon,pumpkinIcon,historyConfigured,needsFrontSetup,optionsMarkup,helpMarkup:()=>'',pillIcon,statusBadge,lockPills,configuredBots};
})();
if(typeof module!=='undefined')module.exports=StrikeExperience;
