'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {buildPunishmentPlan,normalizeContract,contractIsTighter,parseDuration,formatDuration,MODERN_AMOUNTS}=require('./rules');
const {normalizeExtensionConfiguration}=require('./extension');
const {editableConfiguration}=require('./workspace');

const base={mapName:'de_mirage',kills:20,deaths:15,assists:5,headshots:10,kdRatio:1.33,roundsWon:13,roundsLost:10,result:'win',gameMode:'competitive'};
const severe={...base,kills:5,deaths:20,kdRatio:.25,result:'loss',roundsWon:3,roundsLost:13};
const v2=extra=>({scoring:'rank_v2',...extra});
const frostLine=plan=>plan.breakdown.find(row=>row.label.startsWith('MATCH · Frost'));

test('durations read as seconds or with s, m, h and d',()=>{
  assert.equal(parseDuration(90),90);assert.equal(parseDuration('90'),90);assert.equal(parseDuration('90s'),90);
  assert.equal(parseDuration('5m'),300);assert.equal(parseDuration('1.5h'),5400);assert.equal(parseDuration('1h30m'),5400);
  assert.equal(parseDuration(' 2d 4h '),187200);
  for(const bad of ['','h','5w','-5m','5m-','1e3',null,true])assert.ok(Number.isNaN(parseDuration(bad)),String(bad));
  assert.equal(formatDuration(0),'0s');assert.equal(formatDuration(5400),'1h 30m');assert.equal(formatDuration(-90061),'1d 1h 1m 1s');
});

test('v2 amounts default to the old fixed values and accept keyholder durations',()=>{
  const plain=normalizeContract(v2());
  assert.deepEqual([plain.amounts.loss,plain.amounts.win,plain.killCredit,plain.deathTax,plain.amounts.cap,plain.amounts.frost,plain.freezeMode],[3600,1800,150,180,10800,14400,'timed']);
  const custom=normalizeContract(v2({amounts:{loss:'2h',win:'10m',death:'5m',kill:'1m',frost:'1d'},kickPenaltyEnabled:true,amounts2:'ignored'}));
  assert.deepEqual([custom.amounts.loss,custom.amounts.win,custom.deathTax,custom.killCredit,custom.amounts.frost,custom.kickPenaltySeconds],[7200,600,300,60,86400,600]);
  assert.deepEqual(normalizeContract(custom),custom,'Saved contracts round-trip');
  for(const amounts of [{death:'2d'},{frost:'1m'},{cap:'31d'},{loss:'soon'},{kill:-1}])assert.throws(()=>normalizeContract(v2({amounts})),/Invalid contract amount/,JSON.stringify(amounts));
  assert.throws(()=>normalizeContract(v2({freezeMode:'forever'})),/Invalid contract freezeMode/);
  const plan=buildPunishmentPlan({...base,result:'loss',kills:10,deaths:10,assists:0,headshots:0,mvps:0},'balanced',v2({amounts:{loss:'2h',death:'5m',kill:'1m'},negativeKdPenaltyEnabled:false,topFraggerEnabled:false}));
  assert.equal(plan.breakdown.find(row=>row.label==='MATCH · Loss').seconds,7200);
  assert.equal(plan.breakdown.find(row=>row.label==='MATCH · 10 deaths').seconds,3000);
  assert.equal(plan.breakdown.find(row=>row.label==='MATCH · 10 kills').seconds,-600);
});

test('a severe loss adds a timed frost unless the keyholder picks an indefinite freeze',()=>{
  const timed=buildPunishmentPlan(severe,'balanced',v2({clutchFreeze:true,amounts:{frost:'6h'}}));
  assert.equal(timed.actions.some(action=>action.name==='freeze'),false,'No open-ended freeze by default');
  assert.equal(frostLine(timed).seconds,21600);assert.match(frostLine(timed).label,/Frost 6h · Severe loss/);
  assert.equal(timed.actions.length,1);assert.equal(timed.actions[0].name,'add_time');assert.equal(timed.actions[0].seconds,timed.netSeconds);
  assert.equal(timed.breakdown.reduce((sum,row)=>sum+row.seconds,0),timed.netSeconds);
  assert.ok(timed.netSeconds>10800,'Frost sits on top of the match limit');
  const indefinite=buildPunishmentPlan(severe,'balanced',v2({clutchFreeze:true,freezeMode:'indefinite'}));
  assert.ok(indefinite.actions.some(action=>action.name==='freeze'));assert.equal(frostLine(indefinite),undefined);
  assert.equal(frostLine(buildPunishmentPlan(severe,'balanced',v2())),undefined,'Freeze stays opt-in');
  assert.ok(buildPunishmentPlan(severe,'strict',{clutchFreeze:true}).actions.some(action=>action.name==='freeze'),'Legacy contracts keep their behavior');
});

