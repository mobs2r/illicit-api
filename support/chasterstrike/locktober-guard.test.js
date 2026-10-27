'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {buildPunishmentPlan}=require('./rules');
const hashes={'rules.js':'3fa503f2da822d817df2a5c21f26eb2d7c687aac548b8720a62302326cacb022','automation.js':'1d587b853fb2cb9f46b9fad35026cdab1219764aa2f15495f09d862325376510','parse-demo-worker.cjs':'321362d26e23a0a0bd3cbd719bf9f50a084e1a063fd71b656d30b6418ff07512','disputes.js':'67da0b612f5f3efc1e401cee65489e7ed26d96e5573ed19741169ec86ff27890'};
const hash=text=>crypto.createHash('sha256').update(text.replace(/\r\n/g,'\n')).digest('hex');
test('Locktober 2026 protected scoring, parsing, automation and dispute code stays byte-for-byte unchanged',()=>{
  for(const [file,expected] of Object.entries(hashes))assert.equal(hash(fs.readFileSync(path.join(__dirname,file),'utf8')),expected,`${file}: do not update this baseline without explicit permission to change lock behavior.`);
  const server=fs.readFileSync(path.join(__dirname,'../../server.js'),'utf8').replace(/\r\n/g,'\n');
  const start=server.indexOf('async function applyChasterStrikeResult('),end=server.indexOf('async function maybeAutoApplyChasterStrikeAnalysis(',start);
  assert.ok(start>0&&end>start);assert.equal(hash(server.slice(start,end)),'5a4939364127ada8ba8bfb5178ce20587d6247b4549d578a7ac75f180e1c30a5');
  const tasksStart=server.indexOf('function chasterStrikeTaskComplete('),tasksEnd=server.indexOf('\nasync function chasterStrikeDashboardPayload(',tasksStart);
  assert.ok(tasksStart>0&&tasksEnd>tasksStart);assert.equal(hash(server.slice(tasksStart,tasksEnd)),'5ab2f1ec5bf88a96f01982e56965cbbe62bf0e8cb49f5a13bf046df09fc47a36');
});
test('offline Locktober scoring fixtures retain exact rewards, penalties and freeze outputs',()=>{
  const base={mapName:'de_mirage',kills:20,deaths:15,assists:5,headshots:10,kdRatio:1.33,roundsWon:13,roundsLost:10,result:'win',gameMode:'competitive'},config={scoring:'rank_v2',clutchFreeze:true};
  for(const [stats,net,actions] of [[base,-2475,[{name:'remove_time',seconds:2475,reason:'CS2 performance reward'}]],[{...base,kills:5,deaths:20,kdRatio:.25,result:'loss',roundsWon:3,roundsLost:13},21450,[{name:'add_time',seconds:21450,reason:'CS2 performance penalty + frost (Severe loss: below 0.60 K/D with 16+ deaths)'}]],[{...base,result:'tie',roundsWon:12,roundsLost:12},-75,[{name:'remove_time',seconds:75,reason:'CS2 performance reward'}]]]){
    const plan=buildPunishmentPlan(stats,'balanced',config);assert.equal(plan.netSeconds,net);assert.deepEqual(plan.actions,actions);
  }
  // The pre-frost freeze stays available as the indefinite opt-in.
  const indefinite=buildPunishmentPlan({...base,kills:5,deaths:20,kdRatio:.25,result:'loss',roundsWon:3,roundsLost:13},'balanced',{...config,freezeMode:'indefinite'});
  assert.equal(indefinite.netSeconds,7050);assert.deepEqual(indefinite.actions,[{name:'add_time',seconds:7050,reason:'CS2 performance penalty'},{name:'freeze',reason:'Severe loss: below 0.60 K/D with 16+ deaths'}]);
});
