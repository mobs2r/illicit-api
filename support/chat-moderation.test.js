'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createChatModeration,ROOM_CHANNEL}=require('./chat-moderation');
const {accessRole}=require('./access-role');
const source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
const schema=fs.readFileSync(path.join(__dirname,'chat-moderation-schema.sql'),'utf8');
const [ADMIN,MOD,BANNER,OWNER,OTHER,VIEWER,SPOOF,DELETED]=Array.from({length:8},(_,i)=>`7656119800000000${i+1}`);
const ROOM='room_'+'a'.repeat(32),OTHER_ROOM='room_'+'b'.repeat(32);
const status=code=>error=>error.statusCode===code;
const copy=value=>structuredClone(value);

// A strict, account-scoped model of the SQL contract, not a production database.
// Queries must match a known statement; writes are snapshotted for rollback tests.
function fixture(options={}){
 let state={
  players:Object.fromEntries([ADMIN,MOD,BANNER,OWNER,OTHER,VIEWER,SPOOF,DELETED].map(id=>[id,{steam_id:id,username:id===SPOOF?'mobs2r':`Player ${id.slice(-1)}`,is_admin:id===ADMIN,deleted_at:id===DELETED?'deleted':null}])),
  moderators:{[MOD]:{can_moderate:true,can_ban:false},[BANNER]:{can_moderate:false,can_ban:true}},
  identities:[{account_id:OWNER,provider:'twitch',provider_user_id:'stream-111',username:'Owner'},{account_id:OTHER,provider:'kick',provider_user_id:'stream-222',username:'Other'}],
  rooms:[{channel:ROOM,owner_account_id:OWNER,provider:'twitch',provider_user_id:'stream-111',enabled:true},{channel:OTHER_ROOM,owner_account_id:OTHER,provider:'kick',provider_user_id:'stream-222',enabled:true}],
  messages:[{id:1,steam_id:VIEWER,channel:ROOM},{id:2,steam_id:VIEWER,channel:'general'},{id:3,steam_id:ADMIN,channel:ROOM},{id:4,steam_id:VIEWER,channel:'dm',recipient_steam_id:OWNER},{id:5,steam_id:VIEWER,channel:'nsfw'},{id:6,steam_id:OWNER,channel:ROOM},{id:7,steam_id:VIEWER,channel:OTHER_ROOM}].map(row=>({...row,moderation_status:'visible',recipient_steam_id:null,...row})),
  bans:[],globalBans:[],audit:[]
 };
 let snapshot=null,now=Date.parse('2026-09-13T12:00:00Z'),failure='',released=0;
 const calls=[];
 const active=ban=>ban.expires_at===null||ban.expires_at>now;
 const liveRooms=()=>state.rooms.filter(room=>room.enabled&&!state.players[room.owner_account_id]?.deleted_at&&state.identities.some(identity=>identity.account_id===room.owner_account_id&&identity.provider===room.provider&&identity.provider_user_id===room.provider_user_id));
 const db={async query(raw,args=[]){
  const sql=raw.replace(/\s+/g,' ').trim();calls.push({sql,args:copy(args)});
  if(failure&&sql.startsWith(failure))throw new Error('fixture write failed');
  if(sql==='BEGIN'){snapshot=copy(state);return {rows:[]};}
  if(sql==='COMMIT'){snapshot=null;return {rows:[]};}
  if(sql==='ROLLBACK'){state=snapshot||state;snapshot=null;return {rows:[]};}
  if(sql.startsWith('SELECT p.is_admin')){
   assert.match(sql,/p\.steam_id = \$1 AND p\.deleted_at IS NULL/);
   const player=state.players[args[0]];return {rows:player&&!player.deleted_at?[{...player,...state.moderators[args[0]]}]:[]};
  }
  if(sql.startsWith('SELECT r.channel, r.owner_account_id')){
   assert.match(sql,/ai\.provider_user_id = r\.provider_user_id/);assert.match(sql,/r\.enabled = true/);
   return {rows:liveRooms().filter(room=>room.channel===args[0])};
  }
  if(sql.startsWith('SELECT r.channel, r.provider')){
   assert.match(sql,/r.provider = ANY\(\$2::text\[\]\)/);
   return {rows:liveRooms().filter(room=>args[1].includes(room.provider)).map(room=>({...room,owned:room.owner_account_id===args[0]}))};
  }
  if(sql.startsWith('SELECT provider_user_id, username FROM auth_identities')){
   assert.match(sql,/account_id = \$1 AND provider = \$2/);assert.match(sql,/FOR SHARE/);
   return {rows:state.identities.filter(identity=>identity.account_id===args[0]&&identity.provider===args[1]).slice(0,1)};
  }
  if(sql.startsWith('INSERT INTO chat_stream_rooms')){
   const [channel,owner_account_id,provider,provider_user_id]=args;
   let room=state.rooms.find(row=>row.provider===provider&&row.provider_user_id===provider_user_id);
   if(room)Object.assign(room,{owner_account_id,enabled:true});else state.rooms.push(room={channel,owner_account_id,provider,provider_user_id,enabled:true});
   return {rows:[{channel:room.channel}]};
  }
  if(sql.startsWith('SELECT reason FROM chat_room_bans')){
   assert.match(sql,/account_id = \$1 AND channel = \$2/);assert.match(sql,/expires_at IS NULL OR expires_at > NOW\(\)/);
   return {rows:state.bans.filter(ban=>ban.account_id===args[0]&&ban.channel===args[1]&&active(ban))};
  }
  if(sql.startsWith('SELECT reason, expires_at FROM chat_bans'))return {rows:state.globalBans.filter(ban=>ban.account_id===args[0]&&active(ban))};
  if(sql.startsWith('SELECT id, steam_id, channel, recipient_steam_id FROM chat_messages')){
   assert.match(sql,/deleted_at IS NULL FOR UPDATE/);return {rows:state.messages.filter(row=>row.id===args[0]&&!row.deleted_at)};
  }
  if(sql.startsWith('UPDATE chat_messages SET moderation_status')){
   const row=state.messages.find(row=>row.id===args[0]);Object.assign(row,{moderation_status:'hidden',moderation_reason:args[1],moderated_by:args[2]});return {rows:[]};
  }
  if(sql.startsWith('SELECT steam_id FROM players'))return {rows:state.players[args[0]]&&!state.players[args[0]].deleted_at?[state.players[args[0]]]:[]};
  if(sql.startsWith('INSERT INTO chat_room_bans')){
   assert.match(sql,/ON CONFLICT \(account_id, channel\)/);
   const [account_id,channel,banned_by,reason,minutes]=args;
   state.bans=state.bans.filter(row=>row.account_id!==account_id||row.channel!==channel);
   state.bans.push({account_id,channel,banned_by,reason,expires_at:minutes===null?null:now+minutes*60000});return {rows:[]};
  }
  if(sql.startsWith('INSERT INTO chat_bans')){
   assert.match(sql,/ON CONFLICT \(steam_id\)/);
   const [account_id,banned_by,reason,minutes]=args;state.globalBans=state.globalBans.filter(row=>row.account_id!==account_id);
   state.globalBans.push({account_id,banned_by,reason,expires_at:minutes===null?null:now+minutes*60000});return {rows:[]};
  }
  if(sql.startsWith('DELETE FROM chat_room_bans')){
   assert.match(sql,/account_id = \$1 AND channel = \$2/);state.bans=state.bans.filter(row=>row.account_id!==args[0]||row.channel!==args[1]);return {rows:[]};
  }
  if(sql.startsWith('DELETE FROM chat_bans')){state.globalBans=state.globalBans.filter(row=>row.account_id!==args[0]);return {rows:[]};}
  if(sql.startsWith('INSERT INTO chat_moderation_audit')){state.audit.push(copy(args));return {rows:[]};}
  if(sql.startsWith('SELECT b.account_id')){
   assert.match(sql,/WHERE b.channel = \$1/);assert.match(sql,/WHERE \$2::boolean/);
   return {rows:[...state.bans.filter(row=>row.channel===args[0]&&active(row)).map(row=>({...row,global:false})),...(args[1]?state.globalBans.filter(active).map(row=>({...row,global:true})):[])]};
  }
  throw new Error(`Unmodelled SQL: ${sql}`);
 },release(){released++;}};
 const pool={query:db.query,connect:async()=>db};
 return {pool,moderation:createChatModeration(pool,{atlantis:false,...options}),calls,get state(){return state;},get released(){return released;},fail(prefix){failure=prefix;},advance(ms){now+=ms;}};
}

