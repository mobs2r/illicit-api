'use strict';
window.StrikeSettings = (() => {
  const modes = {premier:'Premier',competitive:'Competitive',wingman:'Wingman',rush:'RUSH'};
  const flags = ['kickPenaltyEnabled','coopEnabled','bombEnabled','hostageEnabled','flashesEnabled','clutchFreeze','topFraggerEnabled','bottomFraggerEnabled','negativeKdPenaltyEnabled','lossStreakPenaltyEnabled','humiliationPenaltyEnabled','teamKillPenaltyEnabled','manualApproval','leaderboardEnabled'];
  const dailyTaskDefinitions = [
    ['win','Win a match','Count wins across matches.'],
    ['positive_kd','Positive K/D','K/D of 1.0 or higher counts.'],
    ['top_frag','Top Fragger','Lead your team in kills.'],
    ['kills','Kills','Count your kills across matches.'],
    ['assists','Assists','Count your assists across matches.'],
    ['headshots','Headshots','Count your headshots across matches.'],
    ['mvps','MVPs','Count round MVPs across matches.'],
    ['clutchesWon','Clutches','Count won clutches across matches.']
  ];
  const dailyTaskPenalty = {win:1800,positive_kd:900,top_frag:1200,kills:300,assists:180,headshots:120,mvps:300,clutchesWon:600};
  const modeNotes={rush:'3v3, 12 rounds.'};
  const amountDefaults={death:180,kill:150,win:1800,draw:600,loss:3600,topFragger:1200,bottomFragger:1200,negativeKd:900,lossStreak:1800,humiliation:300,teamKill:600,kick:600,coop:300,cap:10800,frost:14400};
  const amountFields=[['win','Win','Taken off for a win.'],['loss','Defeat','Added for a loss.'],['draw','Draw','Added for a draw.'],['kill','Kill','Taken off per kill.'],['death','Death','Added per death.'],['topFragger','Top Fragger','Taken off when you top your team.'],['bottomFragger','Bottom Fragger','Added when you finish last.'],['negativeKd','Negative K/D','Added when K/D is below 1.0.'],['lossStreak','Loss Streak','Added after three straight losses.'],['humiliation','Humiliation','Added per knife, Zeus, grenade or fire death.'],['teamKill','Team Kill','Added per team kill.'],['kick','Kick','Added for a verified kick.'],['coop','Keyholder Co-Op','Taken off for co-op with your keyholder.'],['frost','Frost','Added on a severe loss when Freeze is timed.'],['cap','Match Limit','Most time one match can add.']];
  const units={s:1,m:60,h:3600,d:86400};
  const parseDuration=value=>{const text=String(value??'').trim().toLowerCase();if(/^\d+(\.\d+)?$/.test(text))return Number(text);if(!/^(\d+(\.\d+)?\s*[smhd]\s*)+$/.test(text))return NaN;let total=0;for(const [,n,u] of text.matchAll(/(\d+(?:\.\d+)?)\s*([smhd])/g))total+=Number(n)*units[u];return Math.round(total);};
  const formatDuration=seconds=>{let left=Math.round(Math.abs(Number(seconds)||0));if(!left)return '0s';const parts=[];for(const [u,size] of [['d',86400],['h',3600],['m',60],['s',1]])if(left>=size){parts.push(`${Math.floor(left/size)}${u}`);left%=size;}return parts.join(' ');};
  const amountsOf=config=>Object.fromEntries(Object.entries(amountDefaults).map(([key,fallback])=>{const n=parseDuration(config.amounts?.[key]);return [key,Number.isFinite(n)?n:fallback];}));
  const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function preview(config = {}) {
    const modern=!config.scoring||config.scoring==='rank_v2';
    const preset=modern?'balanced':config.preset||'balanced';
    const bases={merciful:{kill:120,death:120,assist:.35,headshot:15,win:-900,loss:300,mvp:-120,kd:-1200,first:30,multi:30,clutch:120,cap:5400},balanced:{kill:150,death:180,assist:.3,headshot:15,win:-600,loss:600,mvp:-120,kd:-1200,first:60,multi:45,clutch:150,cap:10800},strict:{kill:150,death:300,assist:.25,headshot:10,win:-300,loss:1200,mvp:-60,kd:-600,first:90,multi:30,clutch:120,cap:21600}};
    const base=bases[preset]||bases.balanced;
    const a=amountsOf(config);
    const kill=modern?a.kill:config.killCredit??base.kill;
    const rows=[['Win Reward',modern?-a.win:base.win],['Defeat',modern?a.loss:base.loss]];
    if(modern)rows.push(['Draw',a.draw]);
    rows.push(['Kill',-kill],['Death',modern?a.death:config.deathTax??base.death],['Assist',-kill*(modern?0.3:config.assistFraction??base.assist)],['Headshot',-base.headshot],['MVP',base.mvp],['K/D ≥ 1.5',base.kd],['First Death',base.first],['Multi-Kill',-base.multi],['Clutch Won',-base.clutch]);
    if(modern){
      for(const [key,label,seconds,defaultOn] of [['topFraggerEnabled','Top Fragger',-a.topFragger,true],['bottomFraggerEnabled','Bottom Fragger',a.bottomFragger,false],['negativeKdPenaltyEnabled','Negative K/D',a.negativeKd,true],['lossStreakPenaltyEnabled','3-Loss Streak',a.lossStreak,true],['humiliationPenaltyEnabled','Humiliation Death',a.humiliation,true],['teamKillPenaltyEnabled','Team Kill',a.teamKill,true]])if(config[key]??defaultOn)rows.push([label,seconds]);
    } else rows.push(['K/D < 0.75',preset==='merciful'?300:900]);
    const kick=config.kickPenaltyEnabled===true?a.kick:config.kickPenaltyEnabled===false?0:config.kickPenaltySeconds||0;
    const coop=config.coopEnabled===true?a.coop:config.coopEnabled===false?0:config.coopBonusSeconds||0;
    if(kick)rows.push(['Kick Penalty',kick]);
    if(coop)rows.push(['Keyholder Co-Op',-coop]);
    if(modern&&config.bombEnabled!==false)rows.push(['Bomb Plant',-60],['Bomb Defuse',-90]);
    if(modern&&config.hostageEnabled!==false)rows.push(['Hostage Rescue',-90]);
    if(modern&&config.flashesEnabled!==false)rows.push(['Enemy Flash ≥ 1s',-10],['Team Flash',20]);
    const tasks=!modern?[]:Array.isArray(config.dailyTasks)?config.dailyTasks:config.dailyTask?.kind!=='none'&&config.dailyTask?.kind?[config.dailyTask]:[];
    for(const task of tasks){const definition=dailyTaskDefinitions.find(row=>row[0]===task.kind);if(definition)rows.push([`${definition[1]} ×${task.target} · Missed`,dailyTaskPenalty[task.kind]*task.target]);}
    const amount=seconds=>{const size=Math.abs(seconds),[div,unit]=size>=86400?[86400,'d']:size>=7200?[3600,'h']:size>=60?[60,'m']:[1,'s'];return `${seconds<0?'−':'+'}${Number((size/div).toFixed(2))}${unit}`;};
    const freeze=!config.clutchFreeze?'':modern&&config.freezeMode!=='indefinite'?`<span>Severe Loss <b class="time-added">+${escape(formatDuration(a.frost))} frost</b></span>`:'<span>Severe Loss <b>Freeze</b></span>';
    return `<section class="scoring-preview" aria-label="Contract preview"><div><strong>Contract Preview</strong><small>${config.manualApproval?'Manual Review':'Automatic'}</small></div><div class="scoring-preview-grid">${rows.map(([label,seconds])=>`<span>${escape(label)}<b class="${seconds<0?'relief':'time-added'}">${amount(seconds)}</b></span>`).join('')}${freeze}</div></section>`;
  }
  function updatePreview(form) {
    const current=form.querySelector('.scoring-preview');
    if(current)current.outerHTML=preview(read(form));
  }
  function render(config = {}) {
    const selected = config.enabledModes || Object.keys(modes);
    const values = {...config,
      kickPenaltyEnabled: config.kickPenaltyEnabled ?? config.kickPenaltySeconds > 0,
      coopEnabled: config.coopEnabled ?? config.coopBonusSeconds > 0,
      bombEnabled: config.bombEnabled !== false, hostageEnabled: config.hostageEnabled !== false,
      flashesEnabled: config.flashesEnabled !== false, leaderboardEnabled: config.leaderboardEnabled !== false};
    const configuredTasks = Array.isArray(config.dailyTasks) ? config.dailyTasks : config.dailyTask?.kind && config.dailyTask.kind !== 'none' ? [config.dailyTask] : [];
    const taskMap = new Map(configuredTasks.map(task => [task.kind, Math.max(1, Math.min(10, Number(task.target) || 1))]));
    const a = amountsOf(config);
    const minutes = key => formatDuration(a[key]);
    const toggle = (key,label,help) => `<label class="toggle"><input name="${key}" type="checkbox" ${values[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`;
    return `${preview(config)}<fieldset class="mode-settings"><legend>Modes</legend><div class="settings-toggles">${Object.entries(modes).map(([key,label])=>`<label class="toggle"><input type="checkbox" name="enabledModes" value="${key}" ${selected.includes(key)?'checked':''}><span><strong>${label}</strong>${modeNotes[key]?`<small>${modeNotes[key]}</small>`:''}</span></label>`).join('')}</div><p class="field-help">Only selected modes count.</p></fieldset>
      <fieldset><legend>Rules</legend><div class="settings-toggles">
      ${toggle('kickPenaltyEnabled','Kick Penalty',`+${minutes('kick')} for a verified kick.`)}
      ${toggle('coopEnabled','Keyholder Co-Op',`−${minutes('coop')} for verified same-team play with your keyholder.`)}
      ${toggle('bombEnabled','Bombs','Plant −1m; defuse −1.5m.')}
      ${toggle('hostageEnabled','Hostages','Rescue −1.5m per recorded rescue.')}
      ${toggle('flashesEnabled','Flashes','Enemy blinded for 1s or more: −10s. Teammate: +20s before rank scaling.')}
      ${toggle('clutchFreeze','Freeze',config.freezeMode==='indefinite'?'Freeze until your keyholder unfreezes, on a qualifying severe loss.':`Add a ${minutes('frost')} frost on a qualifying severe loss.`)}
      ${toggle('topFraggerEnabled','Top Fragger',`−${minutes('topFragger')} when you lead your team in kills.`)}
      ${toggle('bottomFraggerEnabled','Bottom Fragger',`+${minutes('bottomFragger')} when you finish last on your team in kills.`)}
      ${toggle('negativeKdPenaltyEnabled','Negative K/D',`+${minutes('negativeKd')} when your K/D is below 1.0.`)}
      ${toggle('lossStreakPenaltyEnabled','Loss Streak',`+${minutes('lossStreak')} after three consecutive losses.`)}
      ${toggle('humiliationPenaltyEnabled','Humiliation',`+${minutes('humiliation')} for knife, Zeus, grenade, or fire deaths.`)}
      ${toggle('teamKillPenaltyEnabled','Team Kills',`+${minutes('teamKill')} for each verified team kill.`)}
      ${toggle('manualApproval','Review','Hold results for manual review.')}
      ${toggle('leaderboardEnabled','Leaderboard','Show match standings and this keyholder’s group leaderboard.')}
      </div></fieldset>
      <fieldset><legend>Freeze</legend><div class="settings-toggles"><label class="toggle"><input type="radio" name="freezeMode" value="timed" ${config.freezeMode!=='indefinite'?'checked':''}><span><strong>Timed</strong><small>Adds the Frost amount as time. It ends on its own.</small></span></label><label class="toggle"><input type="radio" name="freezeMode" value="indefinite" ${config.freezeMode==='indefinite'?'checked':''}><span><strong>Until Unfrozen</strong><small>Freezes the lock until your keyholder unfreezes it.</small></span></label></div></fieldset>
      <fieldset><legend>Amounts</legend><div class="settings-amounts">${amountFields.map(([key,label,help])=>`<label class="amount-field"><span><strong>${label}</strong><small>${help}</small></span><input name="amount_${key}" type="text" inputmode="text" autocomplete="off" spellcheck="false" value="${escape(minutes(key))}" placeholder="${escape(formatDuration(amountDefaults[key]))}" aria-label="${label} amount"></label>`).join('')}</div><p class="field-help">Use s, m, h or d, like 90s, 5m, 1h30m or 2d.</p></fieldset>
      <fieldset><legend>Daily Tasks</legend><div class="settings-toggles daily-task-options">${dailyTaskDefinitions.map(([kind,label,help])=>{const target=taskMap.get(kind)||1;return `<label class="toggle task-toggle"><input type="checkbox" name="dailyTask_${kind}" ${taskMap.has(kind)?'checked':''}><span><strong>${label}</strong><small>${help} Missed task adds +${Math.round((dailyTaskPenalty[kind]||1800)/60)}m.</small><span class="task-target"><span>Target</span><input type="range" name="dailyTaskTarget_${kind}" min="1" max="10" step="1" value="${target}"><output>${target}</output></span></span></label>`;}).join('')}</div></fieldset>`;
  }
  function read(form) {
    const fields = new FormData(form);
    const dailyTasks = dailyTaskDefinitions.filter(([kind]) => fields.has(`dailyTask_${kind}`)).map(([kind]) => ({kind,target:Math.max(1,Math.min(10,Number(fields.get(`dailyTaskTarget_${kind}`))||1))}));
    const amounts = Object.fromEntries(amountFields.map(([key]) => [key, String(fields.get(`amount_${key}`) ?? '').trim() || formatDuration(amountDefaults[key])]));
    return {scoring:'rank_v2',amounts,freezeMode:fields.get('freezeMode')==='indefinite'?'indefinite':'timed',enabledModes:fields.getAll('enabledModes'),...Object.fromEntries(flags.map(key=>[key,fields.has(key)])),dailyTasks,dailyTask:dailyTasks[0] || {kind:'none',target:0}};
  }
  return {render,read,preview,updatePreview,parseDuration,formatDuration};
})();
