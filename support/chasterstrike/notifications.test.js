'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createNotifications,messageFor,resolverTransport,DEFAULTS}=require('./notifications');
const {publicMainSession}=require('./extension');
const source={role:'wearer',userId:'wearer',session:{sessionId:'session',lock:{_id:'lock',user:{_id:'wearer'},keyholder:{_id:'holder'}}}};
const detailed={enabled:true,discreet:false,performance:true};
const visible={displayRemainingTime:true,hideTimeLogs:false};
const log={action_status:'applied',map_name:'de_mirage',stats:{kills:24,deaths:12,assists:7,result:'win',clutchesWon:2},applied_actions:[{name:'remove_time',seconds:600}],planned_actions:[{name:'remove_time',seconds:1800}]};
test('linked participants receive persistent card defaults without overwriting opt-outs',async()=>{
  const queries=[],service=createNotifications({pool:{query:async(sql,args)=>queries.push([sql,args])},steamIdentity:async()=> '76561198000000001'});
  const live={...source,session:{...source.session,lock:{...source.session.lock,status:'locked'}}};
  for(const actor of [live,{...live,role:'keyholder',userId:'holder'}])await service.initialize(actor);
  assert.deepEqual(queries.map(q=>q[1][1]),['wearer','holder']);
  assert.ok(queries.every(q=>q[0].includes('ON CONFLICT(session_id,chaster_user_id) DO NOTHING')));
  assert.equal(DEFAULTS.enabled,true);
});

test('chat preference updates touch only requested field and cancel only actor queued cards',async()=>{
  const queries=[],steam='76561198000000001';let released=0;
  const client={query:async(sql,args)=>{queries.push([sql,args]);return {rows:[]};},release:()=>released++};
  const service=createNotifications({pool:{connect:async()=>client},steamIdentity:async()=>steam,enabled:()=>true,saveSession:async()=>{}});
  const holder={...source,role:'keyholder',userId:'holder'};
  await service.changePreference(holder,'cards',false,steam);
  const write=queries.find(([sql])=>sql.startsWith('INSERT'));assert.deepEqual(write[1],['session','holder',steam,false]);
  const update=write[0].split('DO UPDATE SET')[1];assert.match(update,/enabled=EXCLUDED.enabled/);assert.doesNotMatch(update,/discreet=|identity_only=|performance=/);
  assert.deepEqual(queries.find(([sql])=>sql.startsWith('UPDATE'))[1],['session','holder']);
  queries.length=0;await service.changePreference(source,'private',true,steam);
  assert.match(queries.find(([sql])=>sql.startsWith('INSERT'))[0],/identity_only=true/);
  assert.equal(queries.at(-1)[0],'COMMIT');assert.equal(released,2);
  queries.length=0;await assert.rejects(service.changePreference(source,'cards',true,'76561198000000002'),/Reconnect/);
  await assert.rejects(service.changePreference(source,'__proto__',true,steam),/Use cards/);assert.equal(queries.length,0);
});

