'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createCardLinks}=require('./card-links');
const token='a'.repeat(64),wearerSteam='76561198000000001',holderSteam='76561198000000002';
function fixture(){
  const state={row:{session_id:'s',recipient_user_id:'h',steam_id:holderSteam,player_steam_id:wearerSteam,wearer_id:'w',lock_id:'l',chaster_lock_id:'l',purpose:'notification',stats:{automation:{extensionSessionId:'s'}},action_status:'applied',applied_actions:[{name:'remove_time',seconds:120}]},lock:{_id:'l',status:'locked',user:{_id:'w',username:'Wearer'},keyholder:{_id:'h',username:'Holder'},hideTimeLogs:false},prefs:{enabled:true,discreet:false},identities:{w:wearerSteam,h:holderSteam},writes:[]};
  const deps={pool:{query:async(sql,args)=>{if(sql.startsWith('INSERT')){state.writes.push(args);return {rows:[]};}return {rows:sql.includes('FROM chasterstrike_card_links')?(state.row?[state.row]:[]):[state.prefs]};}},chasterApi:async()=>({session:{lock:state.lock}}),steamIdentity:async id=>state.identities[id],rateLimit:()=>true};
  return {state,service:createCardLinks(deps)};
}
test('private image links bind to current holder, wearer Steam, lock and consent',async()=>{
  const f=fixture();assert.equal((await f.service.dataFor(token)).time,'−2m');
  for(const mutate of [s=>s.lock.keyholder._id='replacement',s=>s.lock.user._id='other',s=>s.identities.h=wearerSteam,s=>s.identities.w=holderSteam,s=>s.prefs.enabled=false,s=>s.row.chaster_lock_id='other',s=>s.row.stats.automation.extensionSessionId='other',s=>s.lock.status='unlocked',s=>s.row=null]){
    const x=fixture();mutate(x.state);assert.equal(await x.service.dataFor(token),null);
  }
  f.state.prefs.discreet=true;assert.equal((await f.service.dataFor(token)).time,'Private');
  f.state.prefs.discreet=false;f.state.lock.hideTimeLogs=true;assert.equal((await f.service.dataFor(token)).time,'Hidden');
  assert.equal(await f.service.dataFor('../secret'),null);
});
test('command cards work with automatic cards off, and issue stores only a hash of the capability',async()=>{
  const f=fixture();f.state.row.purpose='command';f.state.prefs.enabled=false;assert.equal((await f.service.dataFor(token)).time,'−2m');
  const card=await f.service.issue({sessionId:'s',recipient:'h',steamId:holderSteam,analysisId:'a'});
  assert.match(card.imageUrl,/\/cards\/[a-f0-9]{64}\.png$/);assert.ok(!card.imageUrl.includes(f.state.writes[0][0]));
});
