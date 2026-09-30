'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {SteamMessenger,BOT_STEAM_ID}=require('./messenger');
const id='76561198000000001', delivery='11111111-1111-4111-8111-111111111111';
function harness(send=async()=>({})) {
  const calls=[],friends={};
  const resolver={steamOnline:true,steam:{steamID:{getSteamID64:()=>BOT_STEAM_ID},myFriends:friends,
    addFriend:async target=>{calls.push(['add',target]);friends[target]=3;},
    chat:{sendFriendMessage:async(...args)=>{calls.push(['send',...args]);return send(...args);}}}};
  return {calls,friends,resolver,bot:new SteamMessenger(resolver)};
}
test('bot metadata counts confirmed friends only, refreshes its own profile and never leaks identities',async()=>{
  const {EventEmitter}=require('node:events');
  const h=harness();Object.assign(h.resolver.steam,new EventEmitter());
  h.resolver.steam.on=EventEmitter.prototype.on;h.resolver.steam.emit=EventEmitter.prototype.emit;
  let requests=0;
  h.resolver.steam.getSteamLevels=async ids=>{requests++;assert.deepEqual(ids,[BOT_STEAM_ID]);return {users:{[BOT_STEAM_ID]:7}};};
  h.resolver.steam.getPersonas=async ids=>{assert.deepEqual(ids,[BOT_STEAM_ID]);return {personas:{[BOT_STEAM_ID]:{avatar_url_full:'avatar',player_name:'secret'}}};};
  h.friends[id]=3;h.friends['pending']=2;h.friends['blocked']=1;h.friends['invited']=4;
  h.bot.trackProfile();
  assert.equal(h.bot.botHealth().friendCount,null,'Initial list is not yet loaded');
  await h.bot.profileRequest;
  h.resolver.steam.emit('friendsList');
  assert.deepEqual(h.bot.botHealth(),{online:true,autoAccept:true,avatarUrl:'avatar',level:7,friendCount:1});
  assert.equal(requests,1,'Profiles are cached instead of queried on every request');
  h.resolver.steamOnline=false;h.resolver.steam.emit('disconnected');
  assert.equal(h.bot.botHealth().friendCount,null);assert.equal(h.bot.botHealth().level,null);
  h.resolver.steamOnline=true;h.resolver.steam.steamID.getSteamID64=()=>id;
  assert.equal(h.bot.botHealth().friendCount,null);
});
test('Steam metadata failure is contained and does not interfere with messaging',async()=>{
  const h=harness();h.resolver.steam.getSteamLevels=async()=>{throw Error('offline');};
  h.resolver.steam.getPersonas=async()=>{throw Error('offline');};
  await h.bot.refreshProfile();
  assert.equal(h.bot.botHealth().level,null);
  h.friends[id]=3;assert.equal((await h.bot.status(id)).status,'ready');
});
test('explicit bot checks await fresh Steam levels and coalesce concurrent queries',async()=>{
  const h=harness();let requests=0,finish;
  h.bot.profile={level:12,avatarUrl:'avatar'};
  h.bot.profileCheckedAt=Date.now()-6000;
  h.resolver.steam.getSteamLevels=()=>{requests++;return new Promise(resolve=>{finish=()=>resolve({users:{[BOT_STEAM_ID]:13}});});};
  h.resolver.steam.getPersonas=async()=>({personas:{}});
  assert.equal((await h.bot.readBotProfile()).level,12,'Ordinary reads use the cache');
  const first=h.bot.readBotProfile(true),second=h.bot.readBotProfile(true);
  await Promise.resolve();assert.equal(requests,1);finish();
  const results=await Promise.all([first,second]);
  assert.deepEqual(results.map(value=>value.level),[13,13]);
  assert.equal((await h.bot.readBotProfile(true)).level,13);
  assert.equal(requests,1,'Repeated clicks respect the global cooldown');
});
test('status checks only accept incoming requests and do not initiate requests',async()=>{
  const h=harness();
  assert.equal((await h.bot.status(id,true)).status,'add_friend');assert.equal(h.calls.length,0);
  h.friends[id]=2;
  assert.equal((await h.bot.status(id,false)).status,'add_friend');assert.equal(h.calls.length,0);
  assert.equal((await h.bot.status(id,true)).status,'ready');assert.deepEqual(h.calls,[['add',id]]);
});
test('explicit onboarding invites once and respects blocked, pending and existing friendships',async()=>{
  const h=harness();await Promise.all([h.bot.requestFriend(id),h.bot.requestFriend(id)]);assert.equal(h.calls.length,1);
  for(const [relationship,status] of [[1,'blocked'],[3,'ready'],[4,'sent'],[5,'blocked'],[6,'blocked']]){
    const x=harness();x.friends[id]=relationship;assert.equal((await x.bot.requestFriend(id)).status,status);assert.equal(x.calls.length,0);
  }
  const x=harness();x.resolver.steam.addFriend=async()=>{x.calls.push('attempt');throw Error('uncertain');};
  assert.equal((await x.bot.requestFriend(id)).status,'unknown');await x.bot.requestFriend(id);assert.equal(x.calls.length,1);
  x.resolver.steamOnline=false;assert.deepEqual(await x.bot.requestFriend('76561198000000002'),{status:'offline',retryable:true});
});

