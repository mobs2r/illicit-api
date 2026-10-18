'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createCommands,CANDIDATES,LATEST,RECENT}=require('./commands');
const steamId='76561198000000001';
function fixture() {
  const state={ candidates:[{session_id:'session',lock_id:'lock',chaster_user_id:'wearer',account_id:'account'}],
    lock:{_id:'lock',user:{_id:'wearer'},status:'locked',displayRemainingTime:true,hideTimeLogs:false},
    prefs:{enabled:false,discreet:false,performance:true},
    log:{map_name:'de_mirage',stats:{result:'win',kills:20,deaths:10,assists:3},action_status:'applied',applied_actions:[{name:'remove_time',seconds:600}]},
    connection:{connection_status:'ready'},identity:steamId,queries:[],sends:[],lastError:null };
  const deps={ enabled:()=>true,ensureSchema:async()=>{},steamIdentity:async()=>state.identity,chasterApi:async()=>({lock:state.lock}),
    pool:{query:async(sql,args)=>{state.queries.push([sql,args]);
      if(sql===CANDIDATES)return {rows:state.candidates};
      if(sql===LATEST)return {rows:state.log?[state.log]:[]};
      if(sql===RECENT)return {rows:state.recent || (state.log?[state.log]:[])};
      if(sql.includes('card_preferences'))return {rows:[state.prefs]};
      if(sql.includes('steam_connections'))return {rows:state.connection?[state.connection]:[]};
      if(sql.startsWith('SELECT last_error'))return {rows:state.lastError?[{last_error:state.lastError}]:[]};
      if(sql.includes('share_codes'))return {rows:[{queued:2,processing:1,failed:0}]};
      throw Error('Unexpected SQL');}},transport:async(route,body)=>{state.sends.push([route,body]);return {commands:[]};} };
  return {state,deps,service:createCommands(deps)};
}
test('keyholders choose a pet for last, with live role checks and recipient-specific privacy',async()=>{
  const f=fixture(),holderSteam='76561198000000009',issued=[];
  f.state.candidates=['mobs2r','secondpet','stranger'].map(name=>({session_id:name,lock_id:'lock-'+name,chaster_user_id:name}));
  f.deps.chasterApi=async path=>{const name=path.split('/').at(-1);return {lock:{_id:'lock-'+name,user:{_id:name,username:name},keyholder:{_id:name==='stranger'?'other-holder':'holder'},status:'locked',displayRemainingTime:true,hideTimeLogs:false}};};
  f.deps.steamIdentity=async who=>who==='holder'?holderSteam:who==='other-holder'?'76561198000000008':steamId;
  f.deps.cards={issue:async args=>{issued.push(args);return {imageUrl:'card'};}};
  const choice=await f.service.answer('last',holderSteam,true);
  assert.match(choice,/• !last mobs2r\n• !last secondpet/);assert.doesNotMatch(choice,/stranger/);assert.equal(issued.length,0);
  assert.deepEqual(await f.service.answer('last Mobs2r',holderSteam,true),{imageUrl:'card'});
  assert.equal(issued[0].sessionId,'mobs2r');assert.equal(issued[0].recipient,'holder');assert.equal(issued[0].steamId,holderSteam);
  assert.ok(f.state.queries.some(([sql,args])=>sql===LATEST&&args[0]==='lock-mobs2r'&&args[1]===steamId));
  assert.ok(f.state.queries.some(([sql,args])=>sql!==CANDIDATES&&sql.includes('card_preferences')&&args[0]==='mobs2r'&&args[1]==='holder'));
  assert.match(await f.service.answer('last stranger',holderSteam,true),/No active linked pet/);assert.equal(issued.length,1);
  f.state.candidates=f.state.candidates.slice(0,1);
  assert.deepEqual(await f.service.answer('last',holderSteam,true),{imageUrl:'card'},'Single pet needs no selector');
  assert.ok(f.state.queries.every(([sql])=>!/^\s*(UPDATE|INSERT|DELETE)/i.test(sql)));
});
test('status verifies sender and session, reports configuration, and works with automatic notifications off',async()=>{
  const {service,state}=fixture();const text=await service.answer('status',steamId,true);
  assert.match(text,/Steam: connected/);assert.match(text,/Resolver: ready/);assert.match(text,/Automatic reports: off/);assert.match(text,/2 queued/);
  assert.ok(state.queries.every(([sql])=>!/^\s*(UPDATE|INSERT|DELETE)/i.test(sql)));
  assert.match(await service.answer('status',steamId,false),/reconnecting/);
});

