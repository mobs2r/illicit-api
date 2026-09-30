'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { publicBotProfile } = require('./bot-profile');
const { publicMainSession } = require('./extension');

test('bot projection contains aggregates only and derives the level-based capacity', () => {
  for (const [level, capacity] of [[0,250],[12,310],[350,2000],[500,2000]]) {
    const bot=publicBotProfile({online:true,autoAccept:true,level,friendCount:18,friends:{secret:3},persona:{name:'secret'},friendCapacity:999999});
    assert.equal(bot.friendCapacity,capacity);
    assert.equal(bot.friendCount,18);
    assert.deepEqual(Object.keys(bot),['online','autoAccept','avatarUrl','level','friendCount','friendCapacity']);
    assert.equal(JSON.stringify(bot).includes('secret'),false);
  }
});
test('unavailable and malformed bot metadata stays unknown, never a fabricated zero', () => {
  for (const value of [undefined,null,{}, {level:-1,friendCount:'12',avatarUrl:'javascript:alert(1)'}, {level:1.5,friendCount:Infinity,avatarUrl:'https://example.com/tracker.jpg'}]) {
    const bot=publicBotProfile(value);
    assert.equal(bot.level,null);assert.equal(bot.friendCount,null);assert.equal(bot.avatarUrl,null);assert.equal(bot.friendCapacity,null);
  }
  const avatarUrl='https://steamcdn-a.akamaihd.net/steamcommunity/public/images/avatars/ab/'+'a'.repeat(40)+'_full.jpg';
  assert.equal(publicBotProfile({avatarUrl}).avatarUrl,avatarUrl);
});
test('session projection cannot expose resolver friends or raw personas', () => {
  const session={session:{lock:{_id:'lock',user:{_id:'wearer'}},config:{}},role:'wearer',userId:'wearer'};
  const result=publicMainSession(session,[],{notifications:{bot:{online:true,level:10,friendCount:20,friends:['private-friend-id'],personas:{secret:true}}}});
  assert.equal(result.notifications.bot.friendCapacity,300);
  assert.equal(JSON.stringify(result).includes('private-friend-id'),false);
  assert.equal(JSON.stringify(result).includes('secret'),false);
});
