'use strict';
// Rendering only. No task configuration, evaluation, or lock actions.
const StrikeDailyTasks=(()=>{
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const names={de_mirage:'Mirage',de_dust2:'Dust II',de_inferno:'Inferno',de_nuke:'Nuke',de_ancient:'Ancient',de_anubis:'Anubis',de_overpass:'Overpass',de_train:'Train',de_vertigo:'Vertigo',de_cache:'Cache'};
  const utc=value=>new Date(value).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})+' UTC';
  function matchLink(match,available,label){
    const text=label||`${names[match.map]||String(match.map||'CS2').replace(/^(?:de|cs)_/,'')} · +${match.amount}`;
    return available.has(match.id)?`<button class="task-match-link" type="button" data-task-match="${esc(match.id)}">${esc(text)}</button>`:`<span title="Outside recent match history">${esc(text)}</span>`;
  }
  function task(row,available,historical=false){
    const done=row.state==='complete',missed=row.state==='missed',ratio=Math.min(100,Math.max(0,row.progress/row.target*100));
    return `<details class="daily-task${done?' task-complete':missed?' task-missed':''}"><summary><span class="task-name">${esc(row.label)}</span><span class="task-fraction">${esc(row.progress)} / ${esc(row.target)}</span><span class="task-state">${done?'✓ Complete':missed?'Missed':`${esc(row.remaining)} left`}</span><span class="task-meter" aria-hidden="true"><i style="width:${ratio}%"></i></span></summary><div class="task-detail">
      ${!historical?`<p class="field-help">If missed: +${row.basePenaltySeconds/60}m base · rank scaling applies.</p>`:'<p class="field-help">Recorded result; not an additional time change.</p>'}
      ${row.reviewMatchId?`<p>${matchLink({id:row.reviewMatchId},available,'Review match')}</p>`:''}
      ${row.matches?.length?`<ul class="task-matches">${row.matches.slice(0,20).map(match=>`<li>${matchLink(match,available)}<time datetime="${esc(match.at)}">${esc(utc(match.at))}</time></li>`).join('')}</ul>${row.matches.length>20?`<p class="field-help">${row.matches.length-20} more contributing matches.</p>`:''}`:'<p class="field-help">No contributing matches.</p>'}
      </div></details>`;
  }
  function markup(data,availableIds=[]){
    if(!data.enabled)return '';
    const available=new Set(availableIds),previous=data.previous||{};
    return `<div class="section-heading"><h2>Daily Tasks</h2><span class="task-date">${esc(data.date)} · UTC</span></div><div class="daily-task-grid">${data.tasks.map(row=>task(row,available)).join('')}</div><details class="daily-task-info"><summary>Details</summary><p class="field-help">Deadline: ${esc(utc(data.deadline))}. Progress uses analysis time. Previous-day tasks are checked during a later match analysis, not automatically at midnight.</p><div class="task-previous"><h3>Yesterday · ${esc(previous.date)}</h3>${previous.state==='recorded'?previous.tasks.map(row=>task(row,available,true)).join(''):`<p class="field-help">${previous.state==='no_matches'?'No matches · no task check.':'Awaiting a task check. No result recorded.'}</p>`}</div></details>`;
  }
  return {markup};
})();
if(typeof module!=='undefined')module.exports=StrikeDailyTasks;