test('authority is read fresh from server account flags, never usernames, user metadata, or truthy role strings',async()=>{
 const f=fixture(),m=f.moderation;
 assert.deepEqual(await m.role(ADMIN),{admin:true,staff:true,canModerate:true,canBan:true});
 assert.deepEqual(await m.role(MOD),{admin:false,staff:true,canModerate:true,canBan:false});
 assert.deepEqual(await m.role(BANNER),{admin:false,staff:true,canModerate:false,canBan:true});
 for(const id of [SPOOF,VIEWER,DELETED,'not-an-account',null])assert.deepEqual(await m.role(id),{admin:false,staff:false,canModerate:false,canBan:false});
 Object.assign(f.state.players[SPOOF],{is_admin:'true',metadata:{admin:true},role:'admin'});assert.equal((await m.role(SPOOF)).admin,false);
 f.state.players[ADMIN].is_admin=false;assert.equal((await m.role(ADMIN)).admin,false);
});

test('room ownership is scoped to exact linked provider identity and is immediately lost on disconnect',async()=>{
 const f=fixture(),m=f.moderation;
 assert.equal((await m.capabilities(OWNER,ROOM)).roomOwner,true);
 assert.equal((await m.capabilities(OWNER,ROOM)).canBan,true);
 for(const channel of ['general','trade','nsfw',OTHER_ROOM,'dm','DM','room_bad','*'])assert.equal((await m.capabilities(OWNER,channel)).canBan,false);
 assert.equal((await m.capabilities(VIEWER,ROOM)).canModerate,false);
 assert.equal((await m.capabilities(null,ROOM)).roomOwner,false);
 f.state.identities[0].provider_user_id='not-the-same-provider-user';
 assert.equal((await m.capabilities(OWNER,ROOM)).roomOwner,false);
 assert.equal((await m.capabilities(ADMIN,ROOM)).canBan,false);
 await assert.rejects(m.assertChannel(ROOM),status(404));
 assert.ok(!(await m.listRooms(OWNER)).some(row=>row.channel===ROOM));
 f.state.identities[0].provider_user_id='stream-111';f.state.identities=[];
 await assert.rejects(m.restrict(OWNER,VIEWER,ROOM,5,'disconnected'),status(404));
 assert.equal(f.state.bans.length,0);assert.equal(f.state.audit.length,0);
});

