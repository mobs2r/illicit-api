'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {normalizeExtensionConfiguration}=require('./extension');
const {MODERN_OUTCOMES}=require('./rules');
const context={window:{}};
vm.runInNewContext(fs.readFileSync(require.resolve('./settings-ui.js'),'utf8'),context);
const {preview}=context.window.StrikeSettings;
test('contract preview reflects enabled rules and per-target task penalties without changing saved config',()=>{
  const config=normalizeExtensionConfiguration({scoring:'rank_v2',topFraggerEnabled:false,bottomFraggerEnabled:true,bombEnabled:false,hostageEnabled:false,flashesEnabled:false,negativeKdPenaltyEnabled:false,humiliationPenaltyEnabled:false,lossStreakPenaltyEnabled:false,teamKillPenaltyEnabled:false,coopEnabled:true,kickPenaltyEnabled:false,dailyTasks:[{kind:'kills',target:4}],enabledModes:['wingman']});
  const before=JSON.stringify(config),html=preview(config);
  assert.doesNotMatch(html,/>Wingman<|Bomb Plant|Top Fragger|Hostage Rescue|Team Flash|Negative K\/D|Humiliation Death|3-Loss Streak|Team Kill|Kick Penalty/);
  assert.doesNotMatch(html,/Unlimited Relief|Match Penalty Limit|Penalties Scale With Rank/);
  assert.match(html,new RegExp(`Bottom Fragger<b class="time-added">\\+${MODERN_OUTCOMES.bottomFraggerPenaltySeconds/60}m`));
  assert.match(html,new RegExp(`Kills ×4 · Missed<b class="time-added">\\+${config.dailyTasks[0].penaltySeconds*4/60}m`));
  assert.match(html,/Keyholder Co-Op<b class="relief">−5m/);
  assert.equal(JSON.stringify(config),before);
});
test('legacy previews use saved values, never display modern outcomes or objectives',()=>{
  const html=preview(normalizeExtensionConfiguration({scoring:'legacy',preset:'strict',killCredit:60,deathTax:240,assistFraction:.5,dailyReliefCapSeconds:900}));
  assert.match(html,/Win Reward<b class="relief">−5m/);
  assert.match(html,/Kill<b class="relief">−1m/);assert.match(html,/Death<b class="time-added">\+4m/);
  assert.match(html,/Assist<b class="relief">−30s/);
  assert.doesNotMatch(html,/Daily Relief Limit|Match Relief Limit|Match Penalty Limit/);
  assert.doesNotMatch(html,/Top Fragger|Bomb Plant|Draw<b|Scale With Rank/);
});