test('background acceptance handles incoming requests without Cards opt-in and never initiates requests',async()=>{
  const h=harness();h.friends[id]=2;h.friends['76561198000000002']=4;h.friends['76561198000000003']=0;
  await Promise.all([h.bot.maintainFriends(),h.bot.maintainFriends(),h.bot.status(id,true)]);
  assert.deepEqual(h.calls,[['add',id]]);assert.deepEqual(h.bot.health(),{online:true,autoAccept:true});
  h.resolver.steamOnline=false;h.friends[id]=2;await h.bot.maintainFriends();assert.equal(h.calls.length,1);assert.equal(h.bot.health().online,false);
});

test('automatic acceptance is batch bounded and failed requests cool down',async()=>{
  const h=harness();for(let n=0;n<8;n++)h.friends['7656119800000000'+n]=2;
  await h.bot.maintainFriends();assert.equal(h.calls.length,3);
  const f=harness();let attempts=0;f.friends[id]=2;f.resolver.steam.addFriend=async()=>{attempts++;throw Error('Steam limit');};
  await f.bot.maintainFriends();await f.bot.maintainFriends();await f.bot.status(id,true);assert.equal(attempts,1);
  f.resolver.steam.steamID.getSteamID64=()=>id;assert.equal(f.bot.health().online,false);
});
test('messaging checks the designated bot identity and connection before sending',async()=>{
  const h=harness();h.friends[id]=3;
  h.resolver.steamOnline=false;
  assert.equal((await h.bot.send({id:delivery,steamId:id,message:'Hello'})).status,'offline');
  h.resolver.steamOnline=true;h.resolver.steam.steamID.getSteamID64=()=>id;
  assert.equal((await h.bot.status(id)).status,'unavailable');assert.equal(h.calls.length,0);
});
test('concurrent repeated delivery sends once with BBCode disabled and records confirmed receipt',async()=>{
  const h=harness();h.friends[id]=3;
  const job={id:delivery,steamId:id,message:'Match ready'};
  await Promise.all([h.bot.send(job),h.bot.send(job)]);
  assert.equal(h.calls.length,1);assert.deepEqual(h.calls[0],['send',id,'Match ready',{containsBbCode:false}]);
  assert.equal((await h.bot.send(job)).status,'sent');assert.equal(h.calls.length,1);
  assert.equal((await h.bot.send({...job,message:'Different'})).status,'rejected');
});
test('uncertain Steam failures are not blindly resent; other matches are rate limited',async()=>{
  const h=harness(async()=>{throw new Error('timeout');});h.friends[id]=3;
  const job={id:delivery,steamId:id,message:'Ready'};
  assert.equal((await h.bot.send(job)).status,'unknown');
  assert.equal((await h.bot.send(job)).status,'unknown');assert.equal(h.calls.length,1);
  assert.deepEqual(await h.bot.send({...job,id:'22222222-2222-4222-8222-222222222222'}),{status:'rate_limited',retryable:true});
});
test('malformed recipients, delivery IDs and message bodies cannot be sent',async()=>{
  const h=harness();h.friends[id]=3;
  for(const patch of [{steamId:'javascript:bad'},{id:'bad'},{message:'x'.repeat(1501)},{message:'\u0000'},{message:''}]){
    assert.equal((await h.bot.send({id:delivery,steamId:id,message:'ok',...patch})).status,'rejected');
  }
  assert.equal(h.calls.length,0);
});