test('room creation uses the authenticated account identity, reuses its room, and refuses unsupported or unlinked providers',async()=>{
 const f=fixture(),m=f.moderation;
 for(const provider of ['steam','discord','Twitch','https://twitch.tv/Owner','__proto__',''])await assert.rejects(m.createRoom(OWNER,provider),status(400));
 await assert.rejects(m.createRoom(VIEWER,'twitch'),status(403));
 const room=await m.createRoom(OWNER,'twitch');assert.equal(room.channel,ROOM);assert.equal(room.username,'Owner');
 assert.equal(f.state.rooms.length,2);assert.match(f.calls.find(row=>row.sql.startsWith('INSERT INTO chat_stream_rooms')).args[0],ROOM_CHANNEL);
 f.state.identities.push({account_id:VIEWER,provider:'kick',provider_user_id:'stream-new',username:'New streamer'});
 const added=await m.createRoom(VIEWER,'kick');assert.match(added.channel,ROOM_CHANNEL);assert.notEqual(added.channel,OTHER_ROOM);
 assert.equal((await m.capabilities(VIEWER,added.channel)).roomOwner,true);
});

test('Atlantis excludes NSFW and Kick even for administrators or previously-created rooms',async()=>{
 const f=fixture({atlantis:true}),m=f.moderation;
 await assert.rejects(m.assertChannel('nsfw'),status(403));
 assert.equal((await m.capabilities(ADMIN,'nsfw')).canModerate,false);
 await assert.rejects(m.hideMessage(ADMIN,5,'no adult bypass',true),status(403));
 await assert.rejects(m.restrict(ADMIN,VIEWER,'nsfw',5,'no adult bypass'),status(403));
 await assert.rejects(m.createRoom(OTHER,'kick'),status(400));
 assert.equal(await m.room(OTHER_ROOM),null);
 assert.equal((await m.capabilities(OTHER,OTHER_ROOM)).roomOwner,false);
 assert.equal((await m.capabilities(ADMIN,OTHER_ROOM)).canBan,false);
 assert.deepEqual((await m.listRooms(ADMIN)).map(room=>room.provider),['twitch']);
 const room=await m.createRoom(OWNER,'twitch');assert.equal(room.channel,ROOM);
 await m.restrict(OWNER,VIEWER,ROOM,5,'PG room moderation');
 assert.equal(f.state.bans.length,1);assert.equal(f.state.bans[0].channel,ROOM);
});

