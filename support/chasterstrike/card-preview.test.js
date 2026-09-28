'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {registerCardPreview}=require('./card-preview');
const id='11111111-1111-4111-8111-111111111111',steam='76561198000000001';
function fixture(){
  const state={row:{map_name:'de_mirage',player_steam_id:steam,action_status:'applied',applied_actions:[{name:'remove_time',seconds:120}],stats:{}},prefs:{},renders:[],queries:[]};
  const source={role:'wearer',userId:'w',session:{sessionId:'s',lock:{_id:'l',status:'locked',user:{_id:'w',username:'Player'},hideTimeLogs:false}}};
  let route;
  registerCardPreview({post:(url,...handlers)=>route=handlers.at(-1)},()=>{}, {pool:{query:async(sql,args)=>{state.queries.push(args);return {rows:sql.includes('demo_logs')?(state.row?[state.row]:[]):[state.prefs]};}},rateLimit:()=>true,steamIdentity:async()=>steam,render:async data=>{state.renders.push(data);return Buffer.from('png');}});
  const res={set(){return this;},status(n){this.code=n;return this;},type(){return this;},send(data){this.data=data;return this;},end(){return this;}};
  return {state,source,res,run:()=>route({chasterExtensionSession:source,body:{analysisId:id}},res)};
}
test('in-app card is authenticated, scoped to current lock/session and preserves hidden-time preferences',async()=>{
  const f=fixture();await f.run();assert.equal(f.state.renders[0].time,'−2m');assert.deepEqual(f.state.queries[0],[id,'l','s']);
  for(const mutate of [f=>f.source.session.lock.hideTimeLogs=true,f=>f.state.prefs.discreet=true]){const x=fixture();mutate(x);await x.run();assert.ok(['Private','Hidden'].includes(x.state.renders[0].time));}
});
test('in-app card rejects replaced holders, unlocked locks, missing analyses and changed Steam owners',async()=>{
  for(const mutate of [f=>f.source.userId='stranger',f=>f.source.session.lock.status='unlocked',f=>f.state.row=null,f=>f.state.row.player_steam_id='different']){const x=fixture();mutate(x);await x.run();assert.ok([403,404].includes(x.res.code));assert.equal(x.state.renders.length,0);}
});
