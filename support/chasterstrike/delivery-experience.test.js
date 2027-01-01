'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createDeliveryExperience,notificationOptions,noticeAllowed}=require('./delivery-experience');
const {publicMainSession}=require('./extension');
const {createNotifications}=require('./notifications');
const ui=require('./experience-ui');
const source={role:'wearer',userId:'wearer',session:{sessionId:'session',lock:{_id:'lock',status:'locked',user:{_id:'wearer'},keyholder:{_id:'holder'}}}};
const uuid='22222222-2222-4222-8222-222222222222';
function setup(rows=[]) {
  const queries=[],routes={};
  const service=createDeliveryExperience({pool:{query:async(sql,args)=>{queries.push({sql,args});return {rows};}},ensureSchema:async()=>{},rateLimit:()=>true});
  const auth=()=>{};service.register({post:(route,guard,handler)=>{assert.equal(guard,auth);routes[route.split('/').pop()]=handler;}},auth);
  const run=async(name,body,actor=source)=>{
    const res={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await routes[name]({body,chasterExtensionSession:actor},res);return res;
  };
  return {service,queries,run};
}
test('notification defaults preserve dispute consent without opting anyone into new alerts',()=>{
  assert.deepEqual(notificationOptions({enabled:true}),{disputes:true,processing:false,deliveryErrors:false});
  assert.deepEqual(notificationOptions({enabled:false}),{disputes:false,processing:false,deliveryErrors:false});
  assert.equal(noticeAllowed({enabled:false,notification_options:{disputes:true}},{kind:'dispute'}),true);
  assert.equal(noticeAllowed({enabled:true,notification_options:{disputes:false}},{kind:'dispute'}),false);
  assert.equal(noticeAllowed({enabled:false,notification_options:{processing:true}},{kind:'notice',preference_key:'processing'}),true);
  assert.equal(noticeAllowed({enabled:true},{preference_key:'__proto__'}),false);
});
test('options writes only authenticated recipient preferences and rejects unknown settings',async()=>{
  const x=setup([{enabled:true,notification_options:{processing:true}}]);
  const options={disputes:false,processing:true,deliveryErrors:false};
  const res=await x.run('notification-options',{options,recipient:'wearer',config:{freeze:false}},{...source,role:'keyholder',userId:'holder'});
  assert.equal(res.code,200);assert.deepEqual(x.queries[0].args,['session','holder',JSON.stringify(options)]);
  assert.match(x.queries[0].sql,/UPDATE chasterstrike_card_preferences SET notification_options=/);
  assert.doesNotMatch(x.queries[0].sql,/config=|enabled=|chasterstrike_demo_logs|applied_actions/);
  assert.equal((await x.run('notification-options',{options:{...options,freeze:false}})).code,400);
  assert.equal((await x.run('notification-options',{})).code,400);
  assert.equal((await x.run('notification-options',{options},{...source,userId:'outsider'})).code,403);
  assert.equal(x.queries.length,1);
});
test('missing preferences cannot silently opt a recipient in',async()=>{
  assert.equal((await setup().run('notification-options',{options:{disputes:true,processing:true,deliveryErrors:true}})).code,409);
});
test('manual retry is recipient-bound and only resets known pre-send failures',async()=>{
  const x=setup([{id:uuid}]);
  assert.equal((await x.run('retry-card',{deliveryId:uuid,recipient:'holder'})).code,200);
  const {sql,args}=x.queries[0];assert.deepEqual(args.slice(0,3),[uuid,'session','wearer']);
  assert.match(sql,/d\.status IN \('queued','expired'\)/);assert.match(sql,/d\.last_result=ANY/);
  assert.match(sql,/p\.enabled/);assert.match(sql,/s\.status='active'/);assert.match(sql,/l\.chaster_lock_id=\$5/);
  assert.match(sql,/extensionSessionId/);assert.equal(args[4],'lock');
  assert.ok(!args[3].includes('unconfirmed'));assert.ok(!args[3].includes('interrupted'));
  assert.match(sql,/UPDATE chasterstrike_card_deliveries/);assert.doesNotMatch(sql,/SET.*applied_actions|SET.*config/);
  assert.equal((await x.run('retry-card',{deliveryId:'------------------------------------'})).code,400);
  assert.equal((await x.run('retry-card',{deliveryId:uuid},{...source,role:'viewer'})).code,403);
  assert.equal((await setup().run('retry-card',{deliveryId:uuid})).code,409);
});
test('overview is bounded, lock-scoped, result-first and only offers own retry',async()=>{
  const queries=[];
  const service=createDeliveryExperience({pool:{query:async(sql,args)=>{
    queries.push({sql,args});
    if(sql.startsWith('SELECT chaster_user_id'))return {rows:[{chaster_user_id:'wearer',enabled:true},{chaster_user_id:'holder',enabled:true}]};
    if(sql.includes('DISTINCT ON'))return {rows:[{id:uuid,analysis_id:'a',recipient_user_id:'wearer',status:'expired',last_result:'offline'},{id:uuid,analysis_id:'a',recipient_user_id:'holder',status:'expired',last_result:'offline',steam_id:'secret'}]};
    return {rows:[{status:'queued',waiting:true,last_error:'secret-error'}]};
  }}});
  const result=await service.overview(source,['a','b']);
  assert.equal(result.deliveries.a[0].retryId,uuid);assert.equal(result.deliveries.a[1].retryId,null);
  assert.equal(result.deliveries.b[0].status,'not_queued');
  assert.doesNotMatch(JSON.stringify(result),/secret|recipient_user_id|steam_id/);
  assert.match(queries[1].sql,/\(d.phase='result'\) DESC/);
  assert.deepEqual(queries[1].args,['session','lock',['a','b'],['wearer','holder']]);
  assert.match(queries[2].sql,/LIMIT 8/);assert.match(queries[2].sql,/c\.discovered_at>=s\.created_at/);
  await assert.rejects(service.overview({...source,userId:'outsider'},['a']),/authorize/);
});
test('alert scans are explicit opt-in, recent, deduplicated notification-only inserts',async()=>{
  const x=setup();await x.service.scanAlerts();
  assert.equal(x.queries.length,2);
  for(const {sql} of x.queries){assert.match(sql,/INSERT INTO chasterstrike_bot_messages/);assert.match(sql,/notification_options->>/);assert.match(sql,/LIMIT 100 ON CONFLICT\(dedupe_key\) DO NOTHING/);assert.match(sql,/s\.status='active'/);assert.match(sql,/INTERVAL '24 hours'/);assert.match(sql,/>=p.updated_at/);assert.doesNotMatch(sql,/UPDATE|add_time|remove_time|unfreeze/);}
});
test('public delivery payload strips internal identity, errors, unknown states and foreign retry IDs',()=>{
  const payload=publicMainSession(source,[{id:'a'}],{presentation:{deliveries:{a:[{role:'wearer',status:'unknown',own:true,retryId:uuid,reason:'upstream secret',steamId:'secret'},{role:'keyholder',status:'queued',own:false,retryId:uuid}],other:[{status:'secret'}]},queue:[{status:'queued',waiting:true,last_error:'secret'},{status:'anything'}]}});
  assert.equal(payload.presentation.deliveries.a[0].retryId,null);
  assert.equal(payload.presentation.deliveries.a[1].retryId,null);
  assert.equal(payload.presentation.queue.length,1);
  assert.doesNotMatch(JSON.stringify(payload.presentation),/secret|steamId|other|upstream/);
});
test('frozen banner uses confirmed action history, never timer values or planned freezes',()=>{
  const data={lock:{isFrozen:true,timer:{state:'hidden',remainingSeconds:999999}},analyses:[{mapName:'secret-map',actionStatus:'failed',plannedActions:[{name:'freeze'}]}]};
  const text=ui.freezeMarkup(data);assert.match(text,/keyholder must unfreeze/);assert.match(text,/does not automatically unfreeze/);assert.doesNotMatch(text,/999999|secret-map/);
  assert.equal(ui.freezeMarkup({lock:{isFrozen:false}}),'');
  assert.match(ui.freezeMarkup({...data,selfLock:true}),/Manage the freeze in Chaster/);
  assert.match(ui.freezeMarkup({...data,role:'keyholder'}),/when you decide/);
  assert.match(ui.freezeMarkup({...data,analyses:[{mapName:'<img>',actionStatus:'partial',appliedActions:[{name:'freeze'}]}]}),/&lt;img&gt;/);
});
test('progress distinguishes partial and uncertain results from successful delivery',()=>{
  const html=ui.matchProgress({actionStatus:'partial'},[{role:'wearer',own:true,status:'unknown'},{role:'keyholder',status:'sent'}]);
  assert.match(html,/Partly confirmed/);assert.match(html,/Unconfirmed/);assert.match(html,/May have arrived/);assert.match(html,/accepted by Steam, not read/);assert.doesNotMatch(html,/data-retry-card/);
  assert.match(ui.matchProgress({actionStatus:'applied'},[{role:'wearer',own:true,status:'expired',retryId:uuid}]),/Retry my card/);
});
test('personal options contain no new lock controls or bottom help block',()=>{
  const html=ui.optionsMarkup({auth:{signedIn:true},notifications:{options:{processing:true}}});
  assert.match(html,/name="processing" checked/);assert.match(html,/Only for you/);assert.doesNotMatch(html,/name="freeze"|name="config"/);
  assert.equal(ui.helpMarkup({}), '');
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'extension-main.js'),'utf8'),/helpMarkup|helpStatus/);
  assert.match(ui.queueMarkup({presentation:{queue:[{status:'analyzing'},{status:'queued',waiting:true}]}}),/Downloading \/ Parsing/);
  const failed=ui.queueMarkup({presentation:{queue:[{status:'failed'}]}});
  assert.match(failed,/Processing failed/);
  assert.match(failed,/Check match history in Settings/);
  assert.match(failed,/id="retryProcessing"/);
  assert.match(failed,/does not change the lock/);
  const preLock=ui.queueMarkup({presentation:{queue:[{status:'expired',preSession:true},{status:'expired',preSession:true},{status:'expired',preSession:true}]}});
  assert.match(preLock,/History linked/);
  assert.match(preLock,/Pre-lock match skipped/);
  assert.doesNotMatch(preLock,/Demo expired/);
  assert.equal((preLock.match(/History linked/g)||[]).length,1);
  const realExpired=ui.queueMarkup({presentation:{queue:[{status:'expired',preSession:false}]}});
  assert.match(realExpired,/Demo expired/);
  assert.match(realExpired,/Valve replay is no longer available/);
  assert.doesNotMatch(ui.queueMarkup({presentation:{queue:[{status:'queued',waiting:true}]}}),/retryProcessing/);
  assert.match(fs.readFileSync(path.join(__dirname,'extension-main.js'),'utf8'),/api\('retry'\)/);
});
test('new presentation code has no network or lock-action capability and refresh remains manual',()=>{
  const js=fs.readFileSync(path.join(__dirname,'experience-ui.js'),'utf8');assert.doesNotMatch(js,/fetch\(|chasterApi\(|add_time|remove_time/);
  const main=fs.readFileSync(path.join(__dirname,'extension-main.js'),'utf8');assert.doesNotMatch(main,/setInterval\(refresh|Refreshes every|Connection interrupted\. Retrying/);
  const css=fs.readFileSync(path.join(__dirname,'extension.css'),'utf8');assert.match(css,/@media\(prefers-reduced-motion:reduce\).*animation:none!important/s);
});
test('notice worker honors independent opt-in and rechecks live membership before sending',async()=>{
  for(const mode of ['allowed','opted-out','replaced-holder','offline-chaster','uncertain-send']){
    const queries=[],sends=[];let claimed=false;
    const job={id:uuid,session_id:'session',lock_id:'lock',recipient_user_id:'holder',steam_id:'76561198000000001',kind:'dispute',message:'Review requested'};
    const service=createNotifications({enabled:()=>true,ensureSchema:async()=>{},pool:{query:async(sql,args)=>{
      queries.push({sql,args});
      if(sql.startsWith('UPDATE chasterstrike_bot_messages SET status=\'sending\'')){if(claimed)return {rows:[]};claimed=true;return {rows:[job]};}
      if(sql.startsWith('SELECT p.enabled,p.notification_options'))return {rows:[{enabled:false,notification_options:{disputes:mode!=='opted-out'},status:'active',lock_id:'lock',steam_id:job.steam_id}]};
      return {rows:[]};
    }},chasterApi:async()=>{if(mode==='offline-chaster')throw Error('offline');return {lock:{...source.session.lock,keyholder:{_id:mode==='replaced-holder'?'other':'holder'}}};},steamIdentity:async()=>job.steam_id,transport:async(route,body)=>{sends.push(body);if(mode==='uncertain-send')throw Error('timeout');return {status:'sent'};}});
    await service.tick();
    assert.equal(sends.length,['allowed','uncertain-send'].includes(mode)?1:0,mode);
    if(mode==='allowed')assert.ok(queries.some(q=>q.args?.[1]==='sent'));
    if(mode==='uncertain-send')assert.ok(queries.some(q=>q.args?.[1]==='unknown'));
    if(mode==='opted-out'||mode==='replaced-holder')assert.ok(queries.some(q=>q.sql.includes("SET status='cancelled'")));
    if(mode==='offline-chaster')assert.ok(queries.some(q=>q.sql.includes("last_result='waiting'")));
  }
});