test('image cards upload native attachments once and never resend uncertain commits',async()=>{
  const h=harness();h.friends[id]=3;
  const {cardFixture}=require('./card-fixture.cjs');
  const f=cardFixture(h.resolver.steam);
  const imageUrl='https://illicit.up.railway.app/api/chasterstrike/cards/'+'a'.repeat(64)+'.png';
  for(const patch of [{imageUrl:'http://127.0.0.1/a.png'},{imageUrl:imageUrl+'?x=1'},{imageUrl,message:'other'}])assert.equal((await h.bot.send({id:delivery,steamId:id,...patch})).status,'rejected');
  const job={id:delivery,steamId:id,imageUrl};
  assert.equal((await h.bot.send(job)).status,'sent');assert.equal((await h.bot.send(job)).status,'sent');assert.equal(f.calls.length,4);
  assert.equal(f.calls.at(-1).body.get('friend_steamid'),id);assert.equal(h.calls.length,0);
  const x=harness();x.friends[id]=3;const g=cardFixture(x.resolver.steam,{fetch:async url=>{if(url.includes('/commitfileupload/'))throw Error('timeout');}});
  assert.equal((await x.bot.send(job)).status,'unknown');await x.bot.send(job);assert.equal(g.calls.length,4);
});
test('resolver messaging HTTP endpoints reject public access and remain safe when Steam is offline',async()=>{
  const net=require('node:net'),{spawn}=require('node:child_process'),path=require('node:path');
  const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));
  const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
  const child=spawn(process.execPath,[path.join(__dirname,'server.js')],{windowsHide:true,stdio:'ignore',env:{...process.env,PORT:String(port),NODE_ENV:'test',RESOLVER_SHARED_TOKEN:'local-messaging-test',STEAM_REFRESH_TOKEN:'',STEAM_REFRESH_TOKEN_FILE:''}});
  const base=`http://127.0.0.1:${port}`;
  try {
    let ready=false;
    for(let n=0;n<60;n++){
      try {await fetch(base+'/health');ready=true;break;}catch{await new Promise(resolve=>setTimeout(resolve,50));}
    }
    assert.equal(ready,true);
    for(const route of ['/messages','/messages/status','/messages/health','/commands/poll','/commands/reply']){
      const publicRequest=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({steamId:id})});
      assert.equal(publicRequest.status,401);
    }
    const authorized=await fetch(base+'/messages/status',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer local-messaging-test'},body:JSON.stringify({steamId:id,accept:true})});
    assert.deepEqual(await authorized.json(),{status:'offline'});
    const health=await fetch(base+'/messages/health',{method:'POST',headers:{Authorization:'Bearer local-messaging-test'}});
    assert.deepEqual(await health.json(),{online:false,autoAccept:true,avatarUrl:null,level:null,friendCount:null});
    const poll=await fetch(base+'/commands/poll',{method:'POST',headers:{Authorization:'Bearer local-messaging-test'}});
    assert.deepEqual(await poll.json(),{commands:[],resolverReady:false});
  } finally { child.kill();await new Promise(resolve=>child.exitCode!==null?resolve():child.once('exit',resolve)); }
});

test('proven pre-commit image failure releases receipt so the durable queue can retry',async()=>{
  const h=harness();h.friends[id]=3;let fail=true;
  const f=require('./card-fixture.cjs').cardFixture(h.resolver.steam,{fetch:async(url,options)=>{if(options.method==='PUT'&&fail)return new Response(null,{status:503});}});
  const job={id:delivery,steamId:id,imageUrl:'https://illicit.up.railway.app/api/chasterstrike/cards/'+'a'.repeat(64)+'.png'};
  assert.deepEqual(await h.bot.send(job),{status:'unavailable',retryable:true});
  assert.equal(f.calls.filter(c=>c.url.includes('/commitfileupload/')).length,0);
  fail=false;job.imageUrl=job.imageUrl.replace('a'.repeat(64),'b'.repeat(64));
  assert.equal((await h.bot.send(job)).status,'sent');
  assert.equal(f.calls.filter(c=>c.url.includes('/commitfileupload/')).length,1);
});
