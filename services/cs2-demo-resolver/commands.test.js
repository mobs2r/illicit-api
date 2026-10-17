'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { SteamCommands } = require('./commands');
const { BOT_STEAM_ID } = require('./messenger');
const sender = '76561198000000001';
function fixture() {
  let now = Date.now();
  const chat = new EventEmitter(), sends = [];
  chat.sendFriendMessage = async (...args) => { sends.push(args); };
  chat.ackFriendMessage = () => {};
  const resolver = { ready:true, steamOnline:true, steam:{ chat, steamID:{ getSteamID64:()=>BOT_STEAM_ID },myFriends:{[sender]:3} } };
  const inbox = new SteamCommands(resolver,()=>now);
  inbox.attach(); inbox.attach();
  const event = (message='!status',ordinal=0) => ({ steamid_friend:{getSteamID64:()=>sender},message,ordinal,server_timestamp:new Date(now),chat_entry_type:1 });
  return { inbox,resolver,chat,sends,event,advance:ms=>{now+=ms;} };
}
test('last and card accept a bounded Chaster username, not extra commands',()=>{
  for(const [input,expected] of [['!last mobs2r','last mobs2r'],['!LAST Mobs2r','last mobs2r'],['!card lsf_','last lsf_'],['!last pet.name','last pet.name'],['!last a b',null],['!last mobs2r\n!kick on',null],['!last <script>',null]]){
    const f=fixture();f.chat.emit('friendMessage',f.event(input));assert.equal(f.inbox.poll().commands[0]?.command ?? null,expected,input);
  }
});
test('Steam events queue case-insensitive commands once; echoes, strangers, stale messages and group chats cannot query',()=>{
  const f=fixture(); assert.equal(f.chat.listenerCount('friendMessage'),1);
  const e=f.event(' !STATUS '); f.chat.emit('friendMessage',e);f.chat.emit('friendMessage',e);
  for(const patch of [{local_echo:true},{chat_entry_type:2},{server_timestamp:new Date(0)},{message:'hello'},{message:'!'+ 'a'.repeat(101)}]) f.chat.emit('friendMessage',{...f.event('!last',1),...patch});
  f.chat.emit('chatMessage',f.event('!last',2));
  const batch=f.inbox.poll();assert.equal(batch.commands.length,1);assert.equal(batch.commands[0].command,'status');
  assert.equal(f.inbox.poll().commands.length,0);
  f.resolver.steam.myFriends[sender]=0;f.chat.emit('friendMessage',f.event('!last',3));assert.equal(f.inbox.jobs.size,1);
});
test('command lease recovers lost backend requests and replies target only the actual Steam sender',async()=>{
  const f=fixture();f.chat.emit('friendMessage',f.event('!last'));
  const job=f.inbox.poll().commands[0];f.advance(61000);assert.equal(f.inbox.poll().commands[0].id,job.id);
  await Promise.all([f.inbox.reply({id:job.id,message:'Report',steamId:BOT_STEAM_ID}),f.inbox.reply({id:job.id,message:'Report'})]);
  assert.deepEqual(f.sends,[[sender,'Report',{containsBbCode:false}]]);
  assert.equal((await f.inbox.reply({id:job.id,message:'Different'})).status,'sent');
  assert.equal((await f.inbox.reply({id:'forged',message:'Report'})).status,'rejected');
});
test('ambiguous sends never retry; friend revocation and wrong bot prevent replies',async()=>{
  const f=fixture();f.chat.emit('friendMessage',f.event());const job=f.inbox.poll().commands[0];
  f.chat.sendFriendMessage=async()=>{f.sends.push('attempt');throw Error('timeout');};
  assert.equal((await f.inbox.reply({...job,message:'Reply'})).status,'unknown');
  await f.inbox.reply({...job,message:'Reply'});assert.equal(f.sends.length,1);
  const x=fixture();x.chat.emit('friendMessage',x.event());const j=x.inbox.poll().commands[0];
  x.resolver.steam.steamID.getSteamID64=()=>sender;assert.equal((await x.inbox.reply({...j,message:'Reply'})).status,'offline');
  x.resolver.steam.steamID.getSteamID64=()=>BOT_STEAM_ID;x.resolver.steam.myFriends[sender]=0;
  assert.equal((await x.inbox.reply({...j,message:'Reply'})).status,'cancelled');assert.equal(x.sends.length,0);
});
test('unknown commands are dropped, three of them mute, and a queued command still gets a safe reply',async()=>{
  const f=fixture();
  for(let n=0;n<3;n++)f.chat.emit('friendMessage',f.event('!test',n));
  assert.equal(f.inbox.jobs.size,0);assert.equal(f.sends.length,0);
  f.chat.emit('friendMessage',f.event('!ping',3));assert.equal(f.inbox.jobs.size,0);
  f.advance(5*60*1000+1);f.chat.emit('friendMessage',f.event('!ping',4));
  assert.equal(f.inbox.poll().commands[0].command,'ping');
  const queued=fixture();queued.chat.emit('friendMessage',queued.event('!status'));
  queued.advance(121000);await queued.inbox.maintain();
  assert.equal(queued.sends.length,1);assert.match(queued.sends[0][1],/temporarily unavailable/);
  queued.advance(600000);queued.inbox.prune();assert.equal(queued.inbox.jobs.size,0);assert.equal(queued.inbox.seen.size,0);
});
test('commands do not share automatic report cooldown and support status then last',async()=>{
  const f=fixture();f.chat.emit('friendMessage',f.event('!status'));f.advance(3000);f.chat.emit('friendMessage',f.event('!last',1));
  for(const job of f.inbox.poll().commands)await f.inbox.reply({...job,message:job.command});
  assert.deepEqual(f.sends.map(x=>x[1]),['status','last']);
});