test('last issues a private card for the verified sender, including a linked holder',async()=>{
  const f=fixture();f.state.log.id='analysis';const calls=[];
  f.deps.cards={issue:async args=>{calls.push(args);return {imageUrl:'card'};}};
  assert.deepEqual(await f.service.answer('last',steamId,true),{imageUrl:'card'});
  assert.equal(calls[0].recipient,'wearer');
  f.state.lock.keyholder={_id:'holder'};
  f.deps.steamIdentity=async id=>id==='holder'?'76561198000000002':steamId;
  assert.deepEqual(await f.service.answer('last','76561198000000002',true),{imageUrl:'card'});
  assert.equal(calls[1].recipient,'holder');assert.equal(calls[1].steamId,'76561198000000002');
  assert.ok(f.state.queries.filter(([sql])=>sql===LATEST).every(([,args])=>args[1]===steamId));
});
test('last uses actual actions, respects hidden time, discreet preference and performance preference',async()=>{
  const {service,state}=fixture();let reply=await service.answer('last',steamId,true);
  assert.match(reply,/20 kills/);assert.match(reply,/10 minutes removed/);
  state.prefs.performance=false;reply=await service.answer('last',steamId,true);assert.doesNotMatch(reply,/20 kills/);
  state.prefs.discreet=true;reply=await service.answer('last',steamId,true);assert.match(reply,/Turn off Private/);assert.doesNotMatch(reply,/minutes|de_mirage/);
  state.prefs.discreet=false;
  for(const lock of [{displayRemainingTime:false},{hideTimeLogs:true},{displayRemainingTime:undefined},{hideTimeLogs:undefined}]){
    const saved={...state.lock};Object.assign(state.lock,lock);
    assert.doesNotMatch(await service.answer('last',steamId,true),/minutes|kills|de_mirage/);state.lock=saved;
  }
  const query=state.queries.find(([sql])=>sql===LATEST);assert.deepEqual(query[1],['lock',steamId,'session']);
});
test('missing account, revoked Steam, wrong wearer, wrong lock and unlocked sessions disclose no report',async()=>{
  for(const change of [s=>{s.candidates=[];},s=>{s.identity='other';},s=>{s.lock.user._id='holder';},s=>{s.lock._id='wrong';},s=>{s.lock.status='unlocked';}]){
    const {state,service}=fixture();change(state);assert.match(await service.answer('last',steamId,true),/No active linked/);
    assert.equal(state.queries.some(([sql])=>sql===LATEST),false);
  }
  const f=fixture();f.state.candidates.push({...f.state.candidates[0],session_id:'second'});
  assert.match(await f.service.answer('last',steamId,true),/More than one/);
});
test('help, missing match, missing history and attention states have actionable replies',async()=>{
  const {service,state}=fixture();
  const help=await service.answer('help',steamId,true);
  assert.match(help,/• !status.*\n• !last/);
  assert.match(help,/!feedback <text> — send to the devs/);
  assert.doesNotMatch(help,/cs2mvp|76561199615027621/i);
  assert.ok(help.split('\n').filter(line=>line.includes('!')).every(line=>line.startsWith('• !')));
  assert.match(help,/Rules \(keyholder \/ Self-Lock\):/);
  const links=await service.answer('links',steamId,true);assert.match(links,/https:\/\/x\.com\/ChasterStrike/);assert.doesNotMatch(links,/omerta\.chat/);
  assert.equal(state.queries.length,0);
  state.log=null;assert.match(await service.answer('last',steamId,true),/No analyzed match/);
  state.connection=null;assert.match(await service.answer('status',steamId,true),/save your Steam codes/);
  state.connection={connection_status:'rate_limited'};assert.match(await service.answer('status',steamId,true),/Steam rate limit/);
  state.connection={connection_status:'needs_attention'};assert.match(await service.answer('status',steamId,true),/Recheck/);
});
test('status reports blocked replays without revealing raw upstream data',async()=>{
  const {service,state}=fixture();state.lastError='Compressed Valve replay exceeds the configured size limit.';
  assert.match(await service.answer('status',steamId,true),/Blocked: replay exceeds/);
  state.lastError='secret upstream credential detail';const reply=await service.answer('status',steamId,true);
  assert.match(reply,/upstream service unavailable/);assert.doesNotMatch(reply,/secret/);
  state.prefs.discreet=true;assert.doesNotMatch(await service.answer('status',steamId,true),/queued|Blocked|Last attempt/);
});
test('worker consumes private inbox, sanitizes failures and never takes a caller-supplied reply recipient',async()=>{
  const f=fixture();const id='11111111-1111-4111-8111-111111111111';
  f.deps.transport=async(route,body)=>{f.state.sends.push([route,body]);return {commands:[{id,steamId,command:'last'}],resolverReady:true};};
  await f.service.tick();assert.equal(f.state.sends[1][0],'/commands/reply');assert.deepEqual(Object.keys(f.state.sends[1][1]),['id','message']);
  f.deps.chasterApi=async()=>{throw Error('secret');};f.deps.transport=async(route,body)=>{f.state.sends.push([route,body]);return {commands:[{id:'22222222-2222-4222-8222-222222222222',steamId,command:'last'}]};};await f.service.tick();assert.match(f.state.sends.at(-1)[1].message,/could not be verified/);assert.doesNotMatch(f.state.sends.at(-1)[1].message,/secret/);
});
test('real command inbox to worker to Steam reply completes status and last without lock writes',async()=>{
  const {EventEmitter}=require('node:events');
  const {SteamCommands}=require('../../services/cs2-demo-resolver/commands');
  const {BOT_STEAM_ID}=require('../../services/cs2-demo-resolver/messenger');
  const f=fixture(),chat=new EventEmitter(),messages=[];
  chat.sendFriendMessage=async(id,message)=>{assert.equal(id,steamId);messages.push(message);};
  chat.ackFriendMessage=()=>{};
  const inbox=new SteamCommands({ready:true,steamOnline:true,steam:{chat,myFriends:{[steamId]:3},steamID:{getSteamID64:()=>BOT_STEAM_ID}}});
  inbox.attach();
  assert.equal(inbox.health().commandWorkerReady,false);
  f.deps.transport=async(route,body)=>route==='/commands/poll'?inbox.poll():inbox.reply(body);
  const now=Date.now();
  for(const [ordinal,message] of ['!status','!last'].entries())chat.emit('friendMessage',{steamid_friend:{getSteamID64:()=>steamId},message,ordinal,chat_entry_type:1,server_timestamp:new Date(now-(1-ordinal)*3000)});
  await f.service.tick();
  assert.equal(messages.length,2);assert.ok(messages.some(m=>m.includes('Resolver: ready')));assert.ok(messages.some(m=>m.includes('10 minutes removed')));
  assert.deepEqual(inbox.health(),{commandsReady:true,commandWorkerReady:true,feedbackReady:false});
  await f.service.tick();assert.equal(messages.length,2);
});