test('room owners cannot moderate outside their room, staff, themselves, or private DMs',async()=>{
 const f=fixture(),m=f.moderation;
 for(const id of [2,7])await assert.rejects(m.hideMessage(OWNER,id,'outside',true),status(403));
 await assert.rejects(m.hideMessage(OWNER,3,'staff',true),status(403));
 await assert.rejects(m.hideMessage(OWNER,6,'self',true),status(400));
 await assert.rejects(m.hideMessage(ADMIN,4,'private',true),status(404));
 for(const target of [ADMIN,MOD,BANNER])await assert.rejects(m.restrict(OWNER,target,ROOM,null,'staff'),status(403));
 for(const channel of ['dm','*','room_bad','room_'+'c'.repeat(32)])await assert.rejects(m.restrict(ADMIN,VIEWER,channel,null,'bad channel'),status(404));
 assert.equal(f.state.audit.length,0);assert.ok(f.state.messages.every(row=>row.moderation_status==='visible'));
});

test('global moderator capabilities remain distinct, and only a server admin can moderate staff or issue global restrictions',async()=>{
 const f=fixture(),m=f.moderation;
 await m.hideMessage(MOD,2,'moderator',false);
 await assert.rejects(m.restrict(MOD,VIEWER,'general',10,'no ban permission'),status(403));
 await assert.rejects(m.hideMessage(BANNER,1,'no hide permission',false),status(403));
 await m.restrict(BANNER,VIEWER,'general',10,'room restriction');
 await assert.rejects(m.restrict(BANNER,VIEWER,'general',10,'global',true),status(403));
 await assert.rejects(m.restrict(OWNER,VIEWER,ROOM,10,'global',true),status(403));
 await assert.rejects(m.hideMessage(MOD,3,'staff',false),status(403));
 await m.restrict(ADMIN,MOD,'general',null,'admin decision',true);
 assert.equal(f.state.globalBans[0].account_id,MOD);assert.equal(f.state.audit.at(-1)[2],'*');
});

test('hide locks the public message, requires fresh adult access for NSFW and commits a scoped audit before returning',async()=>{
 const f=fixture(),m=f.moderation;
 await assert.rejects(m.hideMessage(ADMIN,5,'adult',false),status(403));
 await m.hideMessage(ADMIN,5,'adult',true);
 const removed=await m.hideMessage(OWNER,1,'room cleanup',false);
 assert.deepEqual(removed,{id:1,steamId:VIEWER,channel:ROOM,recipientSteamId:''});
 assert.deepEqual(f.state.audit.at(-1),[OWNER,VIEWER,ROOM,'hide','room cleanup',1]);
 assert.equal(f.state.messages[0].moderation_status,'hidden');
 assert.equal(f.calls.at(-1).sql,'COMMIT');assert.equal(f.released,3);
});

