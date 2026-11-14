'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalizeContract,buildPunishmentPlan,contractIsTighter}=require('./rules');
const {normalizeExtensionConfiguration,publicMainSession}=require('./extension');
const {buildRoundTape}=require('./parse-demo-worker.cjs');
const {demoMode,MODES}=require('./modes');
const {recordedEvent}=require('./event-tape');
const me='76561198000000001',other='76561198000000002';
const base={gameMode:'premier',mapName:'de_mirage',kills:20,deaths:5,assists:0,mvps:0,headshots:0,result:'win'};
const ev=(event_name,tick,extra={})=>({event_name,tick,is_warmup_period:false,user_steamid:me,user_name:'You',...extra});
test('single rank policy folds creator outcomes and opt-in punishments into one judgement',()=>{
  const contract=normalizeContract({scoring:'rank_v2',dailyTask:{kind:'win'}});
  const loss=buildPunishmentPlan({...base,result:'loss',kills:1,deaths:2,topFragger:false,lossStreak:3,teamKills:1,humiliationDeaths:1,dailyTask:{completed:false}},'balanced',contract);
  const labels=loss.breakdown.map(row=>row.label);
  assert.ok(labels.includes('MATCH · Loss'));assert.ok(labels.includes('MATCH · Negative K/D'));assert.ok(labels.includes('MATCH · 3-match loss streak'));
  assert.ok(labels.includes('MATCH · 1 humiliation death'));assert.ok(labels.includes('MATCH · 1 team kill'));assert.ok(labels.includes('DAILY TASK · win'));
  const win=buildPunishmentPlan({...base,result:'win',topFragger:true},'balanced',contract);
  assert.ok(win.breakdown.some(row=>row.label==='MATCH · Win reward'&&row.seconds===-1800));
  assert.ok(win.breakdown.some(row=>row.label==='MATCH · Top fragger reward'&&row.seconds===-1200));
  const draw=buildPunishmentPlan({...base,result:'tie'},'balanced',contract);
  assert.ok(draw.breakdown.some(row=>row.label==='MATCH · Draw'&&row.seconds===600));
});
test('modern contracts support bounded daily task targets and bottom-fragger penalties',()=>{
  const contract=normalizeContract({scoring:'rank_v2',bottomFraggerEnabled:true,dailyTasks:[{kind:'kills',target:3},{kind:'top_frag',target:2}]});
  assert.deepEqual(contract.dailyTasks.map(task=>[task.kind,task.target]),[['kills',3],['top_frag',2]]);
  const plan=buildPunishmentPlan({ ...base, result:'loss', bottomFragger:true, dailyTasks:[{kind:'kills',completed:false},{kind:'top_frag',completed:false}] },'balanced',contract);
  assert.ok(plan.breakdown.some(row=>row.label==='MATCH · Bottom fragger penalty'&&row.seconds===1200));
  assert.ok(plan.breakdown.some(row=>row.label==='DAILY TASK · kills ×3'&&row.seconds===900));
  assert.ok(plan.breakdown.some(row=>row.label==='DAILY TASK · top frag ×2'&&row.seconds===2400));
  assert.equal(normalizeContract({scoring:'rank_v2',dailyTasks:[{kind:'kills',target:999}]}).dailyTasks[0].target,10);
});
test('v2 accepts switches only, fixes amounts server-side and removes both relief caps',()=>{
  const c=normalizeExtensionConfiguration({scoring:'rank_v2',killCredit:999999,deathTax:0,kickPenaltySeconds:0,coopBonusSeconds:999999,dailyReliefCapSeconds:0,kickPenaltyEnabled:true,coopEnabled:true});
  assert.equal(c.killCredit,150);assert.equal(c.deathTax,180);assert.equal(c.kickPenaltySeconds,600);assert.equal(c.coopBonusSeconds,300);assert.equal(c.dailyReliefCapSeconds,null);
  assert.equal(normalizeExtensionConfiguration({}).dailyReliefCapSeconds,null);
  const p=buildPunishmentPlan(base,'strict',c);
  assert.equal(p.preset,'balanced');assert.ok(p.netSeconds < -1800);
  assert.equal(p.breakdown.reduce((n,e)=>n+e.seconds,0),p.netSeconds);
  assert.throws(()=>normalizeContract({scoring:'rank_v2',coopEnabled:'true'}),/Invalid/);
  assert.throws(()=>normalizeContract({scoring:'rank_v2',enabledModes:['fake']}),/Invalid/);
  assert.equal(contractIsTighter(c,normalizeContract({})),false);
  assert.equal(contractIsTighter({...c,enabledModes:['premier']},c),false);
  assert.equal(contractIsTighter({...c,flashesEnabled:false},c),false);
  assert.equal(contractIsTighter(c,c),true);
});
test('only selected modes count, including verified Wingman and Rush; training is not Premier',()=>{
  for(const [type,mode,name] of [[0,0,'casual'],[0,1,'competitive'],[0,2,'wingman'],[0,5,'retakes'],[0,6,'rush'],[1,0,'armsrace'],[1,2,'deathmatch']])assert.equal(demoMode({game_type:type,game_mode:mode},[],null),name);
  assert.equal(demoMode({game_type:0,game_mode:1},[],{mode:'premier'}),'premier');
  assert.equal(demoMode({game_type:0,game_mode:4},[],{mode:'premier'}),'unknown');
  assert.equal(demoMode({},[],null),'unknown');
  assert.equal(demoMode({},[ev('server_cvar',1,{cvarname:'game_type',cvarvalue:'0'}),ev('server_cvar',2,{cvarname:'game_mode',cvarvalue:'6'})],null),'rush');
  assert.equal(demoMode({},[ev('server_cvar',1,{name:'game_type',value:'0'}),ev('server_cvar',2,{name:'game_mode',value:'6'})],null),'rush');
  assert.equal(demoMode({map_name:'rush_001'},[ev('server_cvar',1,{name:'game_mode',value:'6'})],null),'rush','RUSH servers only send game_mode');
  assert.equal(demoMode({},[ev('server_cvar',1,{name:'game_mode',value:'2'})],null),'unknown');
  const queued={match_making_mode:6,is_matchmaking:true,is_valve_dedicated_server:true};
  assert.equal(demoMode({},[],null,[queued]),'rush');
  assert.equal(demoMode({},[],null,[{...queued,is_valve_dedicated_server:false}]),'unknown');
  assert.equal(demoMode({},[],null,[queued,{...queued,match_making_mode:1}]),'unknown');
  for(const mode of MODES){const stats={...base,gameMode:mode};assert.ok(buildPunishmentPlan(stats,'balanced',{scoring:'rank_v2',enabledModes:[mode]}).netSeconds<0);assert.deepEqual(buildPunishmentPlan(stats,'balanced',{scoring:'rank_v2',enabledModes:[]}).actions,[]);}
  assert.deepEqual(buildPunishmentPlan({...base,gameMode:'unknown'},'balanced',{scoring:'rank_v2'}).actions,[]);
});
test('recorded rounds include combat, effective and team flashes, objectives, and MVP after round end',()=>{
  const events=[ev('round_start',10),ev('player_death',11,{user_steamid:other,attacker_steamid:me,attacker_name:'You',user_name:'Enemy',headshot:true,weapon:'ak47'}),
    ev('player_blind',12,{attacker_steamid:me,user_steamid:other,attacker_team_num:2,user_team_num:3,blind_duration:2}),
    ev('player_blind',13,{attacker_steamid:me,user_steamid:other,attacker_team_num:2,user_team_num:2,blind_duration:3}),
    ev('player_blind',14,{attacker_steamid:me,user_steamid:other,attacker_team_num:2,user_team_num:3,blind_duration:.5}),
    ev('player_blind',15,{attacker_steamid:me,user_steamid:other,blind_duration:3}),
    ev('player_blind',16,{attacker_steamid:me,attacker_team_num:2,user_team_num:2,blind_duration:3}),
    ev('bomb_planted',20),ev('bomb_defused',21),ev('hostage_rescued',22),ev('player_hurt',23,{attacker_steamid:other,dmg_health:15}),ev('round_end',30),ev('round_mvp',31)];
  const [round]=buildRoundTape(events,[],me);
  assert.deepEqual(round.eventCounts,{plants:1,defuses:1,rescues:1,enemyFlashes:1,teamFlashes:1});
  assert.equal(round.events.at(-1).kind,'round_mvp');
  const stats={...base,kills:1,headshots:1,deaths:0,mvps:1,rounds:[round],rank:{source:'demo',mode:'premier',map:'de_mirage',value:25000}};
  const plan=buildPunishmentPlan(stats,'balanced',{scoring:'rank_v2'});
  const feed=plan.roundEvents[0].events;
  assert.equal(feed.find(e=>e.kind==='player_death').seconds,-165);
  assert.equal(feed.find(e=>e.label==='effective flash').seconds,-10);
  assert.equal(feed.find(e=>e.label==='team flash').seconds,40);
  assert.equal(feed.find(e=>e.kind==='hostage_rescued').seconds,-90);
  assert.equal(feed.find(e=>e.kind==='player_hurt').seconds,0);
  const off=buildPunishmentPlan(stats,'balanced',{scoring:'rank_v2',bombEnabled:false,hostageEnabled:false,flashesEnabled:false});
  assert.equal(plan.netSeconds-off.netSeconds,-210);
  assert.equal(recordedEvent(ev('player_blind',1,{is_warmup_period:true}),me),null);
  const publicStats=publicMainSession({},[{stats:{...stats,judgement:plan}}]).analyses[0].stats;
  assert.equal(publicStats.rounds[0].events.length,feed.length);
  assert.equal(publicStats.rounds[0].events[0].seconds,-165);
  assert.ok(!JSON.stringify(publicStats).includes('ownActor'));
  assert.ok(!JSON.stringify(publicStats).includes(me));
});
test('assist feed entries retain the assisting player name',()=>{
  const entry=recordedEvent({event_name:'player_death',tick:4,user_steamid:other,user_name:'Enemy',attacker_steamid:'76561198000000003',attacker_name:'Washed King',assister_steamid:me,assister_name:'You',weapon:'ak47'},me,'You');
  assert.equal(entry.assistName,'You');
  assert.equal(entry.actor,'Washed King');
});
test('bounded feed retains full flash counts for scoring and does not fabricate old event costs',()=>{
  const flashes=Array.from({length:600},(_,i)=>ev('player_blind',i+2,{attacker_steamid:me,user_steamid:other,attacker_team_num:2,user_team_num:3,blind_duration:2}));
  const [r]=buildRoundTape([ev('round_start',1),...flashes,ev('round_end',999)],[],me);
  assert.equal(r.events.length,512);assert.equal(r.eventsTruncated,true);assert.equal(r.eventCounts.enemyFlashes,600);
  const stats={...base,rounds:[r]},p=buildPunishmentPlan(stats,'balanced',{scoring:'rank_v2'});
  assert.equal(p.breakdown.find(e=>e.label.includes('Objectives')).seconds,-6000);
  const old=publicMainSession({},[{stats}]).analyses[0].stats;
  assert.equal(old.rounds[0].events[0].seconds,null);
});

test('the patched demo parser only loads on glibc Linux x64',()=>{
  const fs=require('node:fs');
  const {canUsePatched,PATCHED}=require('./demoparser.cjs');
  const env=(platform,arch,glibc)=>({platform,arch,report:{getReport:()=>({header:{glibcVersionRuntime:glibc}})}});
  assert.equal(canUsePatched(env('linux','x64','2.36')),fs.existsSync(PATCHED));
  assert.equal(canUsePatched(env('linux','x64',undefined)),false,'musl');
  assert.equal(canUsePatched(env('linux','arm64','2.36')),false);
  assert.equal(canUsePatched(env('darwin','x64',undefined)),false);
});