test('new history commands stay bounded to the current wearer, lock and session',async()=>{
  const f=fixture();f.state.recent=[{...f.state.log,id:'newest',analyzed_at:'2026-09-28T10:00:00Z'},
    {...f.state.log,id:'older',map_name:'de_inferno',analyzed_at:'2026-09-27T10:00:00Z',applied_actions:[{name:'add_time',seconds:120}]}];
  const list=await f.service.answer('matches',steamId,true);
  assert.match(list,/1\. Mirage.*−10m/);assert.match(list,/2\. Inferno.*\+2m/);
  f.deps.cards={issue:async args=>({imageUrl:args.analysisId})};
  assert.deepEqual(await f.service.answer('match 2',steamId,true),{imageUrl:'older'});
  assert.match(await f.service.answer('match 5',steamId,true),/not available/);
  for(const command of ['match 0','match 6','match 01','match -1','match 2;delete'])assert.match(await f.service.answer(command,steamId,true),/!help/);
  assert.ok(f.state.queries.filter(([sql])=>sql===RECENT).every(([,args])=>JSON.stringify(args)===JSON.stringify(['lock',steamId,'session'])));
  assert.match(RECENT,/LIMIT 5$/);assert.match(RECENT,/ORDER BY analyzed_at DESC,id DESC/);
});