test('expanded commands and bounded match selection are parsed strictly',()=>{
  for(const [input,expected] of [['!QUEUE','queue'],['!matches','matches'],['!rank','rank'],['!stats','stats'],['!result','result'],['!settings','settings'],['!links','links'],['!ping','ping'],['!card','last'],['!history','matches'],['!commands','help'],[' !match   2 ','match 2'],['!match 5','match 5'],['!match 0',null],['!match 6',null],['!match 01',null],['!match 2 extra',null],['!settings off',null],['!unlock',null]]){
    const f=fixture();f.chat.emit('friendMessage',f.event(input));assert.equal(f.inbox.poll().commands[0]?.command ?? null,expected,input);
  }
});

test('chat settings accept explicit on/off only, with no arbitrary values or batched instructions',()=>{
  for(const [input,expected] of [['!cards on','cards on'],['!PRIVATE OFF','private off'],['!settings performance off','performance off'],['!kick on','kick on'],['!topfrag on','topfrag on'],['!task win:3','task win:3'],['!task off','task off'],['!settings task positive_kd:10','task positive_kd:10'],['!humiliation on','humiliation on'],['!task win:11',null],['!mode wingman off','mode wingman off'],['!modes','modes'],['!rules','rules'],['!mode faceit on',null],['!kick 9999',null],['!cards toggle',null],['!cards on extra',null],['!cards on\n!private off',null]]){
    const f=fixture();f.chat.emit('friendMessage',f.event(input));assert.equal(f.inbox.poll().commands[0]?.command ?? null,expected,input);
  }
});

test('card replies cannot replace the actual command sender with a supplied recipient',async()=>{
  const f=fixture();f.chat.emit('friendMessage',f.event('!last'));
  const upload=require('./card-fixture.cjs').cardFixture(f.resolver.steam);
  const job=f.inbox.poll().commands[0];
  const reply={id:job.id,steamId:BOT_STEAM_ID,imageUrl:'https://illicit.up.railway.app/api/chasterstrike/cards/'+'a'.repeat(64)+'.png'};
  assert.equal((await f.inbox.reply(reply)).status,'sent');await f.inbox.reply(reply);
  assert.equal(upload.calls.length,4);assert.equal(upload.calls.at(-1).body.get('friend_steamid'),sender);assert.equal(f.sends.length,0);
});

test('card upload failure explains the error once but ambiguous commits never trigger a second message',async()=>{
  for(const phase of ['upload','commit']){
    const f=fixture();f.chat.emit('friendMessage',f.event('!last'));
    require('./card-fixture.cjs').cardFixture(f.resolver.steam,{fetch:async(url,options)=>{
      if(phase==='upload'&&options.method==='PUT')return new Response(null,{status:403});
      if(phase==='commit'&&url.includes('/commitfileupload/'))throw Error('connection lost');
    }});
    const job=f.inbox.poll().commands[0],reply={id:job.id,imageUrl:require('./card-fixture.cjs').imageUrl};
    assert.equal((await f.inbox.reply(reply)).status,'unknown');await f.inbox.reply(reply);
    assert.equal(f.sends.length,phase==='upload'?1:0);
    if(f.sends.length){assert.equal(f.sends[0][0],sender);assert.match(f.sends[0][1],/could not upload/);}
  }
});
