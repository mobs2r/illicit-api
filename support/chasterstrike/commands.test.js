'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createCommands,CANDIDATES,LATEST}=require('./commands');
const steamId='76561198000000001';
function fixture() {
  const state={ candidates:[{session_id:'session',lock_id:'lock',chaster_user_id:'wearer',account_id:'account'}],
    lock:{_id:'lock',user:{_id:'wearer'},status:'locked',displayRemainingTime:true,hideTimeLogs:false},
    prefs:{enabled:false,discreet:false,performance:true},
    log:{map_name:'de_mirage',stats:{result:'win',kills:20,deaths:10,assists:3},action_status:'applied',applied_actions:[{name:'remove_time',seconds:600}]},
    connection:{connection_status:'ready'},identity:steamId,queries:[],sends:[],lastError:null };
  const deps={ enabled:()=>true,ensureSchema:async()=>{},steamIdentity:async()=>state.identity,chasterApi:async()=>({lock:state.lock}),
    pool:{query:async(sql,args)=>{state.queries.push([sql,args]);
      if(sql===CANDIDATES)return {rows:state.candidates};
      if(sql===LATEST)return {rows:state.log?[state.log]:[]};
      if(sql.includes('card_preferences'))return {rows:[state.prefs]};
      if(sql.includes('steam_connections'))return {rows:state.connection?[state.connection]:[]};
      if(sql.startsWith('SELECT last_error'))return {rows:state.lastError?[{last_error:state.lastError}]:[]};
      if(sql.includes('share_codes'))return {rows:[{queued:2,processing:1,failed:0}]};
      throw Error('Unexpected SQL');}},transport:async(route,body)=>{state.sends.push([route,body]);return {commands:[]};} };
  return {state,deps,service:createCommands(deps)};
}
test('status verifies sender and session, reports configuration, and works with automatic notifications off',async()=>{
  const {service,state}=fixture();const text=await service.answer('status',steamId,true);
  assert.match(text,/Steam: connected/);assert.match(text,/Resolver: ready/);assert.match(text,/Automatic reports: off/);assert.match(text,/2 queued/);
  assert.ok(state.queries.every(([sql])=>!/^\s*(UPDATE|INSERT|DELETE)/i.test(sql)));
  assert.match(await service.answer('status',steamId,false),/reconnecting/);
});