test('plain text result uses confirmed signed time, not planned time',async()=>{
  const f=fixture();f.state.log.planned_actions=[{name:'add_time',seconds:90000}];
  assert.match(await f.service.answer('result',steamId,true),/Time: −10m/);
  f.state.log.action_status='pending';assert.match(await f.service.answer('result',steamId,true),/Time: Pending/);
  f.state.log.action_status='failed';assert.match(await f.service.answer('result',steamId,true),/Time: Unconfirmed/);
  f.state.log.action_status='partial';assert.match(await f.service.answer('result',steamId,true),/confirmed portion only/);
  f.state.prefs.performance=false;assert.doesNotMatch(await f.service.answer('result',steamId,true),/20 K|Rank/);
});

test('recorded ranks remain separate by mode and map, statistics are labelled as recent only',async()=>{
  const f=fixture(),record=(mode,map,value)=>({...f.state.log,map_name:map,stats:{...f.state.log.stats,rank:{source:'demo',mode,map,value}}});
  f.state.recent=[record('premier','de_mirage',18000),record('competitive','de_mirage',9),record('competitive','de_inferno',8),record('wingman','de_inferno',5),record('premier','de_mirage',15000)];
  const ranks=await f.service.answer('rank',steamId,true);
  assert.match(ranks,/Premier  18,000/);assert.doesNotMatch(ranks,/15,000/);
  assert.match(ranks,/Mirage · Competitive  Gold Nova III/);assert.match(ranks,/Inferno · Competitive  Gold Nova II/);assert.match(ranks,/Wingman  Silver Elite/);
  const stats=await f.service.answer('stats',steamId,true);assert.match(stats,/Recent 5.*not lifetime/);assert.match(stats,/100 K \/ 50 D \/ 15 A/);assert.match(stats,/K\/D: 2.00/);
  f.state.recent=[{...f.state.log,stats:{kills:2,deaths:0}}];assert.match(await f.service.answer('stats',steamId,true),/no deaths recorded/);assert.match(await f.service.answer('rank',steamId,true),/No rank was recorded/);
});

test('new commands honor privacy, performance opt-out and revoked or ambiguous sessions',async()=>{
  for(const command of ['matches','rank','stats','result','queue']){
    for(const hide of [f=>{f.state.prefs.discreet=true;},f=>{f.state.lock.hideTimeLogs=true;},f=>{delete f.state.lock.hideTimeLogs;},f=>{f.state.lock.displayRemainingTime=false;}]){
      const f=fixture();hide(f);assert.match(await f.service.answer(command,steamId,true),/private/);
      assert.equal(f.state.queries.some(([sql])=>sql===LATEST||sql===RECENT||sql.includes('share_codes')),false);
    }
  }
  for(const command of ['rank','stats']){const f=fixture();f.state.prefs.performance=false;assert.match(await f.service.answer(command,steamId,true),/Performance sharing is off/);assert.equal(f.state.queries.some(([sql])=>sql===RECENT),false);}
  for(const command of ['matches','rank','stats','result','queue','settings','match 2']){
    const f=fixture();f.state.identity='revoked';assert.match(await f.service.answer(command,steamId,true),/No active linked/);assert.equal(f.state.queries.some(([sql])=>sql!==CANDIDATES),false);
    const g=fixture();g.state.candidates.push({...g.state.candidates[0],session_id:'second'});assert.match(await g.service.answer(command,steamId,true),/More than one/);
  }
});

test('holder queries use wearer queue and reports but the holder notification preferences',async()=>{
  const f=fixture(),holder='76561198000000002';f.state.lock.keyholder={_id:'holder'};f.deps.steamIdentity=async id=>id==='holder'?holder:steamId;
  for(const command of ['queue','status','matches','rank','stats','result'])await f.service.answer(command,holder,true);
  for(const [sql,args] of f.state.queries){
    if(sql===LATEST||sql===RECENT)assert.equal(args[1],steamId);
    if(sql.includes('share_codes')||sql.includes('steam_connections'))assert.equal(args[1],steamId);
    if(sql.includes('card_preferences')&&sql!==CANDIDATES)assert.deepEqual(args,['session','holder',holder]);
  }
});