test('timeouts and permanent bans are per account and room, expire correctly, and unban cannot remove another room restriction',async()=>{
 const f=fixture(),m=f.moderation;
 await m.restrict(OWNER,VIEWER,ROOM,5,'five minutes');
 await m.restrict(OTHER,VIEWER,OTHER_ROOM,null,'permanent');
 await assert.rejects(m.assertCanPost(VIEWER,ROOM),status(403));
 await m.assertCanPost(OWNER,ROOM);await m.assertCanPost(VIEWER,'general');
 f.advance(5*60000);await m.assertCanPost(VIEWER,ROOM);
 await assert.rejects(m.assertCanPost(VIEWER,OTHER_ROOM),status(403));
 assert.equal((await m.restrictions(OWNER,ROOM)).length,0);
 await m.unrestrict(OWNER,VIEWER,ROOM,false);
 await assert.rejects(m.assertCanPost(VIEWER,OTHER_ROOM),status(403));
 await assert.rejects(m.unrestrict(OWNER,VIEWER,OTHER_ROOM,false),status(403));
 await m.unrestrict(OTHER,VIEWER,OTHER_ROOM,false);await m.assertCanPost(VIEWER,OTHER_ROOM);
 assert.deepEqual(f.state.audit.at(-1).slice(0,4),[OTHER,VIEWER,OTHER_ROOM,'unban']);
});

test('room-owner restriction lists do not disclose site-wide bans, and only admins can remove them',async()=>{
 const f=fixture(),m=f.moderation;
 await m.restrict(ADMIN,VIEWER,'general',null,'site-wide',true);
 await m.restrict(OWNER,VIEWER,ROOM,30,'local');
 const owned=await m.restrictions(OWNER,ROOM);assert.equal(owned.length,1);assert.equal(owned[0].global,false);
 const admin=await m.restrictions(ADMIN,ROOM);assert.equal(admin.length,2);assert.ok(admin.some(row=>row.global));
 await assert.rejects(m.restrictions(VIEWER,ROOM),status(403));
 await assert.rejects(m.unrestrict(OWNER,VIEWER,ROOM,true),status(403));
 await m.unrestrict(OWNER,VIEWER,ROOM,false);assert.equal(f.state.globalBans.length,1);
 await m.unrestrict(ADMIN,VIEWER,'general',true);assert.equal(f.state.globalBans.length,0);
});

