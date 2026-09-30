'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {publicSteamProfile,createSteamProfileLoader}=require('./steam-profiles');
const {publicMainSession}=require('./extension');
const id='76561198000000001',holderId='76561198000000002';
const avatar='https://avatars.fastly.steamstatic.com/'+'a'.repeat(40)+'_full.jpg';

test('Steam cosmetics are identity-bound and expose only name, avatar and a canonical link',()=>{
  const profile=publicSteamProfile({steamId:id,username:'Player',avatar,gameName:'secret',friends:['secret']},id);
  assert.deepEqual(profile,{profileUrl:`https://steamcommunity.com/profiles/${id}`,username:'Player',avatarUrl:avatar});
  assert.equal(publicSteamProfile({steamId:holderId,username:'Wrong',avatar},id).username,null);
  assert.equal(publicSteamProfile({steamId:id,avatar:'https://evil.test/tracker.jpg'},id).avatarUrl,null);
  assert.equal(publicSteamProfile({},'bad'),null);
});
test('read-only Steam profile loader coalesces, caches, expires and tolerates outages',async()=>{
  let calls=0,time=0;
  const load=createSteamProfileLoader(async ids=>{calls++;return new Map([[ids[0],{steamId:ids[0],username:'Player',avatar}]]);},()=>time);
  const results=await Promise.all([load(id),load(id)]);
  assert.equal(calls,1);assert.equal(results[0].avatarUrl,avatar);
  await load(id);assert.equal(calls,1);time=300001;await load(id);assert.equal(calls,2);
  await load('invalid');assert.equal(calls,2);
  const failed=createSteamProfileLoader(async()=>{throw Error('Steam unavailable');});
  assert.deepEqual(await failed(id),{profileUrl:`https://steamcommunity.com/profiles/${id}`,username:null,avatarUrl:null});
});
test('settings Steam profiles respect actor identity and current visible holder without mutating the lock',()=>{
  const source={role:'wearer',userId:'wearer',session:{lock:{user:{_id:'wearer'},keyholder:{_id:'holder'},endDate:'2099-01-01T00:00:00Z'}},lockForUser:{isAllowedToViewTime:false,keyholder:{_id:'holder',username:'Holder'}}};
  const context={auth:{signedIn:true},identity:{steamId:id,profile:publicSteamProfile({steamId:id,username:'Player',avatar},id)},holder:{steamId:holderId,profile:publicSteamProfile({steamId:holderId,username:'Holder Steam',avatar},holderId)}};
  const before=JSON.stringify(source),result=publicMainSession(source,[],context);
  assert.equal(JSON.stringify(source),before);
  assert.equal(result.identity.steamProfile.avatarUrl,avatar);
  assert.equal(result.holderSteamProfile.username,'Holder Steam');
  assert.equal(result.lock.timer.remainingSeconds,null);
  source.lockForUser.keyholder._id='new-holder';
  assert.equal(publicMainSession(source,[],context).holderSteamProfile,null);
  context.auth.signedIn=false;
  assert.equal(publicMainSession(source,[],context).identity.steamProfile,null);
  context.auth.signedIn=true;context.identity.profile=context.holder.profile;
  assert.equal(publicMainSession(source,[],context).identity.steamProfile.username,null,'Wrong Steam identity is not displayed');
});
