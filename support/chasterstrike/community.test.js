'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {registerCommunity,loadCommunity,feedMatch,SHARED}=require('./community');
test('community uses current owner consent and active sessions, never Omerta account membership',()=>{
  for(const clause of ['p.public_feed=true','p.discreet=false','p.identity_only=false','s.deleted_at IS NULL','s.chaster_user_id=p.chaster_user_id','s.lock_id=l.chaster_lock_id','p.steam_id=l.player_steam_id'])assert.ok(SHARED.includes(clause));
  assert.doesNotMatch(SHARED,/auth_identities|players|account_id/);
});
test('single chronological feed paginates five matches without raw identifiers or lock details',async()=>{
  const queries=[],pool={query:async(sql,args)=>{queries.push([sql,args]);return {rows:Array.from({length:6},(_,i)=>({id:String(i),player_steam_id:'secret',name:'Player',map_name:'de_mirage',stats:{kills:10},matches:1,wins:1,kills:10,deaths:5}))};}};
  const result=await loadCommunity(pool,{page:1});assert.equal(result.items.length,5);assert.equal(result.hasNext,true);assert.equal(result.kind,'matches');assert.equal(result.items[0].rank,null);
  assert.doesNotMatch(JSON.stringify(result),/secret|player_steam_id/);assert.deepEqual(queries[0][1],[5]);
  assert.match(queries[0][0],/ORDER BY l.analyzed_at DESC,l.id DESC LIMIT 6 OFFSET \$1/);
  const feed=await loadCommunity(pool,{kind:'matches'});assert.equal(feed.items.length,5);assert.equal(feed.items[0].mapName,'de_mirage');
});
test('feed exposes recorded game stats and official rank input, never private identity or lock timing',()=>{
  const row={id:'match',player_name:'Player',player_steam_id:'76561198000000001',stats:{mapName:'de_mirage',rank:{source:'demo',mode:'competitive',map:'de_mirage',value:12},roundsWon:13,roundsLost:8,headshots:9,mvps:3,clutchesWon:1,endDate:'secret',judgement:{netSeconds:99999}}};
  const item=feedMatch(row);assert.equal(item.rank.value,12);assert.equal(item.roundsWon,13);assert.equal(item.mvps,3);
  assert.equal(item.steamUrl,'https://steamcommunity.com/profiles/76561198000000001');
  assert.doesNotMatch(JSON.stringify(item),/secret|99999|judgement/);
  for(const flag of ['identity_only','discreet']){const hidden=feedMatch({...row,[flag]:true});assert.equal(hidden.rank,null);assert.equal(hidden.steamUrl,null);assert.equal(hidden.displayName,null);}
  assert.equal(feedMatch({stats:{}}).roundsWon,null,'Do not invent 0:0 scores');
});
test('community endpoint requires a live Chaster participant and has no Omerta login middleware',async()=>{
  let handler;const auth=()=>{};registerCommunity({post:(url,...handlers)=>{assert.equal(handlers[0],auth);handler=handlers[1];}},auth,{ensureSchema:async()=>{},rateLimit:()=>true,pool:{query:async()=>({rows:[]})}});
  const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
  await handler({body:{},chasterExtensionSession:{}},res);assert.equal(res.code,403);
  res.code=200;await handler({body:{},chasterExtensionSession:{role:'wearer',userId:'w',session:{sessionId:'s',lock:{_id:'l',user:{_id:'w'},status:'locked'}}}},res);
  assert.equal(res.code,200);assert.deepEqual(res.body.items,[]);
});