test('last issues a private card for the verified sender, including a linked holder',async()=>{
  const f=fixture();f.state.log.id='analysis';const calls=[];
  f.deps.cards={issue:async args=>{calls.push(args);return {imageUrl:'card'};}};
  assert.deepEqual(await f.service.answer('last',steamId,true),{imageUrl:'card'});
  assert.equal(calls[0].recipient,'wearer');
  f.state.lock.keyholder={_id:'holder'};
  f.deps.steamIdentity=async id=>id==='holder'?'76561198000000002':steamId;
  assert.deepEqual(await f.service.answer('last','76561198000000002',true),{imageUrl:'card'});
  assert.equal(calls[1].recipient,'holder');assert.equal(calls[1].steamId,'76561198000000002');
  assert.ok(f.state.queries.filter(([sql])=>sql===LATEST).every(([,args])=>args[1]===steamId));
});
test('last uses actual actions, respects hidden time, discreet preference and performance preference',async()=>{
  const {service,state}=fixture();let reply=await service.answer('last',steamId,true);
  assert.match(reply,/20 kills/);assert.match(reply,/10 minutes removed/);
  state.prefs.performance=false;reply=await service.answer('last',steamId,true);assert.doesNotMatch(reply,/20 kills/);
  state.prefs.discreet=true;reply=await service.answer('last',steamId,true);assert.match(reply,/Turn off Private/);assert.doesNotMatch(reply,/minutes|de_mirage/);
  state.prefs.discreet=false;
  for(const lock of [{displayRemainingTime:false},{hideTimeLogs:true},{displayRemainingTime:undefined},{hideTimeLogs:undefined}]){
    const saved={...state.lock};Object.assign(state.lock,lock);
    assert.doesNotMatch(await service.answer('last',steamId,true),/minutes|kills|de_mirage/);state.lock=saved;
  }
  const query=state.queries.find(([sql])=>sql===LATEST);assert.deepEqual(query[1],['lock',steamId,'session']);
});
test('missing account, revoked Steam, wrong wearer, wrong lock and unlocked sessions disclose no report',async()=>{
  for(const change of [s=>{s.candidates=[];},s=>{s.identity='other';},s=>{s.lock.user._id='holder';},s=>{s.lock._id='wrong';},s=>{s.lock.status='unlocked';}]){
    const {state,service}=fixture();change(state);assert.match(await service.answer('last',steamId,true),/No active linked/);
    assert.equal(state.queries.some(([sql])=>sql===LATEST),false);
  }
  const f=fixture();f.state.candidates.push({...f.state.candidates[0],session_id:'second'});
  assert.match(await f.service.answer('last',steamId,true),/More than one/);
});
test('help, missing match, missing history and attention states have actionable replies',async()=>{
  const {service,state}=fixture();assert.match(await service.answer('help',steamId,true),/!status.*\n!last/);assert.equal(state.queries.length,0);
  state.log=null;assert.match(await service.answer('last',steamId,true),/No analyzed match/);
  state.connection=null;assert.match(await service.answer('status',steamId,true),/save your Steam codes/);
  state.connection={connection_status:'rate_limited'};assert.match(await service.answer('status',steamId,true),/Steam rate limit/);
  state.connection={connection_status:'needs_attention'};assert.match(await service.answer('status',steamId,true),/Recheck/);
});
test('status reports blocked replays without revealing raw upstream data',async()=>{
  const {service,state}=fixture();state.lastError='Compressed Valve replay exceeds the configured size limit.';
  assert.match(await service.answer('status',steamId,true),/Blocked: replay exceeds/);
  state.lastError='secret upstream credential detail';const reply=await service.answer('status',steamId,true);
  assert.match(reply,/upstream service unavailable/);assert.doesNotMatch(reply,/secret/);
  state.prefs.discreet=true;assert.doesNotMatch(await service.answer('status',steamId,true),/queued|Blocked|Last attempt/);
});
test('worker consumes private inbox, sanitizes failures and never takes a caller-supplied reply recipient',async()=>{
  const f=fixture();const id='11111111-1111-4111-8111-111111111111';
  f.deps.transport=async(route,body)=>{f.state.sends.push([route,body]);return {commands:[{id,steamId,command:'last'}],resolverReady:true};};
  await f.service.tick();assert.equal(f.state.sends[1][0],'/commands/reply');assert.deepEqual(Object.keys(f.state.sends[1][1]),['id','message']);
  f.deps.chasterApi=async()=>{throw Error('secret');};await f.service.tick();assert.match(f.state.sends.at(-1)[1].message,/could not be verified/);assert.doesNotMatch(f.state.sends.at(-1)[1].message,/secret/);
});
test('real command inbox to worker to Steam reply completes status and last without lock writes',async()=>{
  const {EventEmitter}=require('node:events');
  const {SteamCommands}=require('../../services/cs2-demo-resolver/commands');
  const {BOT_STEAM_ID}=require('../../services/cs2-demo-resolver/messenger');
  const f=fixture(),chat=new EventEmitter(),messages=[];
  chat.sendFriendMessage=async(id,message)=>{assert.equal(id,steamId);messages.push(message);};
  chat.ackFriendMessage=()=>{};
  const inbox=new SteamCommands({ready:true,steamOnline:true,steam:{chat,myFriends:{[steamId]:3},steamID:{getSteamID64:()=>BOT_STEAM_ID}}});
  inbox.attach();
  assert.equal(inbox.health().commandWorkerReady,false);
  f.deps.transport=async(route,body)=>route==='/commands/poll'?inbox.poll():inbox.reply(body);
  for(const [ordinal,message] of ['!status','!last'].entries())chat.emit('friendMessage',{steamid_friend:{getSteamID64:()=>steamId},message,ordinal,chat_entry_type:1,server_timestamp:new Date()});
  await f.service.tick();
  assert.equal(messages.length,2);assert.ok(messages.some(m=>m.includes('Resolver: ready')));assert.ok(messages.some(m=>m.includes('10 minutes removed')));
  assert.deepEqual(inbox.health(),{commandsReady:true,commandWorkerReady:true});
  await f.service.tick();assert.equal(messages.length,2);
});
