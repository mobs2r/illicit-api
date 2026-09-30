'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBotOnboarding}=require('./bot-onboarding');
const steam='76561198000000001';
test('available mode controls exclude Rush while historical demo classification remains supported',()=>{
  assert.deepEqual(require('./modes').DEFAULT_MODES,['premier','competitive','wingman']);
  assert.equal(require('./command-settings').parseSetting('mode rush on'),null);
});
function fixture(){
  const queries=[],sent=[];
  const job={session_id:'s',lock_id:'l',chaster_user_id:'w',steam_id:steam,attempts:1};
  const state={row:{...job,enabled:true,status:'active'},lock:{_id:'l',user:{_id:'w'},status:'locked'},identity:steam,result:{status:'sent'}};
  const deps={enabled:()=>true,ensureSchema:async()=>{},pool:{query:async(sql,args)=>{queries.push([sql,args]);return {rows:sql.startsWith('SELECT p.enabled')?[state.row]:[]};}},
    chasterApi:async()=>({lock:state.lock}),steamIdentity:async()=>state.identity,
    transport:async(route,body)=>{sent.push([route,body]);if(state.error)throw Error('timeout');return state.result;}};
  return {job,state,queries,sent,deps,service:createBotOnboarding(deps)};
}
test('onboarding enables new cards without overwriting existing choices and deduplicates requests per Steam account',async()=>{
  const f=fixture();assert.equal(await f.service.enroll(f.job),true);
  assert.match(f.queries[0][0],/true,true,true,true.*ON CONFLICT\(session_id,chaster_user_id\) DO NOTHING/s);
  assert.match(f.queries[1][0],/enabled=true.*ON CONFLICT\(steam_id\) DO NOTHING/s);
  f.queries.length=0;f.state.identity=null;assert.equal(await f.service.enroll(f.job),false);assert.equal(f.queries.length,0);
  f.state.lock.status='unlocked';assert.equal(await f.service.enroll(f.job),true);assert.equal(f.queries.length,0);
});
test('friend invitations recheck active lock, consent and verified Steam; no caller chooses recipient',async()=>{
  const f=fixture();await f.service.invite(f.job);assert.deepEqual(f.sent,[['/messages/friend',{steamId:steam}]]);
  assert.deepEqual(f.queries.at(-1)[1],[steam,'sent']);
  for(const change of [f=>f.state.row.enabled=false,f=>f.state.row.deleted_at='now',f=>f.state.identity='other',f=>f.state.lock.user._id='other',f=>f.state.lock.status='unlocked']){
    const f=fixture();change(f);await f.service.invite(f.job);assert.equal(f.sent.length,0);assert.equal(f.queries.at(-1)[1][1],'cancelled');
  }
});
test('uncertain friend requests never retry; confirmed offline responses have bounded retries',async()=>{
  const f=fixture();f.state.error=true;await f.service.invite(f.job);assert.equal(f.queries.at(-1)[1][1],'unknown');
  f.state.error=false;f.state.result={status:'offline',retryable:true};await f.service.invite(f.job);assert.equal(f.queries.at(-1)[1][1],'queued');
  await f.service.invite({...f.job,attempts:12});assert.equal(f.queries.at(-1)[1][1],'unknown');
});