test('the severe-loss cliff fits Wingman and RUSH',()=>{
  const short={...severe,kills:2,deaths:10,kdRatio:.2};
  const frosted=mode=>Boolean(frostLine(buildPunishmentPlan({...short,gameMode:mode},'balanced',v2({clutchFreeze:true,enabledModes:['competitive','wingman','rush']}))));
  assert.equal(frosted('competitive'),false);assert.equal(frosted('wingman'),true);assert.equal(frosted('rush'),true);
  assert.equal(Boolean(frostLine(buildPunishmentPlan({...short,deaths:7,gameMode:'rush'},'balanced',v2({clutchFreeze:true,enabledModes:['rush']})))),false);
});

test('a wearer can only tighten amounts and the freeze mode',()=>{
  const wearer={role:'wearer',userId:'w',session:{sessionId:'s',lock:{_id:'l',user:{_id:'w'},keyholder:{_id:'h'}}}};
  const previous=normalizeExtensionConfiguration(v2({clutchFreeze:true}));
  for(const [key,,,,kind] of MODERN_AMOUNTS){
    const looser={...previous,amounts:{...previous.amounts,[key]:kind==='penalty'?Math.max(0,previous.amounts[key]-60):previous.amounts[key]+60}};
    if(looser.amounts[key]!==previous.amounts[key])assert.equal(contractIsTighter(looser,previous),false,key);
  }
  assert.equal(contractIsTighter({...previous,amounts:{...previous.amounts,loss:'2h',win:'5m'}},previous),true);
  const indefinite=normalizeExtensionConfiguration({...previous,freezeMode:'indefinite'});
  assert.equal(contractIsTighter(indefinite,previous),true);assert.equal(contractIsTighter(previous,indefinite),false);
  assert.throws(()=>editableConfiguration(wearer,previous,{...previous,amounts:{...previous.amounts,loss:'1m'}}),{statusCode:403});
  assert.throws(()=>editableConfiguration(wearer,previous,{...previous,amounts:{...previous.amounts,loss:'8d'}}),{statusCode:400,message:/Defeat must be between 0s and 7d/});
  assert.equal(editableConfiguration(wearer,previous,{...previous,amounts:{...previous.amounts,loss:'2h'}}).amounts.loss,7200);
});

test('settings show and read amounts in units',()=>{
  const context={window:{},FormData:class{constructor(form){this.form=form;}has(key){return this.form.has(key);}get(key){return this.form.get(key);}getAll(key){return this.form.getAll(key);}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('./settings-ui.js'),'utf8'),context);
  const ui=context.window.StrikeSettings;
  const config=normalizeExtensionConfiguration(v2({clutchFreeze:true,amounts:{loss:'2h',frost:'1d',win:'45m'}}));
  const html=ui.render(config);
  assert.match(html,/name="amount_loss"[^>]*value="2h"/);assert.match(html,/name="amount_frost"[^>]*value="1d"/);
  assert.match(html,/Defeat<b class="time-added">\+2h/);assert.match(html,/Win Reward<b class="relief">−45m/);
  assert.match(html,/Severe Loss <b class="time-added">\+1d frost/);
  const fields=new Map([['amount_loss','90m'],['amount_frost',''],['freezeMode','indefinite']]);
  const read=ui.read({has:key=>fields.has(key),get:key=>fields.get(key)??null,getAll:()=>[]});
  assert.equal(read.amounts.loss,'90m');assert.equal(read.amounts.frost,'4h');assert.equal(read.freezeMode,'indefinite');
  assert.equal(normalizeExtensionConfiguration(read).amounts.loss,5400);
  assert.match(ui.preview(normalizeExtensionConfiguration(read)),/Severe Loss <b>Freeze<\/b>|Defeat<b class="time-added">\+90m/);
});
