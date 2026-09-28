'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {participants,editableConfiguration,createWorkspace}=require('./workspace');
const {normalizeExtensionConfiguration,publicMainSession}=require('./extension');
const {matchEvidence}=require('./parse-demo-worker.cjs');
const {buildPunishmentPlan}=require('./rules');
const wearer={role:'wearer',userId:'w',session:{sessionId:'s',lock:{_id:'l',user:{_id:'w'},keyholder:{_id:'h'}}}};

test('shared settings writer merges under lock, checks permissions and rolls back rejected changes',async()=>{
  let current=normalizeExtensionConfiguration({}),released=0,saved=0;
  const queries=[],steam='76561198000000001';
  const client={query:async(sql,args)=>{queries.push([sql,args]);if(sql.startsWith('SELECT config'))return {rows:[{config:current}]};if(sql.startsWith('INSERT'))current=JSON.parse(args[2]);return {rows:[]};},release:()=>released++};
  const workspace=createWorkspace({pool:{connect:async()=>client,query:async()=>({rows:[{steam_id:steam}]})},accountForChaster:async()=>null,saveSession:async()=>saved++});
  const holder={...structuredClone(wearer),role:'keyholder',userId:'h'};
  await workspace.saveSettings(holder,previous=>({...previous,coopEnabled:true}),steam);
  await workspace.saveSettings(holder,previous=>({...previous,kickPenaltyEnabled:true}),steam);
  assert.equal(current.coopEnabled,true);assert.equal(current.kickPenaltyEnabled,true);assert.equal(saved,2);
  assert.ok(queries.some(([sql])=>sql.includes('pg_advisory_xact_lock')));
  await assert.rejects(workspace.saveSettings(structuredClone(wearer),previous=>({...previous,kickPenaltyEnabled:false}),steam),/Only your keyholder/);
  assert.equal(queries.at(-1)[0],'ROLLBACK');assert.equal(released,3);assert.equal(current.kickPenaltyEnabled,true);
  const count=queries.length;await assert.rejects(workspace.saveSettings(holder,{},'76561198000000002'),/Connect Steam/);assert.equal(queries.length,count);
});
test('lock net time accepts both signs and zero, never invents totals from incomplete history',()=>{
  for(const value of [-600,0,3600])assert.equal(publicMainSession(wearer,[],{netTimeSeconds:value}).netTimeSeconds,value);
  for(const value of [undefined,null,'600',Infinity,NaN])assert.equal(publicMainSession(wearer,[],{netTimeSeconds:value}).netTimeSeconds,null);
  assert.equal(publicMainSession(wearer,[{planned_actions:[{name:'remove_time',seconds:1000}]}]).netTimeSeconds,null);
});
test('test lock flag uses Chaster viewer data, never lock titles or an absent flag',()=>{
  for(const isTestLock of [true,false])assert.equal(publicMainSession({...wearer,lockForUser:{isTestLock}}).lock.isTestLock,isTestLock);
  for(const isTestLock of [undefined,null,'true','false',0,1])assert.equal(publicMainSession({...wearer,lockForUser:{title:'Test Lock',isTestLock}}).lock.isTestLock,null);
  const source=structuredClone(wearer);source.session.lock.isTestLock=true;
  assert.equal(publicMainSession(source).lock.isTestLock,null);
  source.lockForUser={isTestLock:false};
  assert.equal(publicMainSession(source).lock.isTestLock,false);
});
test('timer uses only viewer-permitted data and never falls back to the complete lock',()=>{
  const source=structuredClone(wearer);
  source.session.lock.endDate='2099-01-01T00:00:00Z';
  const endDate=new Date(Date.now()+3600000).toISOString();
  for(const allowed of [false,undefined,null]){
    source.lockForUser={endDate,isAllowedToViewTime:allowed,isFrozen:true,frozenAt:'2026-01-01T00:00:00Z'};
    const lock=publicMainSession(source).lock;
    assert.equal(lock.endDate,null);
    assert.deepEqual(lock.timer,{state:'hidden',remainingSeconds:null});
    assert.equal(lock.frozenAt,undefined);
  }
  source.lockForUser={isAllowedToViewTime:true};
  assert.deepEqual(publicMainSession(source).lock.timer,{state:'unavailable',remainingSeconds:null});
  source.lockForUser.endDate=endDate;
  const timer=publicMainSession(source).lock.timer;
  assert.equal(timer.state,'active');assert.ok(timer.remainingSeconds>=3598&&timer.remainingSeconds<=3600);
  source.lockForUser.endDate='bad-date';
  assert.equal(publicMainSession(source).lock.endDate,null);
  source.lockForUser.endDate='2020-01-01T00:00:00Z';
  assert.equal(publicMainSession(source).lock.timer.remainingSeconds,0);
});
test('frozen timer uses the freeze instant, including past end dates and missing freeze timestamps',()=>{
  const source={...wearer,lockForUser:{isAllowedToViewTime:true,isFrozen:true,endDate:'2026-01-02T00:00:00Z',frozenAt:'2026-01-01T00:00:00Z'}};
  assert.deepEqual(publicMainSession(source).lock.timer,{state:'frozen',remainingSeconds:86400});
  source.lockForUser.frozenAt=null;
  assert.deepEqual(publicMainSession(source).lock.timer,{state:'frozen',remainingSeconds:null});
});
test('elapsed lock time uses viewer-visible start and actual unlock dates, not the countdown end date',()=>{
  const now=Date.now(),startDate=new Date(now-86400000).toISOString();
  const source={...wearer,lockForUser:{status:'locked',startDate,isFrozen:true,isAllowedToViewTime:false,endDate:'2099-01-01T00:00:00Z'}};
  const active=publicMainSession(source).lock;
  assert.equal(active.timer.state,'hidden');assert.equal(active.elapsed.state,'running');
  assert.ok(active.elapsed.seconds>=86400&&active.elapsed.seconds<=86402);
  source.lockForUser={status:'unlocked',startDate:'2026-01-01T00:00:00Z',unlockedAt:'2026-01-03T00:00:00Z'};
  assert.deepEqual(publicMainSession(source).lock.elapsed,{state:'stopped',seconds:172800});
  source.lockForUser={status:'locked'};
  assert.deepEqual(publicMainSession(source).lock.elapsed,{state:'unavailable',seconds:null});
  source.lockForUser={status:'locked',startDate:'2099-01-01T00:00:00Z'};
  assert.equal(publicMainSession(source).lock.elapsed.seconds,null);
  source.lockForUser={status:'unlocked',startDate};
  assert.equal(publicMainSession(source).lock.elapsed.seconds,null);
});
test('holder links use verified Steam, the current visible holder, and a public Omerta UID',()=>{
  const source={...wearer,lockForUser:{keyholder:{_id:'h',username:'Holder Name'}}};
  const context={holder:{steamId:'76561198000000002',omertaUid:'42'}};
  assert.deepEqual(publicMainSession(source,[],context).holderLinks,{
    steam:'https://steamcommunity.com/profiles/76561198000000002',chaster:'https://chaster.app/user/Holder%20Name',omerta:'https://omerta.chat/?id=42'
  });
  assert.equal(publicMainSession(source,[],{holder:{...context.holder,omertaUid:null}}).holderLinks.omerta,null);
  assert.equal(publicMainSession(source,[],{holder:{...context.holder,omertaUid:'42&admin=1'}}).holderLinks.omerta,null);
  const noSteam=publicMainSession(source,[],{holder:{steamId:'javascript:alert(1)'}}).holderLinks;
  assert.equal(noSteam.steam,null);
  assert.equal(noSteam.chaster,'https://chaster.app/user/Holder%20Name');
  assert.equal(publicMainSession({...source,lockForUser:{}},[],context).holderLinks,null);
  assert.equal(publicMainSession({...source,lockForUser:{keyholder:{_id:'stranger'}}},[],context).holderLinks,null);
  const solo=structuredClone(source);delete solo.session.lock.keyholder;
  assert.equal(publicMainSession(solo,[],context).holderLinks,null);
});
test('holder Omerta lookup is exact, parameterized and excludes deleted profiles',async()=>{
  let account='holder-account', queries=0;
  const workspace=createWorkspace({pool:{query:async(sql,args)=>{
    if(sql.includes('FROM players')){queries++;assert.match(sql,/deleted_at IS NULL/);assert.deepEqual(args,['holder-account']);return {rows:[{uid:'42'}]};}
    if(sql.includes('steam_id FROM'))return {rows:args[0]==='h'?[{steam_id:'76561198000000002'}]:[]};
    return {rows:[]};
  }},accountForChaster:async(_,id,lockId)=>{
    if(id==='h'&&lockId===null)return account;
    return null;
  },linkedSteamId:async()=>null});
  assert.deepEqual((await workspace.decorate(structuredClone(wearer))).holder,{steamId:'76561198000000002',omertaUid:'42'});
  account=null;
  assert.equal((await workspace.decorate(structuredClone(wearer))).holder.omertaUid,null);
  assert.equal(queries,1);
});
test('wearer and holder identities are distinct and only authenticated participants qualify',()=>{
  assert.equal(participants(wearer).actor,'w');
  assert.equal(participants({...wearer,role:'keyholder',userId:'h'}).actor,'h');
  for(const userId of ['h','stranger',''])assert.throws(()=>participants({...wearer,userId}),{statusCode:403});
  assert.throws(()=>participants({...wearer,role:'keyholder'}),{statusCode:403});
});
test('wearer cannot reduce kick penalties, enable more relief or disable review',()=>{
  const config=normalizeExtensionConfiguration({kickPenaltySeconds:600,coopBonusSeconds:60,manualApproval:true});
  for(const patch of [{kickPenaltySeconds:0},{coopBonusSeconds:900},{manualApproval:false}])assert.throws(()=>editableConfiguration(wearer,config,{...config,...patch}),{statusCode:403});
  assert.equal(editableConfiguration(wearer,config,{...config,kickPenaltySeconds:1200}).kickPenaltySeconds,1200);
  assert.equal(editableConfiguration({...wearer,role:'keyholder',userId:'h'},config,{...config,kickPenaltySeconds:0}).kickPenaltySeconds,0);
  const solo=structuredClone(wearer);delete solo.session.lock.keyholder;
  assert.equal(editableConfiguration(solo,config,{...config,manualApproval:false}).manualApproval,false);
});
test('kick evidence excludes ordinary disconnects, warmup, wrong player and post-match events',()=>{
  const id='76561198000000001';
  const event={event_name:'player_disconnect',user_steamid:id,reason:157,tick:50,is_warmup_period:false};
  const end={event_name:'cs_win_panel_match',tick:100};
  assert.equal(matchEvidence([event,end],[],id).kick.verified,true);
  for(const patch of [{reason:29},{reason:2},{is_warmup_period:true},{is_warmup_period:undefined},{user_steamid:'76561198000000002'},{tick:101}])assert.equal(matchEvidence([{...event,...patch},end],[],id).kick.verified,false);
});
test('Co-Op requires sustained same-team evidence and never rewards a kicked match',()=>{
  const id='76561198000000001',other='76561198000000002';
  const events=[1,2,3,4].map(tick=>({event_name:'round_start',tick,is_warmup_period:false}));
  const ticks=events.flatMap(e=>[{tick:e.tick,steamid:id,team_num:2},{tick:e.tick,steamid:other,team_num:2}]);
  assert.deepEqual(matchEvidence(events,ticks,id).teammates,[other]);
  assert.deepEqual(matchEvidence(events,ticks.map(t=>t.steamid===other?{...t,team_num:3}:t),id).teammates,[]);
  const stats={kills:8,deaths:8,result:'loss',gameMode:'competitive',coop:{verified:true}};
  const base=buildPunishmentPlan(stats,'balanced',{coopBonusSeconds:0});
  assert.equal(buildPunishmentPlan(stats,'balanced',{coopBonusSeconds:300}).netSeconds,base.netSeconds-300);
  assert.equal(buildPunishmentPlan({...stats,kick:{verified:true}},'balanced',{kickPenaltySeconds:600,coopBonusSeconds:300}).netSeconds,base.netSeconds+600);
});
test('payload hides roster IDs and raw evidence from group viewers',()=>{
  const payload=publicMainSession(wearer,[{stats:{teammates:['private-id'],automation:{extensionSessionId:'private-session'},kills:10}}]);
  assert.equal(JSON.stringify(payload).includes('private-'),false);
});
test('existing Omerta Steam link is recognized without a browser login; mismatched direct links fail closed',async()=>{
  let direct=[];
  const workspace=createWorkspace({pool:{query:async()=>({rows:direct})},accountForChaster:async()=> 'account',linkedSteamId:async()=> '76561198000000001'});
  assert.equal(await workspace.steamIdentity('w','l'),'76561198000000001');
  direct=[{steam_id:'76561198000000002'}];
  await assert.rejects(workspace.steamIdentity('w','l'),{statusCode:409});
});
test('Steam callback rejects expired, missing or substituted state without verifying or storing',async()=>{
  let calls=0;
  const workspace=createWorkspace({verifyOpenId:async()=>calls++});
  for(const entry of [null,{expires:Date.now()-1,nonce:'x',callback:'url'},{expires:Date.now()+10000,nonce:'different',callback:'url'}]){
    const res={setHeader(){},status(code){this.code=code;return this;},type(){return this;},send(){return this;}};
    await workspace.callback({session:{strikeLogin:entry},query:{strikeState:'x','openid.return_to':'url'}},res);
    assert.equal(res.code,401);
  }
  assert.equal(calls,0);
});
test('Steam callback binds the verified actor, never the wearer when the actor is a keyholder',async()=>{
  const writes=[];
  const workspace=createWorkspace({
    pool:{query:async(sql,args)=>{
      if(sql.startsWith('INSERT')){writes.push(args);return {rows:[{steam_id:args[1]}]};}
      return {rows:[]};
    }},
    accountForChaster:async()=>null,owner:async()=>null,
    verifyOpenId:async()=> '76561198000000002'
  });
  const req={session:{strikeLogin:{expires:Date.now()+10000,nonce:'n',callback:'url',who:{actor:'h',wearer:'w',lockId:'l'}}},query:{strikeState:'n','openid.return_to':'url'}};
  const res={setHeader(){},status(code){this.code=code;return this;},type(){return this;},send(value){this.body=value;return this;}};
  await workspace.callback(req,res);
  assert.deepEqual(writes,[['h','76561198000000002']]);
  assert.match(res.body,/Connected/);
  assert.equal(req.session.strikeLogin,undefined);
});
test('Steam callback cannot replace an existing identity or a previously connected match account',async()=>{
  for(const direct of [true,false]){
    let writes=0;
    const workspace=createWorkspace({pool:{query:async(sql)=>{
      if(sql.startsWith('INSERT'))writes++;
      if(sql.includes(direct?'chasterstrike_steam_identities':'chasterstrike_steam_connections'))return {rows:[{steam_id:'76561198000000001'}]};
      return {rows:[]};
    }},accountForChaster:async()=>null,owner:async()=> 'owner',verifyOpenId:async()=> '76561198000000002'});
    const req={session:{strikeLogin:{expires:Date.now()+10000,nonce:'n',callback:'url',who:{actor:'w',lockId:'l'}}},query:{strikeState:'n','openid.return_to':'url'}};
    const res={setHeader(){},status(code){this.code=code;return this;},type(){return this;},send(){return this;}};
    await workspace.callback(req,res);
    assert.equal(res.code,409);assert.equal(writes,0);
  }
});
