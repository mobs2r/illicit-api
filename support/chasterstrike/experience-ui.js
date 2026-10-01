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
    return `<aside class="freeze-banner" aria-label="Frozen lock"><span class="freeze-icon" aria-hidden="true">${icon}</span><details class="freeze-details"><summary>Timer frozen</summary><p>${action} Playing another match does not automatically unfreeze it.</p>${recorded?`<small>Latest recorded freeze: ${esc(recorded.mapName||'CS2 match')}. This may not be the current cause.</small>`:''}</details></aside>`;
  }
  function optionsMarkup(data) {
    if(!data.notifications)return '';
    const options=data.notifications.options||{};
    const choices=[['disputes','Dispute updates','Review requests and decisions.'],['processing','Processing failures','When a demo cannot finish.'],['deliveryErrors','Delivery alerts','When a card needs attention.']];
    return `<form id="notificationOptionsForm" class="contract-form notification-options"><div class="section-heading"><h3>My notifications</h3><span class="field-help">Steam · Only for you</span></div><div class="notification-toggles">${choices.map(([key,label,help])=>`<label class="toggle"><input type="checkbox" name="${key}" ${options[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`).join('')}</div><div class="actions"><button type="submit" class="button" ${!data.auth?.signedIn?'disabled':''}>Save notifications</button><span class="field-help">Match cards use the Cards switch above.</span></div></form>`;
  }
  // Older cached main bundles still call this; keep the removed block empty.
  return {matchProgress,queueMarkup,freezeMarkup,optionsMarkup,helpMarkup:()=>''};
})();
if(typeof module!=='undefined')module.exports=StrikeExperience;
