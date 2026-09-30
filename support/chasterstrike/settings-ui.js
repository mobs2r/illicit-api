'use strict';
window.StrikeSettings = (() => {
  const modes = {premier:'Premier',competitive:'Competitive',wingman:'Wingman'};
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
  const modeNotes={};
  const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function preview(config = {}) {
    const modern=!config.scoring||config.scoring==='rank_v2';
    const preset=modern?'balanced':config.preset||'balanced';
    const bases={merciful:{kill:120,death:120,assist:.35,headshot:15,win:-900,loss:300,mvp:-120,kd:-1200,first:30,multi:30,clutch:120,cap:5400},balanced:{kill:150,death:180,assist:.3,headshot:15,win:-600,loss:600,mvp:-120,kd:-1200,first:60,multi:45,clutch:150,cap:10800},strict:{kill:150,death:300,assist:.25,headshot:10,win:-300,loss:1200,mvp:-60,kd:-600,first:90,multi:30,clutch:120,cap:21600}};
    const base=bases[preset]||bases.balanced;
    const kill=modern?150:config.killCredit??base.kill;
    const rows=[['Win Reward',modern?-1800:base.win],['Defeat',modern?3600:base.loss]];
    if(modern)rows.push(['Draw',600]);
    rows.push(['Kill',-kill],['Death',modern?180:config.deathTax??base.death],['Assist',-kill*(modern?0.3:config.assistFraction??base.assist)],['Headshot',-base.headshot],['MVP',base.mvp],['K/D ≥ 1.5',base.kd],['First Death',base.first],['Multi-Kill',-base.multi],['Clutch Won',-base.clutch]);
    if(modern){
      for(const [key,label,seconds,defaultOn] of [['topFraggerEnabled','Top Fragger',-1200,true],['bottomFraggerEnabled','Bottom Fragger',1200,false],['negativeKdPenaltyEnabled','Negative K/D',900,true],['lossStreakPenaltyEnabled','3-Loss Streak',1800,true],['humiliationPenaltyEnabled','Humiliation Death',300,true],['teamKillPenaltyEnabled','Team Kill',600,true]])if(config[key]??defaultOn)rows.push([label,seconds]);
    } else rows.push(['K/D < 0.75',preset==='merciful'?300:900]);
    const kick=config.kickPenaltyEnabled===true?600:config.kickPenaltyEnabled===false?0:config.kickPenaltySeconds||0;
    const coop=config.coopEnabled===true?300:config.coopEnabled===false?0:config.coopBonusSeconds||0;
    if(kick)rows.push(['Kick Penalty',kick]);
    if(coop)rows.push(['Keyholder Co-Op',-coop]);
    if(modern&&config.bombEnabled!==false)rows.push(['Bomb Plant',-60],['Bomb Defuse',-90]);
    if(modern&&config.hostageEnabled!==false)rows.push(['Hostage Rescue',-90]);
    if(modern&&config.flashesEnabled!==false)rows.push(['Enemy Flash ≥ 1s',-10],['Team Flash',20]);
    const tasks=!modern?[]:Array.isArray(config.dailyTasks)?config.dailyTasks:config.dailyTask?.kind!=='none'&&config.dailyTask?.kind?[config.dailyTask]:[];
    for(const task of tasks){const definition=dailyTaskDefinitions.find(row=>row[0]===task.kind);if(definition)rows.push([`${definition[1]} ×${task.target} · Missed`,dailyTaskPenalty[task.kind]*task.target]);}
    const amount=seconds=>`${seconds<0?'−':'+'}${Number((Math.abs(seconds)/(Math.abs(seconds)>=60?60:1)).toFixed(2))}${Math.abs(seconds)>=60?'m':'s'}`;
    const caps=config.dailyReliefCapSeconds==null?(modern?'Unlimited Relief':'Match Relief Limit −30m'):`Daily Relief Limit ${amount(-config.dailyReliefCapSeconds)}`;
    return `<section class="scoring-preview" aria-label="Contract preview"><div><strong>Contract Preview</strong><small>${config.manualApproval?'Manual Review':'Automatic'}</small></div><p>${escape((config.enabledModes||Object.keys(modes)).map(mode=>modes[mode]||mode).join(' · ')||'No Modes Selected')}</p><div class="scoring-preview-grid">${rows.map(([label,seconds])=>`<span>${escape(label)}<b class="${seconds<0?'relief':'time-added'}">${amount(seconds)}</b></span>`).join('')}${config.clutchFreeze?'<span>Severe Loss <b>Freeze</b></span>':''}</div><p>${caps} · Match Penalty Limit ${amount(base.cap)}${modern||config.scoring==='rank_v1'?' · Penalties Scale With Rank':''}</p></section>`;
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
    const toggle = (key,label,help) => `<label class="toggle"><input name="${key}" type="checkbox" ${values[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`;
    return `${preview(config)}<fieldset class="mode-settings"><legend>Modes</legend><div class="settings-toggles">${Object.entries(modes).map(([key,label])=>`<label class="toggle"><input type="checkbox" name="enabledModes" value="${key}" ${selected.includes(key)?'checked':''}><span><strong>${label}</strong>${modeNotes[key]?`<small>${modeNotes[key]}</small>`:''}</span></label>`).join('')}</div><p class="field-help">Only selected modes count.</p></fieldset>
      <fieldset><legend>Rules</legend><div class="settings-toggles">
      ${toggle('kickPenaltyEnabled','Kick Penalty','+10m for a verified kick.')}
      ${toggle('coopEnabled','Keyholder Co-Op','−5m for verified same-team play with your keyholder.')}
      ${toggle('bombEnabled','Bombs','Plant −1m; defuse −1.5m.')}
      ${toggle('hostageEnabled','Hostages','Rescue −1.5m per recorded rescue.')}
      ${toggle('flashesEnabled','Flashes','Enemy blinded for 1s or more: −10s. Teammate: +20s before rank scaling.')}
      ${toggle('clutchFreeze','Freeze','Freeze on a qualifying severe loss.')}
      ${toggle('topFraggerEnabled','Top Fragger','−20m when you lead your team in kills.')}
      ${toggle('bottomFraggerEnabled','Bottom Fragger','+20m when you finish last on your team in kills.')}
      ${toggle('negativeKdPenaltyEnabled','Negative K/D','+15m when your K/D is below 1.0.')}
      ${toggle('lossStreakPenaltyEnabled','Loss Streak','+30m after three consecutive losses.')}
      ${toggle('humiliationPenaltyEnabled','Humiliation','+5m for knife, Zeus, grenade, or fire deaths.')}
      ${toggle('teamKillPenaltyEnabled','Team Kills','+10m for each verified team kill.')}
      ${toggle('manualApproval','Review','Hold results for manual review.')}
      ${toggle('leaderboardEnabled','Leaderboard','Show match standings and this keyholder’s group leaderboard.')}
      </div></fieldset>
      <fieldset><legend>Daily Tasks</legend><div class="settings-toggles daily-task-options">${dailyTaskDefinitions.map(([kind,label,help])=>{const target=taskMap.get(kind)||1;return `<label class="toggle task-toggle"><input type="checkbox" name="dailyTask_${kind}" ${taskMap.has(kind)?'checked':''}><span><strong>${label}</strong><small>${help} Missed task adds +${Math.round((dailyTaskPenalty[kind]||1800)/60)}m.</small><span class="task-target"><span>Target</span><input type="range" name="dailyTaskTarget_${kind}" min="1" max="10" step="1" value="${target}"><output>${target}</output></span></span></label>`;}).join('')}</div></fieldset>`;
  }
  function read(form) {
    const fields = new FormData(form);
    const dailyTasks = dailyTaskDefinitions.filter(([kind]) => fields.has(`dailyTask_${kind}`)).map(([kind]) => ({kind,target:Math.max(1,Math.min(10,Number(fields.get(`dailyTaskTarget_${kind}`))||1))}));
    return {scoring:'rank_v2',enabledModes:fields.getAll('enabledModes'),...Object.fromEntries(flags.map(key=>[key,fields.has(key)])),dailyTasks,dailyTask:dailyTasks[0] || {kind:'none',target:0}};
  }
  return {render,read,preview,updatePreview};
})();