test('queue distinguishes Valve download failures from limits; utility commands expose no secrets',async()=>{
  const f=fixture();f.state.lastError='Valve replay download returned HTTP 502.';
  assert.match(await f.service.answer('queue',steamId,true),/Valve replay download unavailable/);
  f.state.lastError='HTTP 429 secret';const queue=await f.service.answer('queue',steamId,true);assert.match(queue,/rate limit/);assert.doesNotMatch(queue,/secret/);
  const utilities=fixture();for(const command of ['help','links','ping'])assert.ok((await utilities.service.answer(command,steamId,true)).length<1500);
  assert.equal(utilities.state.queries.length,0);
  assert.match(await f.service.answer('settings',steamId,true),/Cards: off\nPrivate: off\nPerformance: on/);
  assert.ok(f.state.queries.every(([sql])=>!/^\s*(UPDATE|INSERT|DELETE)/i.test(sql)));
});

test('chat changes target verified actors, use existing rule permissions and reject ambiguous locks',async()=>{
  const {normalizeExtensionConfiguration}=require('./extension');
  const {editableConfiguration}=require('./workspace');
  const f=fixture(),writes=[];let config=normalizeExtensionConfiguration({});
  f.deps.changePreference=async(source,key,value,id)=>writes.push([source.userId,key,value,id]);
  f.deps.saveSettings=async(source,patch,id)=>{assert.equal(id,steamId);config=editableConfiguration(source,config,patch(config));writes.push(['config',config]);};
  f.deps.hydrate=async()=>({config});
  for(const command of ['cards on','private on','performance off','settings cards off'])assert.match(await f.service.answer(command,steamId,true),/Saved/);
  assert.deepEqual(writes[0],['wearer','cards',true,steamId]);
  assert.match(await f.service.answer('coop on',steamId,true),/Saved for future/);assert.equal(config.coopEnabled,true);
  assert.match(await f.service.answer('mode wingman off',steamId,true),/Saved/);assert.ok(!config.enabledModes.includes('wingman'));
  assert.match(await f.service.answer('rules',steamId,true),/coop: on/);assert.match(await f.service.answer('modes',steamId,true),/Available: premier/);
  f.state.lock.keyholder={_id:'holder'};
  assert.match(await f.service.answer('coop off',steamId,true),/Only your keyholder/);
  const before=writes.length;
  for(const command of ['coop on','mode wingman on','bombs off','kick on','freeze on','review on','leaderboard off'])assert.match(await f.service.answer(command,steamId,true),/Only your keyholder/);
  assert.equal(writes.length,before);
  f.state.candidates.push({...f.state.candidates[0],session_id:'second'});
  assert.match(await f.service.answer('cards on',steamId,true),/More than one/);assert.equal(writes.length,before);
  f.state.candidates.pop();f.state.identity='revoked';
  assert.match(await f.service.answer('cards on',steamId,true),/No active linked/);assert.equal(writes.length,before);
});

test('keyholder chat preferences belong to holder, and malformed changes never write',async()=>{
  const f=fixture(),holder='76561198000000002',writes=[];
  f.state.lock.keyholder={_id:'holder'};f.deps.steamIdentity=async id=>id==='holder'?holder:steamId;
  f.deps.changePreference=async(source,key,value,id)=>writes.push([source.role,source.userId,key,value,id]);
  assert.match(await f.service.answer('cards on',holder,true),/Saved/);
  assert.deepEqual(writes,[['keyholder','holder','cards',true,holder]]);
  let holderChange=false;f.deps.saveSettings=async(source,patch,id)=>{assert.equal(source.role,'keyholder');assert.equal(id,holder);holderChange=patch({scoring:'rank_v2'}).coopEnabled;};
  assert.match(await f.service.answer('coop on',holder,true),/Saved/);assert.equal(holderChange,true);
  for(const command of ['cards toggle','cards on extra','mode faceit on','mode casual on','mode deathmatch on','mode premier true','kick 300','settings __proto__ on','unlock','freeze on\ncoop off'])assert.match(await f.service.answer(command,holder,true),/!help/);
  assert.equal(writes.length,1);
  const text=await f.service.answer('settings',holder,true);assert.doesNotMatch(text,/read-only/);assert.match(text,/!cards on\/off/);
});

