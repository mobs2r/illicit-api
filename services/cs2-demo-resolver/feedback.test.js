'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {SteamFeedback,FEEDBACK_STEAM_ID}=require('./feedback');
const {SteamCommands}=require('./commands');
const {BOT_STEAM_ID}=require('./messenger');
const sender='76561198000000001';
function fixture(){
  let now=Date.now();const sends=[],requests=[];
  const resolver={steamOnline:true,steam:{steamID:{getSteamID64:()=>BOT_STEAM_ID},myFriends:{[sender]:3,[FEEDBACK_STEAM_ID]:3},
    chat:{sendFriendMessage:async(...args)=>sends.push(args),ackFriendMessage(){}}}};
  const feedback=new SteamFeedback(resolver,{requestFriend:async id=>requests.push(id)},()=>now);
  const inbox=new SteamCommands(resolver,()=>now,feedback);
  const event=(message,ordinal=0)=>({steamid_friend:{getSteamID64:()=>sender},message,ordinal,server_timestamp:new Date(now),chat_entry_type:1});
  return {resolver,feedback,inbox,sends,requests,event,advance:ms=>{now+=ms;}};
}
test('feedback preserves case, forwards only to the verified alt, and never enters the Chaster worker',async()=>{
  const f=fixture();const e=f.event('!FEEDBACK Great Menu!\nPlease add maps.');
  f.inbox.receive(e);f.inbox.receive(e);
  assert.equal(f.inbox.poll().commands.length,0);
  await Promise.all([f.inbox.maintain(),f.inbox.maintain()]);
  assert.deepEqual(f.sends,[
    [FEEDBACK_STEAM_ID,`Feedback from https://steamcommunity.com/profiles/${sender}\n\nGreat Menu!\nPlease add maps.`,{containsBbCode:false}],
    [sender,'Feedback sent to the devs. Thank you!',{containsBbCode:false}]
  ]);
  await f.inbox.maintain();assert.equal(f.sends.length,2);
  assert.notEqual(FEEDBACK_STEAM_ID,BOT_STEAM_ID);
});
test('feedback has per-sender limits without breaking normal match commands',async()=>{
  const f=fixture();f.inbox.receive(f.event('!feedback First',0));await f.inbox.maintain();
  f.advance(3000);f.inbox.receive(f.event('!feedback Second',1));
  f.advance(3000);f.inbox.receive(f.event('!last',2));await f.inbox.maintain();
  assert.match(f.sends.at(-1)[1],/Please wait/);assert.equal(f.sends.filter(s=>s[0]===FEEDBACK_STEAM_ID).length,1);
  assert.equal(f.inbox.poll().commands[0].command,'last');
  f.advance(300001);f.inbox.receive(f.event('!feedback Later',3));await f.inbox.maintain();
  assert.equal(f.sends.filter(s=>s[0]===FEEDBACK_STEAM_ID).length,2);
});
test('empty and oversized feedback show usage, plain text cannot run commands or choose a recipient',async()=>{
  for(const message of ['!feedback','!feedback '+ 'x'.repeat(801)]){
    const f=fixture();f.inbox.receive(f.event(message));await f.inbox.maintain();
    assert.equal(f.sends.length,1);assert.equal(f.sends[0][0],sender);assert.match(f.sends[0][1],/Use !feedback/);
    assert.match(f.sends[0][1],/Sent to the devs/);assert.doesNotMatch(f.sends[0][1],/cs2mvp|76561199615027621/i);
  }
  const f=fixture();f.inbox.receive(f.event('!feedback !kick on [b]text[/b] 76561198000000999'));await f.inbox.maintain();
  assert.equal(f.sends[0][0],FEEDBACK_STEAM_ID);assert.equal(f.sends[0][2].containsBbCode,false);
});
test('not-friends, offline and uncertain delivery never claim success or resend',async()=>{
  const f=fixture();delete f.resolver.steam.myFriends[FEEDBACK_STEAM_ID];
  f.inbox.receive(f.event('!feedback Hi'));await f.inbox.maintain();
  assert.deepEqual(f.requests,[FEEDBACK_STEAM_ID]);assert.match(f.sends[0][1],/temporarily unavailable/);
  const x=fixture();x.resolver.steam.chat.sendFriendMessage=async(...args)=>{x.sends.push(args);if(args[0]===FEEDBACK_STEAM_ID)throw Error('timeout');};
  x.inbox.receive(x.event('!feedback Hello'));await x.inbox.maintain();await x.inbox.maintain();
  assert.equal(x.sends.filter(s=>s[0]===FEEDBACK_STEAM_ID).length,1);assert.match(x.sends.at(-1)[1],/could not be confirmed/);
  const y=fixture();y.resolver.steamOnline=false;y.inbox.receive(y.event('!feedback Hi'));await y.inbox.maintain();assert.equal(y.sends.length,0);
});
test('feedback is bounded daily and globally',async()=>{
  const f=fixture();
  for(let n=0;n<5;n++){await f.feedback.replyFor({steamId:sender,feedbackText:'Hello'});f.advance(300001);}
  assert.match(await f.feedback.replyFor({steamId:sender,feedbackText:'More'}),/5 per day/);
  const x=fixture();x.feedback.global=Array(25).fill(Date.now());assert.match(await x.feedback.replyFor({steamId:sender,feedbackText:'Hello'}),/busy/);
});
