'use strict';
window.StrikeSettings = (() => {
  const modes = {premier:'Premier',competitive:'Competitive',wingman:'Wingman',rush:'Rush',retakes:'Retakes',armsrace:'Arms Race'};
  const flags = ['kickPenaltyEnabled','coopEnabled','bombEnabled','hostageEnabled','flashesEnabled','clutchFreeze','topFraggerEnabled','negativeKdPenaltyEnabled','lossStreakPenaltyEnabled','humiliationPenaltyEnabled','teamKillPenaltyEnabled','manualApproval','leaderboardEnabled'];
  const modeNotes={rush:'Experimental · current Rush replay format may not parse.'};
  function render(config = {}) {
    const selected = config.enabledModes || ['premier','competitive','wingman','rush'];
    const values = {...config,
      kickPenaltyEnabled: config.kickPenaltyEnabled ?? config.kickPenaltySeconds > 0,
      coopEnabled: config.coopEnabled ?? config.coopBonusSeconds > 0,
      bombEnabled: config.bombEnabled !== false, hostageEnabled: config.hostageEnabled !== false,
      flashesEnabled: config.flashesEnabled !== false, leaderboardEnabled: config.leaderboardEnabled !== false};
    values.dailyTaskKind = ['none','win','positive_kd','top_frag'].includes(config.dailyTask?.kind) ? config.dailyTask.kind : 'none';
    const toggle = (key,label,help) => `<label class="toggle"><input name="${key}" type="checkbox" ${values[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`;
    const taskPreview={none:'No daily task',win:'Win a match · missed task +30m',positive_kd:'Positive K/D · missed task +15m',top_frag:'Top frag once · missed task +20m'}[values.dailyTaskKind];
    return `<section class="scoring-preview" aria-label="Contract preview"><div><strong>Contract preview</strong><small>One rank-scaled policy</small></div><div class="scoring-preview-grid"><span>Win <b class="relief">−30m</b></span><span>Draw <b class="time-added">+10m</b></span><span>Defeat <b class="time-added">+1h</b></span><span>Top frag <b class="relief">−20m</b></span></div><p>${taskPreview}. Higher ranks increase performance penalties.</p></section><fieldset class="mode-settings"><legend>Modes</legend><div class="settings-toggles">${Object.entries(modes).map(([key,label])=>`<label class="toggle"><input type="checkbox" name="enabledModes" value="${key}" ${selected.includes(key)?'checked':''}><span><strong>${label}</strong>${modeNotes[key]?`<small>${modeNotes[key]}</small>`:''}</span></label>`).join('')}
      <label class="toggle unavailable"><input type="checkbox" disabled><span><strong>FACEIT</strong><small>Automatic import needs FACEIT approval. Uploaded demos can be analyzed; this is not an automatic source.</small></span></label></div><p class="field-help">Only selected, identified modes count. Some modes do not provide downloadable demos; selection does not enable recording.</p></fieldset>
      <fieldset><legend>Rules</legend><div class="settings-toggles">
      ${toggle('kickPenaltyEnabled','Kick Penalty','+10m for a verified kick.')}
      ${toggle('coopEnabled','Keyholder Co-Op','−5m for verified same-team play with your keyholder.')}
      ${toggle('bombEnabled','Bombs','Plant −1m; defuse −1.5m.')}
      ${toggle('hostageEnabled','Hostages','Rescue −1.5m per recorded rescue.')}
      ${toggle('flashesEnabled','Flashes','Enemy blinded for 1s or more: −10s. Teammate: +20s before rank scaling.')}
      ${toggle('clutchFreeze','Freeze','Freeze on a qualifying severe loss.')}
      ${toggle('topFraggerEnabled','Top Fragger','−20m when you lead your team in kills.')}
      ${toggle('negativeKdPenaltyEnabled','Negative K/D','+15m when your K/D is below 1.0.')}
      ${toggle('lossStreakPenaltyEnabled','Loss Streak','+30m after three consecutive losses.')}
      ${toggle('humiliationPenaltyEnabled','Humiliation','+5m for knife, Zeus, grenade, or fire deaths.')}
      ${toggle('teamKillPenaltyEnabled','Team Kills','+10m for each verified team kill.')}
      ${toggle('manualApproval','Review','Hold results for manual review.')}
      ${toggle('leaderboardEnabled','Leaderboard','Show match standings and this keyholder’s group leaderboard.')}
      </div></fieldset>
      <fieldset><legend>Daily task</legend><div class="settings-toggles daily-task-options"><label class="toggle"><input type="radio" name="dailyTaskKind" value="none" ${values.dailyTaskKind==='none'?'checked':''}><span><strong>Off</strong><small>No daily task.</small></span></label><label class="toggle"><input type="radio" name="dailyTaskKind" value="win" ${values.dailyTaskKind==='win'?'checked':''}><span><strong>Win a match</strong><small>Missed task adds +30m the next day.</small></span></label><label class="toggle"><input type="radio" name="dailyTaskKind" value="positive_kd" ${values.dailyTaskKind==='positive_kd'?'checked':''}><span><strong>Positive K/D</strong><small>Missed task adds +15m the next day.</small></span></label><label class="toggle"><input type="radio" name="dailyTaskKind" value="top_frag" ${values.dailyTaskKind==='top_frag'?'checked':''}><span><strong>Top frag once</strong><small>Missed task adds +20m the next day.</small></span></label></div><p class="field-help">The keyholder can require one task per day. Existing results stay unchanged.</p></fieldset>`;
  }
  function read(form) {
    const fields = new FormData(form);
    const dailyTaskKind=String(fields.get('dailyTaskKind')||'none');
    return {scoring:'rank_v2',enabledModes:fields.getAll('enabledModes'),...Object.fromEntries(flags.map(key=>[key,fields.has(key)])),dailyTask:{kind:dailyTaskKind}};
  }
  return {render,read};
})();