test('status includes classic sessions without lock times, tokens, or lock ids', async () => {
  const f = fixture();
  f.state.candidates = [];
  const original = f.deps.pool.query;
  f.deps.pool.query = async (sql, args) => {
    if (String(sql).includes("game_id IN ('css','cs16')")) return { rows: [{ game_id: 'css', status: 'active' }, { game_id: 'cs16', status: 'created' }] };
    return original(sql, args);
  };
  const alone = await f.service.answer('status', steamId, true);
  assert.match(alone, /Counter-Strike: Source: active Locked Launch session/);
  assert.match(alone, /Counter-Strike 1.6: active Locked Launch session/);
  assert.match(alone, /No CS2 session is linked/);
  assert.doesNotMatch(alone, /ends_at|bridge token|lock id|omerta\.chat/i);
  f.state.candidates = [{ session_id: 'session', lock_id: 'lock', chaster_user_id: 'wearer', account_id: 'account' }];
  const linked = await f.service.answer('status', steamId, true);
  assert.match(linked, /Steam: connected/);
  assert.match(linked, /Counter-Strike: Source: active Locked Launch session/);
  assert.doesNotMatch(linked, /omerta\.chat/);
});

test('status reports an active Garry\'s Lock session without minutes or links', async () => {
  const quiet = fixture();
  quiet.state.candidates = [];
  quiet.deps.gmodStatus = async id => {
    assert.equal(id, steamId);
    return { active: true, ruleCount: 2 };
  };
  const alone = await createCommands(quiet.deps).answer('status', steamId, true);
  assert.equal(alone, "Garry's Lock: active session, 2 rules.");
  assert.doesNotMatch(alone, /minute|https?:/i);
  const linked = fixture();
  linked.deps.gmodStatus = async () => ({ active: true, ruleCount: 1 });
  const detailed = await createCommands(linked.deps).answer('status', steamId, true);
  assert.match(detailed, /Steam: connected/);
  assert.match(detailed, /Garry's Lock: active session, 1 rules\./);
  assert.doesNotMatch(detailed, /minute|https?:\/\/chaster|omerta\.chat/i);
  linked.state.prefs.discreet = true;
  const hidden = await createCommands(linked.deps).answer('status', steamId, true);
  assert.match(hidden, /Garry's Lock: active session\./);
  assert.doesNotMatch(hidden, /rules/);
});

test('status with no CS2 session combines classic, TF2, and Garry\'s Lock lines', async () => {
  const f = fixture();
  f.state.candidates = [];
  const original = f.deps.pool.query;
  f.deps.pool.query = async (sql, args) => {
    if (String(sql).includes("game_id IN ('css','cs16')")) return { rows: [{ game_id: 'css', status: 'active' }] };
    return original(sql, args);
  };
  f.deps.tf2Status = async () => 'TF2: active session.';
  f.deps.gmodStatus = async () => ({ active: true, ruleCount: 3 });
  const alone = await createCommands(f.deps).answer('status', steamId, true);
  assert.equal(alone, "Counter-Strike: Source: active Locked Launch session.\nTF2: active session.\nGarry's Lock: active session, 3 rules.");
});

test('an active CS2 status appends classic, TF2, and Garry\'s Lock', async () => {
  const f = fixture();
  const original = f.deps.pool.query;
  f.deps.pool.query = async (sql, args) => {
    if (String(sql).includes("game_id IN ('css','cs16')")) return { rows: [{ game_id: 'cs16', status: 'active' }] };
    return original(sql, args);
  };
  f.deps.tf2Status = async () => 'TF2: active session.';
  f.deps.gmodStatus = async () => ({ active: true, ruleCount: 4 });
  const text = await createCommands(f.deps).answer('status', steamId, true);
  assert.match(text, /Steam: connected/);
  assert.match(text, /TF2: active session/);
  assert.match(text, /Garry's Lock: active session, 4 rules/);
  assert.match(text, /Counter-Strike 1.6: active Locked Launch session/);
});

test('worker applies ordered switches once when a reply is retried',async()=>{
  const f=fixture(),writes=[];
  f.deps.changePreference=async(source,key,value)=>writes.push(value);
  const jobs=[{id:'11111111-1111-4111-8111-111111111111',steamId,command:'cards on'},{id:'22222222-2222-4222-8222-222222222222',steamId,command:'cards off'}];
  f.deps.transport=async(route)=>{if(route==='/commands/poll')return {commands:jobs};throw Error('reply temporarily unavailable');};
  await f.service.tick();await f.service.tick();assert.deepEqual(writes,[true,false]);
});