test('invalid message IDs, durations, missing/deleted targets and self restrictions fail without writes',async()=>{
 const f=fixture(),m=f.moderation;
 for(const id of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1'])await assert.rejects(m.hideMessage(ADMIN,id,'invalid',true),status(400));
 for(const minutes of [0,-1,.5,525601,Infinity,NaN,undefined,'5',true])await assert.rejects(m.restrict(ADMIN,VIEWER,'general',minutes,'invalid'),status(400));
 for(const target of ['76561198000000999',DELETED]){
  await assert.rejects(m.restrict(ADMIN,target,'general',5,'missing'),status(404));
  await assert.rejects(m.unrestrict(ADMIN,target,'general',false),status(404));
 }
 await assert.rejects(m.restrict(ADMIN,ADMIN,'general',5,'self'),status(400));
 assert.equal(f.state.bans.length,0);assert.equal(f.state.audit.length,0);
});

test('audit failures roll back hides, bans and unbans and always release the transaction connection',async()=>{
 for(const action of ['hide','restrict','unrestrict']){
  const f=fixture(),m=f.moderation;
  if(action==='unrestrict')await m.restrict(OWNER,VIEWER,ROOM,5,'fixture');
  const before=copy(f.state);f.fail('INSERT INTO chat_moderation_audit');
  await assert.rejects(action==='hide'?m.hideMessage(OWNER,1,'test',false):action==='restrict'?m.restrict(OWNER,VIEWER,ROOM,null,'test'):m.unrestrict(OWNER,VIEWER,ROOM,false),/fixture write failed/);
  assert.deepEqual(f.state,before);assert.equal(f.calls.at(-1).sql,'ROLLBACK');assert.ok(f.released>=1);
 }
 const f=fixture();f.fail('INSERT INTO chat_stream_rooms');await assert.rejects(f.moderation.createRoom(OWNER,'twitch'),/fixture write failed/);
 assert.equal(f.calls.at(-1).sql,'ROLLBACK');assert.equal(f.released,1);
});

function routes(f,{adult=false,limited=false,connected=true}={}){
 const entries=new Map(),broadcasts=[];const requireUser=()=>{};
 const context={app:Object.fromEntries(['get','post'].map(method=>[method,(route,...handlers)=>{assert.equal(handlers[0],requireUser);entries.set(`${method} ${route}`,handlers.at(-1));}])),requireUser,
  chatModeration:f.moderation,setNoStore:res=>{res.noStore=true;},dbConnected:connected,rateLimit:()=>!limited,
  isValidPlayerId:value=>/^\d{17}$/.test(value),requestHasAdultAccess:async()=>adult,broadcastChatDelete:value=>{assert.equal(f.calls.at(-1).sql,'COMMIT');broadcasts.push(value);}};
 const start=source.indexOf("app.post('/api/chat/moderation/message/:id/hide'"),end=source.indexOf("app.post('/api/game/deduct-coins'",start);
 assert.ok(start>0&&end>start);vm.runInNewContext(source.slice(start,end),context);
 return {broadcasts,async call(method,url,{actor=OWNER,body={},params={},query={}}={}){
  const res={code:200,status(code){this.code=code;return this;},json(value){this.body=value;return this;}};
  await entries.get(`${method} ${url}`)({steamId:actor,body,params,query},res);return res;
 }};
}

test('real moderation routes use authenticated identity and server capabilities, ignoring forged owner/admin and global strings',async()=>{
 const f=fixture(),r=routes(f);
 const spoof=await r.call('post','/api/chat/moderation/ban',{actor:VIEWER,body:{steamId:OTHER,channel:ROOM,minutes:5,isAdmin:true,role:'admin',roomOwner:true,actorId:OWNER}});
 assert.equal(spoof.code,403);assert.equal(f.state.bans.length,0);
 const local=await r.call('post','/api/chat/moderation/ban',{body:{steamId:VIEWER,channel:ROOM,minutes:5,global:'true',reason:'x'.repeat(200)}});
 assert.equal(local.code,200);assert.equal(f.state.bans.length,1);assert.equal(f.state.globalBans.length,0);assert.equal(f.state.bans[0].reason.length,160);
 const global=await r.call('post','/api/chat/moderation/ban',{body:{steamId:VIEWER,channel:ROOM,permanent:true,global:true}});
 assert.equal(global.code,403);
 const room=await r.call('post','/api/chat/rooms',{actor:VIEWER,body:{provider:'twitch',owner_account_id:OWNER,provider_user_id:'stream-111'}});assert.equal(room.code,403);
 const hidden=await r.call('post','/api/chat/moderation/message/:id/hide',{params:{id:'1'},body:{reason:'cleanup'}});
 assert.equal(hidden.code,200);assert.equal(r.broadcasts.length,1);assert.equal(hidden.noStore,true);
});

test('real moderation routes reject stale adult access, DMs, invalid targets and duration, unavailable database and rate limits',async()=>{
 const f=fixture(),r=routes(f);
 for(const [method,url,request] of [
  ['post','/api/chat/moderation/ban',{actor:ADMIN,body:{channel:'nsfw',steamId:VIEWER,minutes:5,adultAccess:true}}],
  ['get','/api/chat/moderation',{actor:ADMIN,query:{channel:'nsfw'}}],
  ['post','/api/chat/moderation/unban',{actor:ADMIN,body:{channel:'nsfw',steamId:VIEWER}}],
  ['post','/api/chat/moderation/message/:id/hide',{actor:ADMIN,params:{id:'5'},body:{adultAccess:true}}]
 ])assert.equal((await r.call(method,url,request)).code,403);
 assert.equal((await r.call('post','/api/chat/moderation/message/:id/hide',{actor:ADMIN,params:{id:'4'}})).code,404);
 for(const body of [{steamId:'not-valid',minutes:5},{steamId:OWNER,minutes:5},{steamId:VIEWER,minutes:0},{steamId:VIEWER,minutes:'Infinity'}]){
  assert.equal((await r.call('post','/api/chat/moderation/ban',{body:{channel:ROOM,...body}})).code,400);
 }
 assert.equal((await routes(f,{limited:true}).call('post','/api/chat/moderation/ban',{body:{channel:ROOM,steamId:VIEWER,minutes:5}})).code,429);
 assert.equal((await routes(f,{connected:false}).call('post','/api/chat/moderation/ban')).code,503);
 assert.equal(f.state.audit.length,0);assert.equal(r.broadcasts.length,0);
});

test('post/edit/reaction enforcement preserves global DM bans and rejects room restrictions without broadening their scope',async()=>{
 const f=fixture(),m=f.moderation;
 const start=source.indexOf('async function ensureChatCanPost('),end=source.indexOf('async function ensureChatThreadAllowed(',start);
 const ensure=vm.runInNewContext(`(${source.slice(start,end).trim()})`,{pool:f.pool,chatModeration:m});
 await m.restrict(OWNER,VIEWER,ROOM,10,'room');
 await assert.rejects(ensure(VIEWER,f.pool,ROOM),status(403));
 await ensure(VIEWER,f.pool,'general');await ensure(VIEWER,f.pool,'dm');
 await m.restrict(ADMIN,VIEWER,'general',null,'global',true);
 await assert.rejects(ensure(VIEWER,f.pool,'dm'),status(403));
 for(const [name,endName] of [['insertChatMessage','updateChatMessage'],['updateChatMessage','deleteChatMessage'],['toggleChatReaction','loadSteamEmotes']]){
  const begin=source.indexOf(`async function ${name}(`);const end=source.indexOf(`async function ${endName}(`,begin+1);
  assert.match(source.slice(begin,end>begin?end:begin+4000),/ensureChatCanPost\(accountId, client,/);
 }
});

test('a concurrent moderation hide cannot be undone by an already-started author edit',async()=>{
 const start=source.indexOf('async function updateChatMessage('),end=source.indexOf('async function deleteChatMessage(',start);
 const block=source.slice(start,end);let hidden=false,writes=0;
 const db={async query(sql){
  if(sql.startsWith('SELECT channel'))return {rows:[{channel:ROOM,recipient_steam_id:null,moderation_status:'visible'}]};
  if(sql.trim().startsWith('UPDATE chat_messages')){
   writes++;assert.match(sql,/AND moderation_status = 'visible'/);
   return {rows:hidden?[]:[{id:1}]};
  }
  throw new Error('unexpected edit query');
 }};
 const update=vm.runInNewContext(`(${block.trim()})`,{pool:db,ensureChatMessageAdultAccess:async()=>{},ensureChatCanPost:async()=>{},moderateChatBody:async()=>{hidden=true;return {body:'late edit',moderationStatus:'visible'};},resolveChatEmotesForBody:async()=>[],loadSingleChatMessage:async()=>({id:1})});
 await assert.rejects(update(VIEWER,1,'late edit',db),status(404));assert.equal(writes,1);assert.equal(hidden,true);
});

test('an owner grant is admin, and a core moderator can hide but not ban',async()=>{
 const pg=fixture({accessRole:async id=>id===VIEWER?'owner':id===MOD?'moderator':null});
 const owner=await pg.moderation.role(VIEWER);
 assert.equal(owner.admin,true);assert.equal(owner.canBan,true);
 const limited=await pg.moderation.role(MOD);
 assert.equal(limited.admin,false);assert.equal(limited.canModerate,true);assert.equal(limited.canBan,false);
 const coreModerator=fixture({accessRole:async id=>id===OTHER?'moderator':null});
 const granted=await coreModerator.moderation.role(OTHER);
 assert.equal(granted.admin,false);assert.equal(granted.staff,true);assert.equal(granted.canModerate,true);assert.equal(granted.canBan,false);
});

test('configured Atlantis staff are preserved without granting admin or Omerta permissions',async()=>{
 const pg=fixture({atlantis:true,staffIds:[VIEWER,DELETED]}),omerta=fixture({atlantis:false,staffIds:[VIEWER]});
 const role=await pg.moderation.role(VIEWER);assert.equal(role.staff,true);assert.equal(role.canBan,true);assert.equal(role.canModerate,true);assert.equal(role.admin,false);
 assert.equal((await pg.moderation.role(DELETED)).staff,false);assert.equal((await omerta.moderation.role(VIEWER)).staff,false);
 await assert.rejects(pg.moderation.authorize(OWNER,VIEWER,ROOM,'canBan'),status(403));
});

test('new room data and legacy role/ban authority are private to the server with constrained room keys and audit actions',()=>{
 for(const table of ['chat_stream_rooms','chat_room_bans','chat_moderation_audit','chat_moderators','chat_bans']){
  assert.match(schema,new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`));
  assert.match(schema,new RegExp(`REVOKE ALL ON[^;]*${table}[^;]*FROM PUBLIC, anon, authenticated`));
 }
 assert.match(schema,/PRIMARY KEY \(account_id, channel\)/);assert.match(schema,/UNIQUE \(provider, provider_user_id\)/);
 assert.match(schema,/action IN \('hide', 'restore', 'ban', 'timeout', 'unban'\)/);assert.doesNotMatch(schema,/SECURITY DEFINER|CREATE POLICY/i);
 const bootstrap=fs.readFileSync(path.join(__dirname,'schema-bootstrap.js'),'utf8');
 const { DIRECT_SQL_FILES } = require('./schema-bootstrap');
 assert.ok(DIRECT_SQL_FILES.includes('support/chat-moderation-schema.sql'));
 assert.match(bootstrap,/for \(const file of DIRECT_SQL_FILES\)/);
 assert.match(bootstrap,/readFileSync\(path\.join\(root, file\), 'utf8'\)/);
});

test('a missing core.has_role does not abort the moderation role query',async()=>{
 let aborted=false;
 const db={async query(sql){
  const text=sql.replace(/\s+/g,' ').trim();
  if(text.startsWith('SAVEPOINT'))return {rows:[]};
  if(text.startsWith('ROLLBACK TO SAVEPOINT')){aborted=false;return {rows:[]};}
  if(text.startsWith('RELEASE SAVEPOINT'))return {rows:[]};
  if(aborted)throw new Error('current transaction is aborted, commands ignored until end of transaction block');
  if(text.includes('core.has_role')){aborted=true;throw new Error('function core.has_role(text, text, text) does not exist');}
  if(text.includes('core.product_accounts'))return {rows:[]};
  if(text.includes('AS moderator'))return {rows:[{is_admin:true,moderator:false}]};
  if(text.startsWith('SELECT p.is_admin, m.can_moderate, m.can_ban'))return {rows:[{is_admin:true,can_moderate:false,can_ban:false}]};
  throw new Error(`unexpected query: ${text}`);
 }};
 const moderation=createChatModeration({}, {accessRole});
 const role=await moderation.role(ADMIN,db);
 assert.equal(aborted,false);
 assert.equal(role.admin,true);
 assert.equal(role.canBan,true);
 assert.equal(role.canModerate,true);
});
