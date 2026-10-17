'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createXClient,xRequest,SCOPES}=require('./x-client');
const {createXReports,publicCard,caption,currentConsent}=require('./x-reports');
const {cardSvg}=require('./player-card');
const {registerXSetup}=require('./x-setup');
const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
const source={role:'wearer',userId:'wearer',session:{sessionId:'session',lock:{_id:'lock',status:'locked',user:{_id:'wearer',username:'WearerName'},keyholder:{_id:'holder',username:'HolderName'},isTestLock:true,displayRemainingTime:true,hideTimeLogs:false}}};
const job={id:'job',session_id:'session',recipient_user_id:'wearer',analysis_id:'analysis',channel:'public',x_user_id:'123',revision:'1'};
const row={...job,chaster_user_id:'wearer',wearer_id:'wearer',session_status:'active',lock_id:'lock',chaster_lock_id:'lock',dm_enabled:true,public_enabled:true,dm_since:'2026-10-15',public_since:'2026-10-15',analyzed_at:'2026-10-16',action_status:'applied',applied_actions:[{name:'remove_time',seconds:600}],map_name:'de_mirage',player_steam_id:'76561198000000001',stats:{automation:{extensionSessionId:'session'},kills:24,deaths:12,assists:7,result:'win',roundsWon:13,roundsLost:9,rank:{source:'demo',mode:'premier',map:'de_mirage',value:18452}}};
function clientHarness({expired=false,handle='ChasterStrike',scopes=SCOPES}={}){
  let stored=JSON.stringify({accessToken:'secret-token',refreshToken:'secret-refresh',botId:'987',expiresAt:expired?1:9999999999999});const calls=[],writes=[];
  const pool={query:async(sql,args)=>{writes.push([sql,args]);if(sql.startsWith('SELECT'))return {rows:stored?[{grant_cipher:stored}]:[]};if(sql.startsWith('INSERT')){stored=args[0];return {rows:[]};}if(sql.startsWith('UPDATE')){if(args[1]!==stored)return {rows:[]};stored=args[0];return {rows:[{bot:'ChasterStrike'}]};}stored=null;return {rows:[]};}};
  const fetchImpl=async(url,options)=>{calls.push([url,options]);if(url.endsWith('/oauth2/token'))return response({access_token:'new-token',refresh_token:'new-refresh',expires_in:7200,scope:scopes});if(url.endsWith('/users/me'))return response({data:{id:'987',username:handle}});if(url.endsWith('/media/upload'))return response({data:{id:'555'}});if(url.endsWith('/tweets'))return response({data:{id:'111'}});return response({data:{dm_event_id:'222'}});};
  const bot=createXClient({pool,encrypt:x=>x,decrypt:x=>x,clientId:'client',clientSecret:'PRIVATE',callbackUrl:'https://omerta.chat/auth/x/callback',fetchImpl});
  return {bot,calls,writes,pool,setStored:x=>stored=x};
}
test('public cards use the full Steam-style card without leaking unrendered private fields or links',()=>{
  const log={...row,player_name:'PRIVATE_PLAYER',lock_id:'PRIVATE_LOCK',stats:{...row.stats,playerName:'PRIVATE_PLAYER',chasterParticipants:[{username:'PRIVATE_PARTICIPANT'}],remainingSeconds:999999,roster:[{steamId:'PRIVATE_STEAM'}]}};
  const data=publicCard(log,source.session.lock),text=cardSvg(data)+caption(data)+JSON.stringify(data);
  assert.match(text,/Mirage|WearerName|HolderName|18,452|24|13 \/ 9|10m|Test Lock/);
  assert.doesNotMatch(text,/PRIVATE_|999999|PRIVATE_STEAM/);
  assert.doesNotMatch(JSON.stringify(data)+caption(data),/https?:\/\//);
  assert.equal(data.selfLock,false);assert.equal(data.testLock,true);assert.equal(data.time,'−10m');assert.equal(data.holder,'HolderName');assert.equal(data.wearer,'WearerName');assert.match(data.rank,/18,452/);
  assert.doesNotMatch(JSON.stringify(publicCard({...log,map_name:'https://private.test/token'},source.session.lock)),/private.test/);
});
test('current consent rejects changed accounts, revision, session, player role, backfill and lock scope',()=>{
  assert.equal(currentConsent(row,job),true);
  for(const patch of [{public_enabled:false},{x_user_id:'456'},{revision:2},{deleted_at:'now'},{session_status:'deleted'},{chaster_lock_id:'other'},{stats:{}},{action_status:'pending'},{public_since:'2026-10-17'},{chaster_user_id:'holder'}])assert.equal(currentConsent({...row,...patch},job),false,JSON.stringify(patch));
  assert.equal(currentConsent({...row,chaster_user_id:'holder'},{...job,channel:'dm'}),true);
});
test('X transport uses fixed HTTPS destinations, bounded replies and redacted failures',async()=>{
  await assert.rejects(xRequest('/evil','secret',{},()=>{throw Error('called');}),/unavailable/);
  for(const status of [401,402,403,429,500])await assert.rejects(xRequest('/tweets','secret',{},async()=>response({detail:'PRIVATE'},status)),e=>!e.message.includes('PRIVATE')&&e.reason&&e.retryable===(status>=500||status===429));
  await assert.rejects(xRequest('/users/me','secret',undefined,async()=>new Response('x'.repeat(262145))),e=>e.reason==='invalid_response');
  await assert.rejects(xRequest('/users/me','secret',undefined,async()=>{throw Error('PRIVATE');}),e=>e.reason==='connection_error'&&!e.message.includes('PRIVATE'));
});
test('bot identity is verified before upload; other accounts never send or overwrite credentials',async()=>{
  const f=clientHarness({handle:'personal'});await assert.rejects(f.bot.prepare('public','123',Buffer.from('png'),'Report'),e=>e.reason==='wrong_bot_account');assert.equal(f.calls.length,1);
  await assert.rejects(f.bot.connect('code','verifier'),e=>e.reason==='wrong_bot_account');assert.ok(!f.writes.some(([s])=>s.startsWith('INSERT')));
});
test('public and DM cards upload native media, with no capability URLs or links',async()=>{
  for(const channel of ['public','dm']){const f=clientHarness();const send=await f.bot.prepare(channel,'123',Buffer.from('png'),'Chaster-Strike | Mirage | WIN');assert.equal(f.calls.length,2);await send();const last=f.calls.at(-1),upload=JSON.parse(f.calls[1][1].body),body=JSON.parse(last[1].body);assert.equal(upload.media_category,channel==='dm'?'dm_image':'tweet_image');assert.equal(upload.media,Buffer.from('png').toString('base64'));assert.equal(last[1].redirect,'error');assert.equal(last[1].headers.Authorization,'Bearer secret-token');assert.equal(channel==='dm'?body.attachments[0].media_id:body.media.media_ids[0],'555');assert.doesNotMatch(last[1].body,/imageUrl|https?:|secret/);}
  const linked=clientHarness();const send=await linked.bot.prepare('public','123',Buffer.from('png'),'Mirage https://omerta.chat/private-link');await send();const posted=JSON.parse(linked.calls.at(-1)[1].body);assert.equal(posted.text,'Mirage');assert.doesNotMatch(posted.text,/omerta|private-link|https?:/);
  await assert.rejects(linked.bot.sendText('reply','42','https://x.com/ChasterStrike','555'),error=>error.reason==='invalid_request'&&linked.calls.length===3);
});
test('disconnect after upload prevents final publication',async()=>{
  const f=clientHarness(),send=await f.bot.prepare('public','123',Buffer.from('png'),'Report');await f.bot.disconnect();await assert.rejects(send(),e=>e.reason==='consent_changed');assert.equal(f.calls.length,2);
});
test('refresh rotates credentials privately using the stored ciphertext CAS',async()=>{
  const f=clientHarness({expired:true});await f.bot.prepare('dm','123',Buffer.from('png'),'Report');const refresh=f.calls.find(([u])=>u.endsWith('/oauth2/token'))[1];assert.equal(refresh.headers.Authorization,'Basic '+Buffer.from('client:PRIVATE').toString('base64'));assert.equal(refresh.body.get('refresh_token'),'secret-refresh');assert.equal(refresh.body.has('client_secret'),false);const saved=f.writes.find(([s])=>s.startsWith('UPDATE'));assert.match(saved[0],/grant_cipher=\$2/);assert.equal(JSON.parse(saved[1][0]).accessToken,'new-token');assert.equal(JSON.parse(saved[1][1]).accessToken,'secret-token');
});
test('missing OAuth scopes fail closed; status never returns secrets',async()=>{
  const f=clientHarness({scopes:'users.read'});await assert.rejects(f.bot.connect('code','verifier'),e=>e.reason==='permissions_required');assert.deepEqual(await f.bot.status(),{configured:true,connected:true,handle:'ChasterStrike'});assert.doesNotMatch(JSON.stringify(await f.bot.status()),/secret|PRIVATE/);
});
test('status reads the stored grant and does not call X',async()=>{
  const f=clientHarness();
  assert.deepEqual(await f.bot.status(),{configured:true,connected:true,handle:'ChasterStrike'});
  f.setStored(null);
  assert.deepEqual(await f.bot.status(),{configured:true,connected:false,handle:'ChasterStrike'});
  assert.equal(f.calls.length,0);
});
function deliveryHarness(patch={}){
  const writes=[],sends=[],renders=[];let current={...row,...patch.row},linked='123';
  const client={query:async(sql,args)=>{writes.push([sql,args]);if(sql.startsWith('SELECT p.'))return {rows:[current]};if(sql.startsWith('SELECT i.'))return {rows:[{provider_user_id:linked}]};return {rows:[]};},release(){}};
  const pool={connect:async()=>client,query:async(sql,args)=>{writes.push([sql,args]);if(sql.startsWith('SELECT p.'))return {rows:[current]};if(sql.startsWith('SELECT i.'))return {rows:[{provider_user_id:linked}]};if(sql.includes("SET status='sending'"))return {rows:[{id:'job'}]};return {rows:[]};}};
  const apiCalls=[];
  const service=createXReports({pool,bot:{status:async()=>{apiCalls.push('status');return {configured:true,connected:true,handle:'ChasterStrike'};},prepare:async(...args)=>{apiCalls.push('prepare');if(patch.prepareError)throw patch.prepareError;patch.onPrepare?.(()=>{current={...current,public_enabled:false};});return async()=>{sends.push(args);if(patch.sendError)throw patch.sendError;return '111';};}},accountForChaster:async()=> 'account',saveSession:async()=>{},ensureSchema:async()=>{},rateLimit:()=>true,enabled:()=>true,postsEnabled:()=>patch.postsEnabled===true,inboxEnabled:()=>patch.inboxEnabled===true,steamIdentity:async()=> '76561198000000001',chasterApi:async()=>{apiCalls.push('chaster');return {lock:{...source.session.lock,...patch.lock}};},render:async data=>{renders.push(data);return Buffer.from('png');}});
  return {service,writes,sends,renders,apiCalls,setLinked:x=>linked=x};
}
test('delivery sends the full public card and tracks confirmation without lock actions',async()=>{
  const f=deliveryHarness({postsEnabled:true});await f.service.deliver(job);assert.equal(f.sends.length,1);assert.equal(f.renders[0].time,'−10m');assert.equal(f.renders[0].wearer,'WearerName');assert.equal(f.renders[0].holder,'HolderName');assert.match(f.renders[0].rank,/18,452/);assert.match(f.renders[0].stats,/24 K/);const done=f.writes.find(([s,a])=>a?.[1]==='sent');assert.equal(done[1][3],'111');assert.ok(f.writes.some(([s])=>s.includes('FOR UPDATE OF p')));assert.ok(!f.writes.some(([s])=>/UPDATE chasterstrike_demo_logs|add_time|remove_time|freeze/.test(s)));
});
test('current consent, membership, Steam identity and X identity are checked before transmission',async()=>{
  for(const patch of [{row:{public_enabled:false}},{row:{revision:2}},{row:{stats:{}}},{lock:{status:'unlocked'}},{lock:{user:{_id:'other'}}}]){const f=deliveryHarness({...patch,postsEnabled:true});await f.service.deliver(job);assert.equal(f.sends.length,0);assert.ok(f.writes.some(([,a])=>a?.[1]==='cancelled'));}
  const f=deliveryHarness({postsEnabled:true});f.setLinked('456');await f.service.deliver(job);assert.equal(f.sends.length,0);
});
test('opt-out during media preparation cancels before final post',async()=>{
  const f=deliveryHarness({postsEnabled:true,onPrepare:disable=>disable()});await f.service.deliver(job);assert.equal(f.sends.length,0);assert.ok(f.writes.some(([,a])=>a?.[1]==='cancelled'));
});
test('ambiguous final writes are never resent; only known pre-send retryable failures queue again',async()=>{
  const f=deliveryHarness({postsEnabled:true,sendError:Error('SECRET')});await f.service.deliver(job);assert.ok(f.writes.some(([,a])=>a?.[1]==='unknown'&&a[2]==='unconfirmed'));assert.ok(!JSON.stringify(f.writes).includes('SECRET'));
  const g=deliveryHarness({postsEnabled:true,prepareError:Object.assign(Error('SECRET'),{reason:'rate_limited',retryable:true})});await g.service.deliver(job);assert.ok(g.writes.some(([,a])=>a?.[1]==='queued'&&a[2]==='rate_limited'));assert.equal(g.sends.length,0);
});
test('queue admits only newly opted-in final same-session matches and deduplicates both channels',async()=>{
  const f=deliveryHarness({postsEnabled:true});await f.service.scan();const sql=f.writes.map(([s])=>s).join('\n');assert.doesNotMatch(sql,/VALUES\('dm'\)|p\.dm_enabled/);assert.match(sql,/l.analyzed_at>=p.public_since/);assert.match(sql,/p.chaster_user_id=s.chaster_user_id/);assert.match(sql,/ON CONFLICT DO NOTHING/);assert.match(sql,/status='unknown'/);assert.doesNotMatch(sql,/status='queued'.*status IN \('preparing','sending'\)/);
});
test('settings reject keyholder publication and invalid booleans without changing locks',async()=>{
  const funded=deliveryHarness({postsEnabled:true});await assert.rejects(funded.service.save({...source,role:'keyholder',userId:'holder'},{dm:true,public:true}),/Only the wearer/);await assert.rejects(funded.service.save(source,{dm:'true',public:false}),/valid/);
});
test('automatic DM reports cannot be turned on or sent',async()=>{
  const f=deliveryHarness({postsEnabled:true});
  await f.service.save(source,{dm:true,public:true});
  const insert=f.writes.find(([sql])=>sql.startsWith('INSERT INTO chasterstrike_x_preferences'));
  assert.equal(insert[1][3],false);assert.equal(insert[1][4],true);
  const dm=deliveryHarness();await dm.service.deliver({...job,channel:'dm'});
  assert.equal(dm.sends.length,0);assert.ok(dm.writes.some(([,args])=>args?.[1]==='cancelled'&&args?.[2]==='dm_paused'));
  assert.equal(dm.writes.some(([sql])=>sql.includes('/sessions/')),false);
});
test('X settings default off and bind recipient on the server, not user-supplied IDs',async()=>{
  const writes=[];const pool={query:async(sql,args)=>{writes.push([sql,args]);return {rows:sql.startsWith('SELECT i.')?[{provider_user_id:'123'}]:[]};}};
  const f=createXReports({pool,bot:{status:async()=>({connected:true})},accountForChaster:async()=> 'account'});assert.deepEqual(await f.preference(source),{linked:true,available:true,dm:false,public:false,canPublish:true,deliveries:[]});
});
test('standalone Chaster users resolve X through the exact Steam identity verified on both services',async()=>{
  const queries=[];const pool={query:async(sql,args)=>{queries.push([sql,args]);if(sql.startsWith('SELECT i.'))return {rows:args[0]==='76561198000000001'?[{provider_user_id:'123'}]:[]};return {rows:[]};}};
  const f=createXReports({pool,bot:{status:async()=>({connected:true})},accountForChaster:async()=>null,steamIdentity:async(id,lock)=>id==='wearer'&&lock==='lock'?'76561198000000001':null});
  assert.equal((await f.preference(source)).linked,true);
  assert.ok(queries.some(([sql,args])=>sql.startsWith('SELECT i.')&&args[0]==='76561198000000001'));
  const unverified=createXReports({pool,bot:{status:async()=>({connected:true})},accountForChaster:async()=>null,steamIdentity:async()=>null});
  assert.equal((await unverified.preference(source)).linked,false);
});
function setupHarness(){
  const routes={},gets={},calls=[];const bot={configured:true,status:async()=>({connected:false}),connect:async(...args)=>calls.push(args),disconnect:async()=>{}};
  const pool={query:async()=>({rows:[{is_admin:true}]})};registerXSetup({get:(p,...h)=>gets[p]=h,post:(p,...h)=>routes[p]=h},{bot,pool,ensureSchema:async()=>{},requireUser(){},rateLimit:()=>true,clientId:'client',callbackUrl:'https://omerta.chat/auth/x/callback'});
  const res={headers:{},set(k,v){if(typeof k==='object')Object.assign(this.headers,k);else this.headers[k]=v;return this;},json(x){this.value=x;return this;},status(n){this.code=n;return this;},type(){return this;},send(x){this.value=x;return this;},redirect(x){this.redirected=x;return this;}};return {routes,gets,calls,res};
}
test('retired bot setup page, script and operator APIs return identical 404s without touching credentials',async()=>{
  const f=setupHarness();
  for(const handlers of [f.gets['/admin/chaster-strike/x'],f.gets['/admin/chaster-strike/x/client.js'],...Object.values(f.routes)]){
    for(const account of [undefined,'admin']){
      await handlers.at(-1)({steamId:account},f.res);
      assert.equal(f.res.code,404);assert.equal(f.res.value,'Not found.');
      assert.equal(f.res.headers['Cache-Control'],'no-store');
    }
  }
  assert.equal(f.calls.length,0);
  assert.doesNotMatch(fs.readFileSync(require.resolve('./x-setup'),'utf8'),/authorize\?|localStorage|bot\.connect|bot\.disconnect|grant_cipher/);
});

test('retired bot callbacks discard pending setup state without exchanging tokens or breaking ordinary linking',async()=>{
  for(const pending of [null,{state:'csx_other',createdAt:Date.now()},{state:'csx_test',verifier:'PRIVATE',accountId:'admin',createdAt:Date.now()}]){
    const f=setupHarness(),req={query:{state:'csx_test',code:'PRIVATE'},session:{chasterXBot:pending}};
    await f.gets['/auth/x/callback'][0](req,f.res,()=>assert.fail());
    assert.equal(f.res.code,404);assert.equal(f.calls.length,0);
    assert.equal(req.session.chasterXBot,undefined);assert.equal(f.res.value,'Not found.');
  }
  for(const state of [undefined,'ordinary']){
    const f=setupHarness();let next=false;
    await f.gets['/auth/x/callback'][0]({query:{state}},f.res,()=>next=true);
    assert.equal(next,true);
  }
});
test('new tables deny public access; defaults off; tokens encrypted; public once index',()=>{
  const sql=fs.readFileSync(require.resolve('./x-schema.sql'),'utf8');assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g)||[]).length,6);assert.equal((sql.match(/REVOKE ALL/g)||[]).length,6);assert.match(sql,/dm_enabled boolean NOT NULL DEFAULT false/);assert.match(sql,/public_enabled boolean NOT NULL DEFAULT false/);assert.match(sql,/grant_cipher text NOT NULL/);assert.match(sql,/since_honored boolean NOT NULL DEFAULT true/);assert.match(sql,/UNIQUE INDEX.*analysis_id\) WHERE channel='public'/);
});
test('UI renders separate off-by-default controls with truthful full-card publication and no automatic posts',()=>{
  const code=fs.readFileSync(require.resolve('./extension-main.js'),'utf8'),start=code.indexOf('function xBotMarkup('),end=code.indexOf('function notificationSettings(',start);
  const view=vm.runInNewContext(code.slice(start,end)+';({xBotMarkup,xReportSettings})',{esc:String,profileAvatar:(url,name)=>String(name)});
  const html=view.xReportSettings({notifications:{xReports:{dm:true,public:true,available:true,linked:true,canPublish:true},xBot:{posts:'paused'}}});
  assert.match(html,/DM reports/);assert.match(html,/\(Coming soon!\)/);assert.match(html,/Public posts/);assert.doesNotMatch(html,/checked/);assert.match(html,/full Steam-style card: Chaster username, keyholder, rank, stats, result and relief/);assert.match(html,/Private links and credentials are never included/);
  assert.match(html.match(/<input[^>]*name="dm"[^>]*>/)[0],/disabled/);assert.match(html.match(/<input[^>]*name="public"[^>]*>/)[0],/disabled/);
  assert.doesNotMatch(view.xReportSettings({notifications:{xReports:{canPublish:false}}}),/name="public"/);
  const unlinked=view.xReportSettings({notifications:{xReports:{dm:false,public:false,available:true,linked:false,canPublish:true}}});assert.match(unlinked,/X account is not linked/);assert.doesNotMatch(unlinked,/omerta\.chat|Link ↗/);
  const open=view.xReportSettings({notifications:{xReports:{dm:false,public:true,available:true,linked:true,canPublish:true},xBot:{posts:'enabled'}}});
  assert.match(open.match(/<input[^>]*name="public"[^>]*>/)[0],/checked/);assert.doesNotMatch(open.match(/<input[^>]*name="public"[^>]*>/)[0],/disabled/);
  const card=view.xBotMarkup({configured:true,connected:true,inbox:'paused',posts:'paused',health:'paused',accessToken:'secret-token'});
  assert.match(card,/https:\/\/x\.com\/ChasterStrike/);assert.match(card,/@ChasterStrike/);assert.match(card,/Connected/);assert.match(card,/Health/);assert.match(card,/Paused/);assert.match(card,/\(Coming soon!\)/);
  assert.doesNotMatch(card,/secret-token|grant_cipher/);
  assert.match(code,/aria-label="X bot"/);
});
test('unfunded public posting is forced off and makes no X calls',async()=>{
  const f=deliveryHarness();
  await f.service.save(source,{dm:true,public:true});
  const insert=f.writes.find(([sql])=>sql.startsWith('INSERT INTO chasterstrike_x_preferences'));
  assert.equal(insert[1][3],false);assert.equal(insert[1][4],false);
  assert.deepEqual(f.apiCalls,['status']);
  f.writes.length=0;f.apiCalls.length=0;
  await f.service.tick();
  const sql=f.writes.map(([line])=>line).join('\n');
  assert.match(sql,/public_enabled=false/);assert.match(sql,/posts_paused/);
  assert.doesNotMatch(sql,/INSERT INTO chasterstrike_x_deliveries/);
  await f.service.deliver(job);
  assert.equal(f.sends.length,0);
  assert.deepEqual(f.apiCalls,[]);
  assert.ok(f.writes.some(([,args])=>args?.[1]==='cancelled'&&args?.[2]==='posts_paused'));
  const paused=await f.service.presence();
  assert.deepEqual(paused,{handle:'ChasterStrike',configured:true,connected:true,inbox:'paused',posts:'paused',health:'paused'});
  const funded=deliveryHarness({postsEnabled:true,inboxEnabled:true});
  assert.equal((await funded.service.presence()).health,'ready');
  assert.equal((await funded.service.presence()).posts,'enabled');
});
