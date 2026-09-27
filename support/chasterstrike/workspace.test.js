'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {participants,editableConfiguration,createWorkspace}=require('./workspace');
const {normalizeExtensionConfiguration,publicMainSession}=require('./extension');
const {matchEvidence}=require('./parse-demo-worker.cjs');
const {buildPunishmentPlan}=require('./rules');
const wearer={role:'wearer',userId:'w',session:{sessionId:'s',lock:{_id:'l',user:{_id:'w'},keyholder:{_id:'h'}}}};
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
