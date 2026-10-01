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
    const rows=data.presentation?.queue||[];
    if(!rows.length)return '';
    return `<section class="processing-panel" aria-label="Processing status"><h3>Processing</h3>${rows.map(row=>{
      const label=row.status==='analyzing'?'Downloading / Parsing':row.status==='failed'?'Processing failed':row.status==='expired'?'Demo expired':row.waiting?'Waiting for service':'Queued';
      return `<div class="processing-row">${chip(label,['failed','expired'].includes(row.status)?'is-attention':'')}<span>${row.status==='queued'?'Automatic retry pending':row.status==='analyzing'?'Demo in progress':'Check match history in Settings'}</span></div>`;
    }).join('')}<small class="field-help">Use ↻ to check progress. This page will not reload automatically.</small></section>`;
  }
  function freezeMarkup(data,icon='❄') {
    if(data.lock?.isFrozen!==true)return '';
    const recorded=(data.analyses||[]).find(item=>['applied','partial'].includes(item.actionStatus)&&item.appliedActions?.some(action=>action.name==='freeze'));
    const action=data.selfLock?'Manage the freeze in Chaster.':data.role==='keyholder'?'Unfreeze in Chaster when you decide.':'Your keyholder must unfreeze it in Chaster.';
    return `<aside class="state-notice notice-frozen freeze-banner" aria-label="Frozen lock"><details class="freeze-details"><summary>${noticeIcon('frozen')}<span>Timer frozen</span></summary><div class="notice-body"><p>${action} Playing another match does not automatically unfreeze it.</p>${recorded?`<small>Latest recorded freeze: ${esc(recorded.mapName||'CS2 match')}. This may not be the current cause.</small>`:''}</div></details></aside>`;
  }
  function noticeIcon(kind){
    const paths={frozen:'M12 2v20M2 12h20M5 5l14 14M5 19 19 5M8 3l4 4 4-4M8 21l4-4 4 4',history:'M12 8v5M12 16h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',loss:'M12 3 2 21h20L12 3ZM12 9v5M12 17h.01',hidden:'M3 3l18 18M10 10a3 3 0 0 0 4 4M7 6c-2 1-4 3-5 6 2 5 6 7 10 7 2 0 3 0 5-1M11 5h1c4 0 8 2 10 7-.5 1.5-1 2.5-2 3.5',review:'M6 3h12v18H6V3ZM9 8h6M9 12h6M9 16h3'};
    return `<svg class="notice-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${paths[kind]||paths.history}"/></svg>`;
  }
  function historyConfigured(data){
    return data.readiness?.matchHistoryConfigured===true||data.readiness?.matchHistoryConnected===true;
  }
  function needsFrontSetup(data){return data.role==='wearer'&&data.auth?.signedIn===true&&!historyConfigured(data);}
  function noticesMarkup(data,reviewMarkup=''){
    const notices=[],readiness=data.readiness||{},rows=data.analyses||[];
    if(historyConfigured(data)&&!readiness.matchHistoryConnected){
      notices.push(`<button type="button" class="state-notice notice-history" data-notice-settings>${noticeIcon('history')}<span>Match history needs attention</span></button>`);
    }
    notices.push(freezeMarkup(data));
    const latest=rows[0];
    if(latest?.severeLoss===true)notices.push(`<button type="button" class="state-notice notice-loss" data-notice-match="${esc(latest.id)}">${noticeIcon('loss')}<span>Severe loss recorded</span></button>`);
    if(data.lock?.timer?.state==='hidden')notices.push(`<details class="state-notice notice-hidden"><summary>${noticeIcon('hidden')}<span>Timer hidden</span></summary><div class="notice-body"><p>Chaster controls timer visibility.</p></div></details>`);
    const disputed=(data.disputes||[]).filter(row=>row.status==='pending'),reviewed=rows.filter(row=>row.actionStatus==='review'||data.session?.config?.manualApproval===true&&row.actionStatus==='pending');
    if(data.lock?.keyholder&&(disputed.length||reviewed.length)){
      const ids=[...new Set([...reviewed.map(row=>row.id),...disputed.map(row=>row.analysisId||row.analysis?.id)].filter(Boolean))];
      const links=ids.filter(id=>rows.some(row=>row.id===id)).map(id=>`<button class="task-match-link" type="button" data-notice-match="${esc(id)}">${esc(rows.find(row=>row.id===id).mapName||'Match')}</button>`).join('');
      notices.push(`<details class="state-notice notice-review" id="reviewNotice"><summary>${noticeIcon('review')}<span>${data.role==='keyholder'?'Match awaiting your review':'Match awaiting keyholder review'}</span></summary><div class="notice-body">${reviewMarkup||`<div class="notice-match-links">${links||'<span>Review pending.</span>'}</div>`}</div></details>`);
    }
    return notices.some(Boolean)?`<section class="state-notices" aria-label="Lock notices">${notices.join('')}</section>`:'';
  }
  function optionsMarkup(data) {
    if(!data.notifications)return '';
    const options=data.notifications.options||{};
    const choices=[['disputes','Dispute updates','Review requests and decisions.'],['processing','Processing failures','When a demo cannot finish.'],['deliveryErrors','Delivery alerts','When a card needs attention.']];
    return `<form id="notificationOptionsForm" class="contract-form notification-options"><div class="section-heading"><h3>My notifications</h3><span class="field-help">Steam · Only for you</span></div><div class="notification-toggles">${choices.map(([key,label,help])=>`<label class="toggle"><input type="checkbox" name="${key}" ${options[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`).join('')}</div><div class="actions"><button type="submit" class="button" ${!data.auth?.signedIn?'disabled':''}>Save notifications</button><span class="field-help">Match cards use the Cards switch above.</span></div></form>`;
  }
  // Older cached main bundles still call this; keep the removed block empty.
  return {matchProgress,queueMarkup,freezeMarkup,noticesMarkup,historyConfigured,needsFrontSetup,optionsMarkup,helpMarkup:()=>''};
})();
if(typeof module!=='undefined')module.exports=StrikeExperience;
