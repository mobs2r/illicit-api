'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {registerMatchLeaderboard,publicRoster}=require('./match-leaderboard');
const {matchRoster}=require('./parse-demo-worker.cjs');
const id='11111111-1111-4111-8111-111111111111',steam='76561198000000001';
test('demo standings exclude warmup and link all recorded players only to canonical Steam profiles',()=>{
  const other='76561198000000002';
  const roster=matchRoster([{steamid:steam,name:'You'},{steamid:other,name:'Enemy'},{steamid:'0',name:'Bot'}],[{event_name:'player_death',user_steamid:other,attacker_steamid:steam},{event_name:'player_death',user_steamid:other,attacker_steamid:steam,is_warmup_period:true}]);
  assert.equal(roster.length,2);assert.equal(roster[0].kills,1);assert.equal(roster[1].deaths,1);
  const output=publicRoster(roster,new Set([steam]),steam);assert.equal(output[0].chasterShared,true);assert.equal(output[1].chasterShared,false);assert.equal(output[0].steamId,undefined);assert.equal(output[0].steamUrl,`https://steamcommunity.com/profiles/${steam}`);
});
function fixture(){
  const state={roster:[{steamId:steam,name:'Player',kills:1}],pref:{steam_id:steam,chaster_user_id:'w',share_connection:true,discreet:false,session_id:'s',lock_id:'l'},disabled:false,actor:'w',owner:steam};
  const source={role:'wearer',userId:'w',session:{sessionId:'s',lock:{_id:'l',status:'locked',user:{_id:'w',username:'Wearer'}}}};
  const deps={pool:{query:async(sql,args)=>{if(sql.includes('demo_logs')){assert.deepEqual(args,[id,'l','s']);return {rows:[{player_steam_id:state.owner,stats:{roster:state.roster}}]};}assert.deepEqual(args,[[steam]]);return {rows:[state.pref]};}},rateLimit:()=>true,hydrate:async()=>({config:{leaderboardEnabled:!state.disabled}}),steamIdentity:async()=>steam,chasterApi:async()=>({lock:source.session.lock})};
  let handler;registerMatchLeaderboard({post:(_,auth,fn)=>handler=fn},()=>{},deps);
  const res={set(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  return {state,source,deps,res,run:()=>handler({chasterExtensionSession:source,body:{analysisId:id}},res)};
}
test('Chaster badges require explicit consent, current ownership and no Private override',async()=>{
  const f=fixture();await f.run();assert.equal(f.res.body.players[0].chasterShared,true);
  for(const mutate of [f=>f.state.pref.share_connection=false,f=>f.state.pref.discreet=true,f=>f.state.pref.chaster_user_id='stranger',f=>f.state.pref.lock_id='different',f=>f.deps.chasterApi=async()=>{throw Error('offline');}]){
    const g=fixture();mutate(g);await g.run();assert.equal(g.res.body.players[0].chasterShared,false);
  }
});
test('shared links never expose full-session timers; only viewer-redacted time is returned',async()=>{
  const f=fixture();f.source.session.lock.endDate='2099-01-01T00:00:00Z';
  await f.run();assert.deepEqual(f.res.body.players[0].timer,{state:'hidden',remainingSeconds:null});
  assert.equal(f.res.body.players[0].chasterUrl,'https://chaster.app/user/Wearer');
  f.source.lockForUser={isAllowedToViewTime:false,endDate:'2099-01-01T00:00:00Z'};
  await f.run();assert.equal(f.res.body.players[0].timer.remainingSeconds,null);
  f.source.lockForUser={isAllowedToViewTime:true,isFrozen:true,frozenAt:'2026-01-01T00:00:00Z',endDate:'2026-01-01T01:00:00Z'};
  await f.run();assert.deepEqual(f.res.body.players[0].timer,{state:'frozen',remainingSeconds:3600});
  f.state.pref.discreet=true;await f.run();assert.equal(f.res.body.players[0].chasterUrl,undefined);assert.equal(f.res.body.players[0].timer,undefined);
});
test('match leaderboard rejects other sessions and revoked identities, respects disabled and old analyses',async()=>{
  for(const mutate of [f=>f.source.userId='other',f=>f.source.session.lock.status='unlocked',f=>f.state.owner='other']){const f=fixture();mutate(f);await f.run();assert.ok([403,404].includes(f.res.code));assert.equal(f.res.body.players,undefined);}
  const disabled=fixture();disabled.state.disabled=true;await disabled.run();assert.equal(disabled.res.body.disabled,true);
  const old=fixture();old.state.roster=[];await old.run();assert.equal(old.res.body.unavailable,true);
});
