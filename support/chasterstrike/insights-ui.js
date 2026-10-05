'use strict';
const StrikeInsights=(()=>{
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const map=v=>v==='de_dust2'?'Dust II':String(v||'CS2').replace(/^(de|cs)_/,'').replace(/\b\w/g,c=>c.toUpperCase());
  const mapIconBase='https://raw.githubusercontent.com/MurkyYT/cs2-map-icons/55d196b3ac675f84012a343b40bb6cfddba2f943/images/';
  const mapIcons=new Set('de_ancient de_anubis de_cache de_cbble de_dust2 de_inferno de_mirage de_nuke de_overpass de_train de_vertigo cs_italy cs_office ar_baggage ar_shoots rush_001'.split(' '));
  const mapBadge=v=>{const key=String(v||'').toLowerCase(),label=map(key);return `<span class="insight-map-name"><span class="insight-map-icon${mapIcons.has(key)?'':' is-fallback'}" aria-hidden="true">${mapIcons.has(key)?`<img src="${mapIconBase}${esc(key)}.png" alt="" width="32" height="32" loading="lazy" decoding="async" referrerpolicy="no-referrer">`:''}<span class="map-icon-fallback">?</span></span><span>${esc(label)}</span></span>`;};
  const amount=v=>v===null?'Hidden':`${v>0?'+':v<0?'−':''}${Math.round(Math.abs(v)/6)/10}m`;
  const tone=v=>v===null?'':v<0?'relief':v>0?'time-added':'';
  const date=v=>v?new Date(v).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}):'—';
  const metric=(label,value,cls='')=>`<div class="insight-metric"><small>${label}</small><strong class="${cls}">${esc(value)}</strong></div>`;
  function markup(s){
    const c=s.coverage,p=s.performanceVisible;
    if(!c.matches)return '<div class="insight-empty"><h3>No matches in this period yet.</h3><p>Your recorded games will appear here.</p></div>';
    const chips=[...s.recent].reverse().map(r=>`<li class="form-${r.result}" title="${esc(map(r.map))} · ${esc(date(r.at))}"><span class="sr-only">${esc(map(r.map))}: </span>${{win:'W',loss:'L',tie:'D'}[r.result]||'—'}</li>`).join('');
    return `<p class="insight-scope">${esc(date(c.from))} – ${esc(date(c.to))} · UTC${c.limited?` · Latest ${c.limit} only`:''}</p><div class="insight-metrics">${metric('Matches',c.matches)}${metric('W / L / D',p?`${s.wins} / ${s.losses} / ${s.draws}`:'Private')}${metric('K / D / A',p?`${s.kills} / ${s.deaths} / ${s.assists}`:'Private')}${metric('Confirmed Relief',amount(s.netSeconds),tone(s.netSeconds))}</div>${s.timeVisible?`<div class="insight-relief"><span>Added <b class="time-added">${amount(s.addedSeconds)}</b></span><span>Removed <b class="relief">${amount(-s.removedSeconds)}</b></span>${s.unconfirmedMatches?`<span>${s.unconfirmedMatches} not fully confirmed</span>`:''}</div>`:''}${p?`<section class="insight-form"><h3>Recent form</h3><ol aria-label="Recent results, oldest to newest">${chips}</ol><div class="insight-trend"><span>Latest ${s.trend.recent.matches} · K/D <b>${s.trend.recent.kd??'—'}</b></span>${s.trend.previous.matches?`<span>Previous ${s.trend.previous.matches} · K/D <b>${s.trend.previous.kd??'—'}</b></span>`:''}</div></section><section><h3>Maps</h3><div class="insight-maps"><table><thead><tr><th scope="col">Map</th><th scope="col">Matches</th><th scope="col">W / L / D</th><th scope="col">K/D</th></tr></thead><tbody>${s.maps.map(m=>`<tr><th scope="row">${mapBadge(m.map)}</th><td>${m.matches}</td><td>${m.wins} / ${m.losses} / ${m.draws}</td><td>${m.kd??'—'}</td></tr>`).join('')}</tbody></table></div></section>`:'<p class="field-help">Performance hidden by your card privacy settings.</p>'}`;
  }
  return {markup};
})();
if(typeof module!=='undefined')module.exports=StrikeInsights;
