'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { publicBotProfile } = require('./bot-profile');
const { publicMainSession } = require('./extension');

test('bot projection uses the owner-maintained level and exposes aggregates only', () => {
  for (const level of [0,12,13,350,500]) {
    const bot=publicBotProfile({online:true,autoAccept:true,level,friendCount:18,friends:{secret:3},persona:{name:'secret'},friendCapacity:999999});
    assert.equal(bot.level,13);assert.equal(bot.friendCapacity,315);
    assert.equal(bot.friendCount,18);
    assert.deepEqual(Object.keys(bot),['online','autoAccept','avatarUrl','level','friendCount','friendCapacity']);
    assert.equal(JSON.stringify(bot).includes('secret'),false);
  }
});
test('unavailable and malformed bot metadata stays unknown, never a fabricated zero', () => {
  for (const value of [undefined,null,{}, {level:-1,friendCount:'12',avatarUrl:'javascript:alert(1)'}, {level:1.5,friendCount:Infinity,avatarUrl:'https://example.com/tracker.jpg'}]) {
    const bot=publicBotProfile(value);
    assert.equal(bot.level,13);assert.equal(bot.friendCount,null);assert.equal(bot.avatarUrl,null);assert.equal(bot.friendCapacity,315);
  }
  const avatarUrl='https://steamcdn-a.akamaihd.net/steamcommunity/public/images/avatars/ab/'+'a'.repeat(40)+'_full.jpg';
  assert.equal(publicBotProfile({avatarUrl}).avatarUrl,avatarUrl);
});
test('session projection cannot expose resolver friends or raw personas', () => {
  const session={session:{lock:{_id:'lock',user:{_id:'wearer'}},config:{}},role:'wearer',userId:'wearer'};
  const result=publicMainSession(session,[],{notifications:{bot:{online:true,level:10,friendCount:20,friends:['private-friend-id'],personas:{secret:true}}}});
  assert.equal(result.notifications.bot.friendCapacity,315);
  assert.equal(JSON.stringify(result).includes('private-friend-id'),false);
  assert.equal(JSON.stringify(result).includes('secret'),false);
  const x=publicMainSession(session,[],{notifications:{xBot:{configured:true,connected:true,inbox:'enabled',posts:'nope',health:'ready',accessToken:'secret-token',botId:'987'}}});
  assert.deepEqual(x.notifications.xBot,{handle:'ChasterStrike',configured:true,connected:true,inbox:'enabled',posts:'paused',health:'ready'});
  assert.equal(JSON.stringify(x).includes('secret-token'),false);
});
test('connected profiles use only the viewer-visible Chaster avatar and never hidden lock data',()=>{
  const source={role:'wearer',userId:'wearer',session:{lock:{user:{username:'secret',avatarUrl:'https://example.com/private.png'},endDate:'2099-01-01T00:00:00Z'}},
    lockForUser:{isAllowedToViewTime:false,user:{username:'Visible',avatarUrl:'https://example.com/avatar.png'},keyholder:{username:'Holder',avatarUrl:'javascript:alert(1)'}}};
  const result=publicMainSession(source);
  assert.deepEqual(result.lock.wearer,{username:'Visible',avatarUrl:'https://example.com/avatar.png'});
  assert.deepEqual(result.lock.keyholder,{username:'Holder',avatarUrl:null});
  assert.equal(result.lock.timer.state,'hidden');assert.equal(result.lock.timer.remainingSeconds,null);
  assert.equal(JSON.stringify(result).includes('private.png'),false);
  assert.equal(JSON.stringify(result).includes('2099-01-01'),false);
  delete source.lockForUser.user;
  assert.equal(publicMainSession(source).lock.wearer,null,'Never backfill a hidden profile from the full lock');
});
