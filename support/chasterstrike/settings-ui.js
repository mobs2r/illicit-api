'use strict';
window.StrikeSettings = (() => {
  const modes = {premier:'Premier',competitive:'Competitive',wingman:'Wingman',rush:'Rush',casual:'Casual',retakes:'Retakes',armsrace:'Arms Race',deathmatch:'Deathmatch'};
  const flags = ['kickPenaltyEnabled','coopEnabled','bombEnabled','hostageEnabled','flashesEnabled','clutchFreeze','manualApproval','leaderboardEnabled'];
  function render(config = {}) {
    const selected = config.enabledModes || ['premier','competitive','wingman','rush'];
    const values = {...config,
      kickPenaltyEnabled: config.kickPenaltyEnabled ?? config.kickPenaltySeconds > 0,
      coopEnabled: config.coopEnabled ?? config.coopBonusSeconds > 0,
      bombEnabled: config.bombEnabled !== false, hostageEnabled: config.hostageEnabled !== false,
      flashesEnabled: config.flashesEnabled !== false, leaderboardEnabled: config.leaderboardEnabled !== false};
    const toggle = (key,label,help) => `<label class="toggle"><input name="${key}" type="checkbox" ${values[key]?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`;
    return `<div class="rank-policy field"><span>Rank-based</span><strong>1× → 2×</strong><small>Higher ranks increase performance penalties. Kills −2.5m; deaths +3m before rank scaling. Relief has no daily or per-match cap. Chaster permissions still apply.</small>${config.scoring!=='rank_v2'?'<small class="policy-notice">Save to enable the new rules for future analyses. Existing results stay unchanged.</small>':''}</div>
      <fieldset class="mode-settings"><legend>Modes</legend><div class="settings-toggles">${Object.entries(modes).map(([key,label])=>`<label class="toggle"><input type="checkbox" name="enabledModes" value="${key}" ${selected.includes(key)?'checked':''}><span><strong>${label}</strong></span></label>`).join('')}
      <label class="toggle unavailable"><input type="checkbox" disabled><span><strong>FACEIT</strong><small>Automatic import needs FACEIT approval. Uploaded demos can be analyzed; this is not an automatic source.</small></span></label></div><p class="field-help">Only selected, identified modes count. Some modes do not provide downloadable demos; selection does not enable recording.</p></fieldset>
      <fieldset><legend>Rules</legend><div class="settings-toggles">
      ${toggle('kickPenaltyEnabled','Kick Penalty','+10m for a verified kick.')}
      ${toggle('coopEnabled','Keyholder Co-Op','−5m for verified same-team play with your keyholder.')}
      ${toggle('bombEnabled','Bombs','Plant −1m; defuse −1.5m.')}
      ${toggle('hostageEnabled','Hostages','Rescue −1.5m per recorded rescue.')}
      ${toggle('flashesEnabled','Flashes','Enemy blinded for 1s or more: −10s. Teammate: +20s before rank scaling.')}
      ${toggle('clutchFreeze','Freeze','Freeze on a qualifying severe loss.')}
      ${toggle('manualApproval','Review','Hold results for manual review.')}
      ${toggle('leaderboardEnabled','Leaderboard','Share results within this keyholder’s group.')}
      </div></fieldset>`;
  }
  function read(form) {
    const fields = new FormData(form);
    return {scoring:'rank_v2',enabledModes:fields.getAll('enabledModes'),...Object.fromEntries(flags.map(key=>[key,fields.has(key)]))};
  }
  return {render,read};
})();
