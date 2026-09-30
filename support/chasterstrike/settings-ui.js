'use strict';
window.StrikeSettings = (() => {
  const modes = {premier:'Premier',competitive:'Competitive',wingman:'Wingman',rush:'Rush'};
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
  const modeNotes={rush:'Experimental · current Rush replay format may not parse.'};
  function render(config = {}) {
    const selected = config.enabledModes || ['premier','competitive','wingman','rush'];
    const values = {...config,
      kickPenaltyEnabled: config.kickPenaltyEnabled ?? config.kickPenaltySeconds > 0,
      coopEnabled: config.coopEnabled ?? config.coopBonusSeconds > 0,
      bombEnabled: config.bombEnabled !== false, hostageEnabled: config.hostageEnabled !== false,
      flashesEnabled: config.flashesEnabled !== false, leaderboardEnabled: config.leaderboardEnabled !== false};
    const configuredTasks = Array.isArray(config.dailyTasks) ? config.dailyTasks : config.dailyTask?.kind && config.dailyTask.kind !== 'none' ? [config.dailyTask] : [];
    const taskMap = new Map(configuredTasks.map(task => [task.kind, Math.max(1, Math.min(10, Number(task.target) || 1))]));
    const toggle = (key,label,help) => `<label class="toggle"><input name="${key}" type="checkbox" ${values[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`;
    const taskPreview = taskMap.size ? [...taskMap].map(([kind,target]) => `${dailyTaskDefinitions.find(row => row[0] === kind)?.[1] || kind} ×${target}`).join(' · ') : 'No daily tasks';
    return `<section class="scoring-preview" aria-label="Contract preview"><div><strong>Contract preview</strong><small>One rank-scaled policy</small></div><div class="scoring-preview-grid"><span>Win <b class="relief">−30m</b></span><span>Draw <b class="time-added">+10m</b></span><span>Defeat <b class="time-added">+1h</b></span><span>Top frag <b class="relief">−20m</b></span></div><p>${taskPreview}. Higher ranks increase performance penalties.</p></section><fieldset class="mode-settings"><legend>Modes</legend><div class="settings-toggles">${Object.entries(modes).map(([key,label])=>`<label class="toggle"><input type="checkbox" name="enabledModes" value="${key}" ${selected.includes(key)?'checked':''}><span><strong>${label}</strong>${modeNotes[key]?`<small>${modeNotes[key]}</small>`:''}</span></label>`).join('')}</div><p class="field-help">Only selected, identified modes count. Some modes do not provide downloadable demos; selection does not enable recording.</p></fieldset>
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
  return {render,read};
})();
