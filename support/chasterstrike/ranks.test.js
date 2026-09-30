'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rankEvidence, normalizeRank, rankPenalty } = require('./ranks');
const { buildPunishmentPlan, normalizeContract, contractIsTighter } = require('./rules');
const { normalizeExtensionConfiguration, publicMainSession } = require('./extension');
const id = '76561198000000001', map = 'de_nuke';
const demo = (type, value, tick=10) => ({ steamid:id, comp_rank_type:type, rank:value, tick });
const evidence = rows => rankEvidence(rows,id,map,new Set([10,20]));
const rank = (mode,value) => ({source:'demo',mode,map,value});
const stats = {mapName:map,gameMode:'premier',kills:4,deaths:10,assists:2,headshots:1,mvps:1,result:'loss'};

test('demo ranks separate Premier, map Competitive and Wingman, not other players or warmup',()=>{
  for(const [type,mode,value] of [[11,'premier',18000],[6,'competitive',12],[12,'competitive',9],[7,'wingman',5]]){
    const actual=evidence([demo(type,0,1),{...demo(type,30000),steamid:'other'},demo(type,value),demo(type,value+1,20)]);
    assert.deepEqual(actual,{source:'demo',mode,map,value,endValue:value+1});
  }
  for(const rows of [[],[demo(0,12)],[demo(11,null)],[demo(11,'15000')],[demo(6,19)],[demo(11,-1)],[demo(11,Infinity)],[demo(6,3),demo(11,16000,20)]])assert.equal(evidence(rows),null);
  assert.equal(evidence([demo(11,0),demo(11,15000,20)]).value,0,'An end-of-match placement must not invent a starting rating');
  assert.equal(normalizeRank(rank('competitive',12),'de_dust2'),null);
  assert.equal(normalizeRank({...rank('premier',15000),source:'profile'},map),null);
});

test('Valve rank icons are separate for Competitive and Wingman, never fabricated for Premier',()=>{
  const {rankIconUrl}=require('./ranks');
  assert.match(rankIconUrl(rank('competitive',9)),/cs2\/panorama\/images\/icons\/skillgroups\/skillgroup9\.svg$/);
  assert.match(rankIconUrl(rank('wingman',9)),/cs2\/panorama\/images\/icons\/skillgroups\/wingman9\.svg$/);
  assert.match(rankIconUrl(rank('competitive',0)),/skillgroup_none\.svg$/);
  assert.match(rankIconUrl(rank('wingman',0)),/wingman_none\.svg$/);
  for(const value of [null,rank('premier',18000),rank('competitive',19)])assert.equal(rankIconUrl(value),null);
});

test('snapshot property failures do not discard recorded rank or team evidence',()=>{
  const {readSnapshots}=require('./parse-demo-worker.cjs');
  const calls=[];
  const actual=readSnapshots((file,props,ticks,players)=>{calls.push({props,players});if(props.includes('match_making_mode'))throw Error('unsupported');return [{tick:10,steamid:id,...(props.includes('rank')?{rank:9,comp_rank_type:12}:{team_num:3,is_alive:true})}];},'fixture',[10],id);
  assert.equal(actual.failures.length,1);assert.equal(actual.ticks[0].team_num,3);
  assert.equal(evidence(actual.ticks).value,9);assert.equal(calls[0].players,undefined);assert.deepEqual(calls[1].players,[id]);
});

test('explicit unlimited legacy daily cap preserves scoring and requires holder permission to relax',()=>{
  const old=normalizeContract({}),unlimited=normalizeContract({...old,dailyReliefCapSeconds:null});
  assert.equal(normalizeExtensionConfiguration({...old,dailyReliefCapSeconds:null}).dailyReliefCapSeconds,null);
  assert.equal(unlimited.dailyReliefCapSeconds,null);assert.equal(unlimited.scoring,old.scoring);
  assert.equal(contractIsTighter(unlimited,old),false);assert.equal(contractIsTighter(old,unlimited),true);
});