test('messages report actual applied time, never the larger planned reward',()=>{
  const text=messageFor(log,detailed,visible);
  assert.match(text,/10 minutes removed/);assert.doesNotMatch(text,/30 minutes/);
  assert.match(text,/24 kills \/ 12 deaths \/ 7 assists/);assert.match(text,/2 clutch wins/);
  assert.match(messageFor({...log,applied_actions:[{name:'add_time',seconds:120},{name:'freeze'}]},detailed,visible),/2 minutes added[\s\S]*lock was frozen/);
});
test('discreet and Chaster hidden-time/history settings never disclose stats, lock details or amounts',()=>{
  for(const [prefs,lock] of [[DEFAULTS,visible],[detailed,{}],[detailed,{...visible,displayRemainingTime:false}],[detailed,{...visible,hideTimeLogs:true}]]){
    const text=messageFor(log,prefs,lock);assert.doesNotMatch(text,/24|10|lock|Chaster|mirage/);assert.match(text,/report is ready/);
  }
  assert.doesNotMatch(messageFor(log,{...detailed,performance:false},visible),/kills|clutch|Nice/);
});
test('manual, failed, partial, skipped and malformed data cannot fabricate successful relief',()=>{
  assert.match(messageFor({...log,action_status:'pending'},detailed,visible),/Awaiting review/);
  assert.doesNotMatch(messageFor({...log,action_status:'failed'},detailed,visible),/minutes removed/);
  assert.match(messageFor({...log,action_status:'partial'},detailed,visible),/10 minutes removed[\s\S]*Only the changes above are confirmed/);
  assert.match(messageFor({...log,action_status:'skipped',applied_actions:[]},detailed,visible),/No lock change/);
  assert.doesNotMatch(messageFor({...log,map_name:'https://spam.test/\n/command'},detailed,visible),/spam|command/);
});
function harness(patch={}) {
  const writes=[],sends=[];
  const row={...log,wearer_id:'wearer',session_id:'session',chaster_user_id:'wearer',steam_id:'76561198000000001',player_steam_id:'76561198000000001',lock_id:'lock',chaster_lock_id:'lock',enabled:true,discreet:false,performance:true,session_status:'active',stats:{...log.stats,automation:{extensionSessionId:'session'}},analyzed_at:'2026-09-28',enabled_at:'2026-09-27',...patch};
  let current={...row};
  const deps={pool:{query:async(sql,args)=>{
    if(sql.includes('SET status=$2')){writes.push(args);return {rows:[]};}
    if(sql.startsWith('SELECT p.enabled'))return {rows:[current]};
    if(sql.startsWith('SELECT p.*'))return {rows:[row]};
    return {rows:[]};
  }},enabled:()=>true,ensureSchema:async()=>{},rateLimit:()=>true,
    chasterApi:async()=>({lock:{_id:'lock',user:{_id:'wearer'},status:'locked',...visible}}),
    steamIdentity:async actor=>actor==='wearer'?row.player_steam_id:row.steam_id,
    cards:{issue:async()=>({imageUrl:'https://illicit.up.railway.app/api/chasterstrike/cards/'+ 'a'.repeat(64)+'.png'})},
    transport:async(route,body)=>{sends.push([route,body]);return {status:'sent'};}};
  const service=createNotifications(deps);
  const job={recipient_user_id:'wearer',id:'11111111-1111-4111-8111-111111111111',session_id:'session',analysis_id:'analysis',phase:'result'};
  return {deps,row,writes,sends,service,job,setCurrent:value=>{current=value;}};
}
test('notification delivery rechecks current lock, identity, permissions and consent',async()=>{
  const h=harness();await h.service.deliver(h.job);
  assert.equal(h.sends.length,1);assert.equal(h.sends[0][1].steamId,h.row.steam_id);assert.match(h.sends[0][1].imageUrl,/\/cards\//);
  assert.deepEqual(h.writes[0],[h.job.id,'sent','sent']);
  for(const patch of [{enabled:false},{player_steam_id:'other'},{session_status:'deleted'},{chaster_lock_id:'other'},{stats:{automation:{extensionSessionId:'other'}}},{enabled_at:'2026-09-29'}]){
    const x=harness(patch);await x.service.deliver(x.job);assert.equal(x.sends.length,0);assert.equal(x.writes[0][1],'cancelled');
  }
  for(const remote of [{_id:'wrong'},{_id:'lock',user:{_id:'other'},status:'locked'},{_id:'lock',user:{_id:'wearer'},status:'unlocked'}]){
    const x=harness();x.deps.chasterApi=async()=>({lock:remote});await x.service.deliver(x.job);assert.equal(x.sends.length,0);
  }
  const revoked=harness();revoked.setCurrent({enabled:false});await revoked.service.deliver(revoked.job);assert.equal(revoked.sends.length,0);
});
test('identity changes and superseded review results cancel before contacting Steam',async()=>{
  const h=harness();h.deps.steamIdentity=async()=> '76561198000000002';await h.service.deliver(h.job);assert.equal(h.sends.length,0);
  const review=harness({action_status:'pending'});review.job.phase='review';review.setCurrent({...review.row,action_status:'applied'});
  await review.service.deliver(review.job);assert.equal(review.sends.length,0);assert.equal(review.writes[0][2],'superseded');
});

test('holder receives cards only for their current wearer and their own verified Steam identity',async()=>{
  const h=harness({chaster_user_id:'holder',steam_id:'76561198000000002'});h.job.recipient_user_id='holder';
  h.deps.chasterApi=async()=>({lock:{_id:'lock',status:'locked',user:{_id:'wearer'},keyholder:{_id:'holder'},...visible}});
  await h.service.deliver(h.job);assert.equal(h.sends.length,1);assert.equal(h.sends[0][1].steamId,'76561198000000002');
  h.deps.chasterApi=async()=>({lock:{_id:'lock',status:'locked',user:{_id:'wearer'},keyholder:{_id:'new-holder'},...visible}});
  await h.service.deliver(h.job);assert.equal(h.sends.length,1);assert.equal(h.writes.at(-1)[1],'cancelled');
});
test('only proven pre-send failures retry; uncertain network outcomes are terminal',async()=>{
  for(const status of ['offline','add_friend','rate_limited','busy','unavailable']){
    const h=harness();h.deps.transport=async()=>({status,retryable:true});await h.service.deliver(h.job);assert.equal(h.writes[0][1],'queued');
  }
  for(const result of [{status:'unknown'},{status:'sent',retryable:true},{status:'unexpected',retryable:true}]){
    const h=harness();h.deps.transport=async()=>result;await h.service.deliver(h.job);assert.equal(h.writes[0][1],result.status==='sent'?'sent':'unknown');
  }
  const h=harness();h.deps.transport=async()=>{throw new Error('timeout after Steam accepted');};await h.service.deliver(h.job);assert.equal(h.writes[0][1],'unknown');
});

test('automatic worker isolates recipient failures and retries only unsent cards without lock writes',async()=>{
  for(const failure of ['render','uncertain']){
    const jobs=['wearer','holder'].map((recipient,index)=>({id:`job-${index}`,session_id:'session',analysis_id:'analysis',phase:'result',recipient_user_id:recipient,status:'queued',due:true}));
    const steam={wearer:'76561198000000001',holder:'76561198000000002'},queries=[],sends=[],issues=[];
    let firstFailure=true;
    const row=recipient=>({...log,enabled:true,session_status:'active',session_id:'session',lock_id:'lock',chaster_lock_id:'lock',wearer_id:'wearer',chaster_user_id:recipient,steam_id:steam[recipient],player_steam_id:steam.wearer,analyzed_at:'2026-10-01',enabled_at:'2026-09-27',stats:{...log.stats,automation:{extensionSessionId:'session'}}});
    const service=createNotifications({enabled:()=>true,ensureSchema:async()=>{},pool:{query:async(sql,args)=>{
      queries.push(sql);
      if(sql.startsWith("UPDATE chasterstrike_card_deliveries SET status='sending'")){
        const job=jobs.find(item=>item.status==='queued'&&item.due);
        if(!job)return {rows:[]};job.status='sending';job.due=false;return {rows:[{...job}]};
      }
      if(sql.startsWith('SELECT p.*'))return {rows:[row(args[2])]};
      if(sql.startsWith('SELECT p.enabled'))return {rows:[row(args[1])]};
      if(sql.startsWith('UPDATE chasterstrike_card_deliveries SET status=$2'))jobs.find(item=>item.id===args[0]).status=args[1];
      return {rows:[]};
    }},chasterApi:async route=>{
      assert.equal(route,'/sessions/session');
      return {lock:{_id:'lock',status:'locked',user:{_id:'wearer'},keyholder:{_id:'holder'},...visible}};
    },steamIdentity:async actor=>steam[actor],cards:{issue:async input=>{
      issues.push(input.recipient);
      if(input.recipient==='wearer'&&failure==='render'&&firstFailure){firstFailure=false;throw Error('Renderer temporarily unavailable');}
      return {imageUrl:'https://fixture.test/card.png'};
    }},transport:async(route,body)=>{
      assert.equal(route,'/messages');sends.push(body);
      if(body.steamId===steam.wearer&&failure==='uncertain'&&firstFailure){firstFailure=false;throw Error('Steam acknowledgement lost');}
      return {status:'sent'};
    }});
    await service.tick();
    assert.equal(jobs[0].status,failure==='render'?'queued':'unknown');
    assert.equal(jobs[1].status,'sent','Holder delivery continues after wearer failure');
    for(const job of jobs)job.due=true;
    await service.tick();
    assert.equal(jobs[0].status,failure==='render'?'sent':'unknown');
    assert.equal(sends.filter(item=>item.steamId===steam.holder).length,1,'Successful holder card is not resent');
    assert.equal(sends.filter(item=>item.steamId===steam.wearer).length,1,'An ambiguous send is not blindly retried');
    assert.deepEqual(issues,failure==='render'?['wearer','holder','wearer']:['wearer','holder']);
    assert.ok(queries.filter(sql=>/^\s*(UPDATE|INSERT|DELETE)/.test(sql)).every(sql=>/^\s*(?:UPDATE|INSERT INTO|DELETE FROM) chasterstrike_(?:card_deliveries|card_links|bot_messages)\b/.test(sql)),'Worker writes notification tables only');
  }
});
test('holder cannot read or write wearer notifications and request recipient IDs are ignored',async()=>{
  const routes=new Map(),queries=[];
  const deps={pool:{query:async(sql,args)=>{queries.push([sql,args]);return {rows:[]};}},enabled:()=>true,ensureSchema:async()=>{},rateLimit:()=>true,steamIdentity:async()=> '76561198000000001',saveSession:async()=>{}};
  const service=createNotifications(deps);service.register({post:(url,...handlers)=>routes.set(url,handlers.at(-1))},()=>{});
  const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  const holder={...source,role:'keyholder',userId:'holder'};
  assert.equal((await service.preference(holder)).enabled,true);
  assert.deepEqual(queries[0][1],['session','holder']);queries.length=0;
  await routes.get('/api/chasterstrike/extension/notifications')({chasterExtensionSession:holder,body:{...detailed,steamId:'76561198000000002'}},res);
  assert.equal(res.code,undefined);assert.equal(queries.find(([sql])=>sql.startsWith('INSERT'))[1][1],'holder');queries.length=0;
  await routes.get('/api/chasterstrike/extension/notifications')({chasterExtensionSession:source,body:{...detailed,steamId:'76561198000000002'}},res);
  const write=queries.find(([sql])=>sql.startsWith('INSERT'));assert.equal(write[1][2],'76561198000000001');
  assert.equal(publicMainSession(holder,[],{notifications:detailed}).notifications.enabled,true);
});
test('queue SQL has durable deduplication, atomic claiming and no blind recovery of sends',async()=>{
  const sql=fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8');
  for(const table of ['card_preferences','card_deliveries','card_links']){
    assert.ok(sql.includes(`ALTER TABLE chasterstrike_${table} ENABLE ROW LEVEL SECURITY`));
    assert.ok(sql.includes(`REVOKE ALL ON chasterstrike_${table} FROM PUBLIC, anon, authenticated`));
  }
  assert.match(sql,/UNIQUE\(session_id,recipient_user_id,analysis_id,phase\)/);
  const code=fs.readFileSync(__filename.replace('notifications.test.js','notifications.js'),'utf8');
  assert.match(code,/FOR UPDATE SKIP LOCKED/);assert.match(code,/SET status='unknown'.*WHERE status='sending'/);
  assert.match(code,/l\.analyzed_at>=p\.enabled_at/);assert.match(code,/l\.source_type='share_code'/);
});
test('transport never follows redirects, never exposes credentials and fails closed on HTTP errors',async()=>{
  let captured;
  const send=resolverTransport('https://resolver.test/resolve','private-token',async(url,options)=>{captured={url:String(url),options};return {ok:true,json:async()=>({status:'sent'})};});
  assert.deepEqual(await send('/messages',{id:'job'}),{status:'sent'});
  assert.equal(captured.url,'https://resolver.test/messages');assert.equal(captured.options.redirect,'error');
  await assert.rejects(resolverTransport('https://resolver.test','secret',async()=>({ok:false}))('/messages',{}),/unavailable/);
});

test('bot health is cached, reflects actual connectivity, and fails to Unknown',async()=>{
  const h=harness();let calls=0;h.deps.transport=async route=>{calls++;assert.equal(route,'/messages/health');return {online:true,autoAccept:true,level:12,friendCount:27,friends:{secret:3}};};
  const results=await Promise.all([h.service.preference(source),h.service.preference(source)]);
  assert.equal(calls,1);assert.deepEqual(results[0].bot,{online:true,autoAccept:true,avatarUrl:null,level:13,friendCount:27,friendCapacity:315,configured:true});
  assert.equal(results[0].identityOnly,true,'New preference UI uses identity-only privacy');
  await h.service.preference(source);assert.equal(calls,1);
  const failed=harness();failed.deps.transport=async()=>{throw Error('private upstream detail');};
  assert.deepEqual((await failed.service.preference(source)).bot,{configured:true,online:null,autoAccept:false});
});
test('Check forwards a live profile refresh and returns only aggregate bot data',async()=>{
  const routes=new Map(),calls=[];
  const h=harness();
  h.deps.ensureSchema=async()=>{};h.deps.rateLimit=()=>true;
  h.deps.transport=async(route,body)=>{
    calls.push([route,body]);
    return route==='/messages/status'?{status:'ready'}:{online:true,level:13,friendCount:27,friends:{secret:3}};
  };
  h.service.register({post:(url,...handlers)=>routes.set(url,handlers.at(-1))},()=>{});
  const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
  await routes.get('/api/chasterstrike/extension/notifications/check')({chasterExtensionSession:source},res);
  assert.equal(res.code,undefined);
  assert.deepEqual(calls.at(-1),['/messages/health',{refresh:true}]);
  assert.equal(res.body.bot.level,13);assert.equal(res.body.bot.friendCapacity,315);
  assert.equal(JSON.stringify(res.body).includes('secret'),false);
});

test('privacy version persists for the authenticated actor without rewriting legacy preferences',async()=>{
  const routes=new Map(),queries=[];
  const deps={pool:{query:async(sql,args)=>{queries.push([sql,args]);return {rows:sql.startsWith('SELECT enabled')?[{discreet:true,identity_only:false}]:[]};}},enabled:()=>false,ensureSchema:async()=>{},rateLimit:()=>true,steamIdentity:async()=> '76561198000000001',saveSession:async()=>{}};
  const service=createNotifications(deps);service.register({post:(url,...handlers)=>routes.set(url,handlers.at(-1))},()=>{});
  assert.equal((await service.preference(source)).identityOnly,false);
  const handler=routes.get('/api/chasterstrike/extension/notifications');
  for(const identityOnly of [false,true]){
    queries.length=0;const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await handler({chasterExtensionSession:source,body:{enabled:false,discreet:true,performance:true,identityOnly}},res);
    assert.equal(res.code,undefined);const write=queries.find(([sql])=>sql.startsWith('INSERT'));assert.equal(write[1][6],identityOnly);assert.equal(write[1][1],'wearer');
  }
  assert.match(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'),/ADD COLUMN IF NOT EXISTS identity_only boolean NOT NULL DEFAULT false/);
});

test('connection sharing is opt-in, actor-bound and omitted legacy saves preserve it',async()=>{
  const routes=new Map(),writes=[];
  const service=createNotifications({pool:{query:async(sql,args)=>{if(sql.startsWith('INSERT'))writes.push([sql,args]);return {rows:[]};}},enabled:()=>false,ensureSchema:async()=>{},rateLimit:()=>true,steamIdentity:async()=> '76561198000000001',saveSession:async()=>{}});
  service.register({post:(url,...handlers)=>routes.set(url,handlers.at(-1))},()=>{});
  assert.equal((await service.preference(source)).shareConnection,false);
  for(const shareConnection of [undefined,true,false]){
    const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await routes.get('/api/chasterstrike/extension/notifications')({chasterExtensionSession:source,body:{enabled:false,discreet:false,performance:true,shareConnection}},res);
    assert.equal(res.code,undefined);assert.equal(writes.at(-1)[1][7],shareConnection??null);
    assert.match(writes.at(-1)[0],/share_connection=COALESCE\(\$8,chasterstrike_card_preferences.share_connection\)/);
  }
  assert.match(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'),/ADD COLUMN IF NOT EXISTS share_connection boolean NOT NULL DEFAULT false/);
});
