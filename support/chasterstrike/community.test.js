'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {registerCommunity,loadCommunity,SHARED}=require('./community');
test('community uses current owner consent and active sessions, never Omerta account membership',()=>{
  for(const clause of ['p.public_feed=true','p.discreet=false','p.identity_only=false','s.deleted_at IS NULL','s.chaster_user_id=p.chaster_user_id','s.lock_id=l.chaster_lock_id','p.steam_id=l.player_steam_id'])assert.ok(SHARED.includes(clause));
  assert.doesNotMatch(SHARED,/auth_identities|players|account_id/);
});
test('leaderboard and feed paginate five rows without exposing Steam IDs or lock details',async()=>{
  const queries=[],pool={query:async(sql,args)=>{queries.push([sql,args]);return {rows:Array.from({length:6},(_,i)=>({id:String(i),player_steam_id:'secret',name:'Player',map_name:'de_mirage',stats:{kills:10},matches:1,wins:1,kills:10,deaths:5}))};}};
  const result=await loadCommunity(pool,{page:1});assert.equal(result.items.length,5);assert.equal(result.hasNext,true);assert.equal(result.items[0].rank,6);
  assert.doesNotMatch(JSON.stringify(result),/secret|steam/);assert.deepEqual(queries[0][1],[5]);
  const feed=await loadCommunity(pool,{kind:'matches'});assert.equal(feed.items.length,5);assert.equal(feed.items[0].mapName,'de_mirage');
});
test('community endpoint requires a live Chaster participant and has no Omerta login middleware',async()=>{
  let handler;const auth=()=>{};registerCommunity({post:(url,...handlers)=>{assert.equal(handlers[0],auth);handler=handlers[1];}},auth,{ensureSchema:async()=>{},rateLimit:()=>true,pool:{query:async()=>({rows:[]})}});
  const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
  await handler({body:{},chasterExtensionSession:{}},res);assert.equal(res.code,403);
  res.code=200;await handler({body:{},chasterExtensionSession:{role:'wearer',userId:'w',session:{sessionId:'s',lock:{_id:'l',user:{_id:'w'},status:'locked'}}}},res);
  assert.equal(res.code,200);assert.deepEqual(res.body.items,[]);
});