test('modern demo round winner strings and legacy numeric values give identical outcomes',()=>{
  const {buildRoundTape}=require('./parse-demo-worker.cjs');
  for(const [winner,won] of [['T',true],['CT',false],[2,true],[3,false],['unknown',null]]){
    const events=[{event_name:'round_start',tick:10},{event_name:'round_end',tick:20,winner}];
    const ticks=[{tick:10,steamid:id,team_num:2,is_alive:true},{tick:20,steamid:id,team_num:2}];
    assert.equal(buildRoundTape(events,ticks,id,[id])[0].won,won);
  }
});

test('reparsed display repair never reprices or rewrites saved action evidence',()=>{
  const {displayRepair}=require('./repair-display');
  const row={map_name:map,player_steam_id:id,stats:{judgement:{netSeconds:-1800}}};
  const parsed={mapName:map,playerSteamId:id,parserEvidence:{version:2},rank:rank('competitive',9),gameMode:'competitive',result:'win',roundsWon:13,roundsLost:11,rounds:[],judgement:{netSeconds:-9999}};
  const patch=displayRepair(row,parsed);assert.equal(patch.rank.value,9);assert.equal(patch.roundsWon,13);assert.equal(patch.judgement,undefined);assert.equal(row.stats.judgement.netSeconds,-1800);
  assert.equal(displayRepair(row,{...parsed,playerSteamId:'other'}),null);
});

test('rank penalties are monotonic, bounded and require matching demo mode/map',()=>{
  for(const [mode,values] of [['premier',[0,4999,5000,9999,10000,15000,20000,25000,50000]],['competitive',Array.from({length:19},(_,i)=>i)],['wingman',[0,1,6,12,18]]]){
    let previous=1;
    for(const value of values){const p=rankPenalty({...stats,gameMode:mode,rank:rank(mode,value)});assert.ok(p.multiplier>=previous&&p.multiplier<=2);previous=p.multiplier;}
  }
  assert.equal(rankPenalty({...stats,rank:rank('competitive',18)}).multiplier,1);
  assert.equal(rankPenalty({...stats,rank:rank('premier',10000)}).multiplier,1.4);
  assert.equal(rankPenalty({...stats,rank:rank('premier',25000)}).multiplier,2);
});

test('scaling adds only rank performance penalties and keeps fixed kicks, rewards and caps',()=>{
  const low=buildPunishmentPlan({...stats,rank:rank('premier',1)},'balanced',{scoring:'rank_v1',kickPenaltySeconds:600});
  const high=buildPunishmentPlan({...stats,rank:rank('premier',25000),kick:{verified:true}},'balanced',{scoring:'rank_v1',kickPenaltySeconds:600});
  assert.ok(high.netSeconds>low.netSeconds);
  assert.equal(high.breakdown.find(r=>r.label==='MATCH · Confirmed kick').seconds,600);
  assert.deepEqual(high.breakdown.filter(r=>r.seconds<0),low.breakdown.filter(r=>r.seconds<0));
  const capped=buildPunishmentPlan({...stats,deaths:1000,rank:rank('premier',25000)},'balanced',{scoring:'rank_v1'});
  assert.equal(capped.netSeconds,10800);
  assert.equal(capped.breakdown.reduce((sum,r)=>sum+r.seconds,0),capped.netSeconds);
  const legacy=buildPunishmentPlan({...stats,rank:rank('premier',25000)});
  assert.equal(legacy.netSeconds,low.netSeconds,'Old saved contracts are not silently repriced');
});

test('new extension settings use ranks, old saved contracts require Save; disabling ranks is not tighter',()=>{
  assert.equal(normalizeExtensionConfiguration({}).scoring,'rank_v2');
  const old=normalizeExtensionConfiguration({preset:'strict'});
  assert.equal(old.scoring,'legacy');
  const next={...old,scoring:'rank_v1'};
  assert.equal(contractIsTighter(next,old),true);
  assert.equal(contractIsTighter(old,next),false);
  assert.throws(()=>normalizeContract({scoring:'user-made'}),/Invalid/);
});

test('public match ranks are bounded and do not expose parser extras',()=>{
  const p=publicMainSession({},[{stats:{...stats,rank:{...rank('premier',12000),privateValue:'secret'}}}]);
  assert.deepEqual(p.analyses[0].stats.rank,{...rank('premier',12000),endValue:null});
  assert.equal(p.analyses[0].stats.gameMode,'premier');
});
