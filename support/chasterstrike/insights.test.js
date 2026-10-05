'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {summarize,registerInsights,HISTORY,LIMIT}=require('./insights');
const {period,locktoberYear}=require('./recap-periods');
const {recapSvg,renderRecap}=require('./recap-card');
const ui=require('./insights-ui');
const now=new Date('2026-10-12T12:00:00Z'),lock={_id:'lock',status:'locked',startDate:'2026-09-30T12:00:00Z',user:{_id:'wearer',username:'Wearer'},keyholder:{_id:'holder'},hideTimeLogs:false};
const viewer={...lock,isAllowedToViewTime:true},prefs={discreet:true,identity_only:true,performance:true};
const row={id:'private-id',map_name:'de_mirage',played_at:'2026-10-04T12:00:00Z',analyzed_at:'2026-10-05T12:00:00Z',action_status:'applied',applied_actions:[{name:'remove_time',seconds:600}],planned_actions:[{name:'remove_time',seconds:999999}],stats:{result:'win',kills:24,deaths:12,assists:7}};
const summary=(rows=[row],p=prefs,v=viewer,l=lock)=>summarize(rows,p,v,l,period('locktober',l,now));

test('Locktober pill requires a lock overlapping a started October, never a title or future promise',()=>{
  assert.equal(locktoberYear(lock,now),2026);
  assert.equal(locktoberYear({...lock,title:'Locktober',startDate:'2026-11-01T00:00:00Z'},new Date('2026-11-03')),null);
  assert.equal(locktoberYear(lock,new Date('2026-09-30T23:59:59Z')),null);
  assert.equal(locktoberYear(lock,new Date('2027-02-01')),2026);
  assert.equal(locktoberYear({...lock,status:'unlocked',unlockedAt:'2026-10-01T00:00:00Z'},now),null);
  assert.equal(locktoberYear({...lock,status:'unlocked',unlockedAt:'2026-10-06'},new Date('2027-10-12')),2026);
  assert.equal(locktoberYear({...lock,startDate:undefined},now),null);
});
test('periods use explicit UTC boundaries and the current lock, rejecting arbitrary ranges',()=>{
  assert.equal(period('7',lock,now).start,'2026-10-05T12:00:00.000Z');
  assert.equal(period('30',lock,now).start,'2026-09-30T12:00:00.000Z');
  assert.equal(period('lock',lock,now).start,'2026-09-30T12:00:00.000Z');
  assert.equal(period('locktober',lock,now).start,'2026-10-01T00:00:00.000Z');
  assert.equal(period('locktober',lock,new Date('2026-12-01')).end,'2026-11-01T00:00:00.000Z');
  assert.equal(period('lock',{},now).start,null);
  assert.throws(()=>period('all-users',lock,now),/valid period/);
  assert.throws(()=>period('locktober',{...lock,startDate:'2026-11-01'},new Date('2026-11-03')),/No Locktober/);
});
test('stats sum only confirmed actions, preserve partial uncertainty and exclude planned or failed changes',()=>{
  const rows=[row,{...row,action_status:'partial',stats:{result:'loss',kills:5,deaths:20,assists:1},applied_actions:[{name:'add_time',seconds:900}]},{...row,action_status:'failed',applied_actions:[{name:'remove_time',seconds:999999}]},{...row,action_status:'pending'},{...row,action_status:'skipped',stats:{result:'tie'}}];
  const before=JSON.stringify(rows),s=summary(rows);
  assert.equal(s.netSeconds,300);assert.equal(s.addedSeconds,900);assert.equal(s.removedSeconds,600);assert.equal(s.confirmedMatches,2);assert.equal(s.unconfirmedMatches,3);
  assert.equal(s.wins,3);assert.equal(s.losses,1);assert.equal(s.draws,1);assert.equal(s.coverage.matches,5);
  assert.equal(s.recent[2].seconds,null);assert.equal(s.recent[4].seconds,0);assert.equal(JSON.stringify(rows),before);
  assert.doesNotMatch(JSON.stringify(s),/private-id|planned_actions|999999|wearer|holder|steam/i);
});
test('bounds, zero-death KD, unknown results and malformed actions do not invent stats',()=>{
  const s=summary(Array.from({length:LIMIT+5},()=>({...row,stats:{kills:2,deaths:0,assists:1},applied_actions:[null,{name:'freeze',seconds:100},{name:'add_time',seconds:'100'},{name:'add_time',seconds:-1}]})));
  assert.equal(s.coverage.matches,LIMIT);assert.equal(s.coverage.limited,true);assert.equal(s.kd,null);assert.equal(s.netSeconds,0);assert.equal(s.unknown,LIMIT);assert.equal(s.recent.length,10);assert.equal(s.trend.previous.matches,10);
  assert.equal(summary([]).coverage.matches,0);assert.match(ui.markup(summary([])),/No matches/);
});
test('privacy is applied before JSON or image output, without falling back to full lock permissions',()=>{
  for(const v of [{},{...viewer,isAllowedToViewTime:false}]){
    const s=summary([row],prefs,v);assert.equal(s.netSeconds,null);assert.equal(s.addedSeconds,null);assert.equal(s.removedSeconds,null);assert.equal(s.recent[0].seconds,null);assert.match(recapSvg(s),/Hidden/);
  }
  assert.equal(summary([row],prefs,viewer,{...lock,hideTimeLogs:true}).netSeconds,null);
  assert.equal(summary().identity,null);
  assert.equal(summary([row],{...prefs,discreet:false}).identity,'Wearer');
  const legacy=summary([row],{...prefs,identity_only:false});
  assert.equal(legacy.performanceVisible,false);assert.equal(legacy.netSeconds,null);assert.deepEqual(legacy.maps,[]);assert.deepEqual(legacy.recent,[]);
  assert.doesNotMatch(recapSvg(legacy),/Mirage|24 \/ 12 \/ 7|Wearer/);
  const noPerformance=summary([row],{...prefs,performance:false});assert.equal(noPerformance.kills,null);assert.equal(noPerformance.trend,null);
});
test('recap and page escape labels, handle long names and render a real fixed-size PNG',async()=>{
  const s=summary([{...row,map_name:'<script>unsafe</script>'}],{...prefs,discreet:false},{...viewer,user:{username:'<script>'+ 'W'.repeat(100)}});
  assert.doesNotMatch(ui.markup(s),/<script>/);assert.doesNotMatch(recapSvg(s),/<script>/);
  assert.match(recapSvg(s),/Illicit Corporation/);assert.match(recapSvg(s),/Chaster/);
  const png=await renderRecap(s),metadata=await require('sharp')(png).metadata();assert.equal(metadata.width,1200);assert.equal(metadata.height,630);assert.equal(metadata.format,'png');
});
test('insights keep the stats surface concise and use verified map artwork with a safe fallback',()=>{
  const rendered=ui.markup(summary([{...row,map_name:'de_mirage'},{...row,map_name:'de_unknown'}],{...prefs,discreet:false,identity_only:false}));
  assert.doesNotMatch(rendered,/About these stats|Current lock only|K\/D is kills divided/);
  assert.match(rendered,/class="insight-map-icon"/);
  assert.match(rendered,/cs2-map-icons\/55d196b3ac675f84012a343b40bb6cfddba2f943\/images\/de_mirage\.png/);
  assert.match(rendered,/class="insight-map-icon is-fallback"/);
  assert.match(rendered,/class="map-icon-fallback">\?<\/span>/);
});
function harness(render){
  const queries=[],routes={},state={prefs,rows:[row],steam:'76561198000000001',allowed:true},source={userId:'wearer',role:'wearer',session:{sessionId:'session',lock},lockForUser:viewer};
  const auth=()=>{};
  registerInsights({post:(url,guard,fn)=>{assert.equal(guard,auth);routes[url.split('/').pop()]=fn;}},auth,{pool:{query:async(sql,args)=>{queries.push({sql,args});return {rows:sql===HISTORY?state.rows:[state.prefs]};}},rateLimit:()=>state.allowed,now:()=>now,steamIdentity:async(user,id)=>{assert.equal(user,'wearer');assert.equal(id,'lock');return state.steam;},render:async stats=>{state.rendered=stats;return render?render(stats):Buffer.from('png');}});
  const run=async(name,body={},input=source)=>{const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},json(data){this.body=data;return this;},type(v){this.mime=v;return this;},send(data){this.body=data;return this;}};await routes[name]({body,chasterExtensionSession:input},res);return res;};
  return {queries,routes,state,source,run};
}
test('stats routes only select actor preferences and lock/session/verified-wearer history',async()=>{
  const h=harness(),result=await h.run('insights',{period:'7',lockId:'foreign',steamId:'foreign',recipient:'foreign'});
  assert.equal(result.code,200);assert.equal(result.headers['Cache-Control'],'private, no-store');
  assert.deepEqual(h.queries[0].args,['session','wearer']);assert.deepEqual(h.queries[1].args.slice(0,3),['lock','76561198000000001','session']);
  assert.ok(h.queries.every(q=>q.sql.startsWith('SELECT')));assert.deepEqual(Object.keys(h.routes).sort(),['insights','recap']);
  assert.match(HISTORY,/LIMIT 1001/);assert.match(HISTORY,/source_type='share_code'/);assert.match(HISTORY,/jsonb_typeof/);
  assert.doesNotMatch(JSON.stringify(result.body),/private-id|planned_actions|steam_id/);
});
test('holder uses their own privacy; outsider, bad period and missing identity fail before history access',async()=>{
  const h=harness();await h.run('insights',{}, {...h.source,role:'keyholder',userId:'holder'});assert.deepEqual(h.queries[0].args,['session','holder']);
  h.queries.length=0;assert.equal((await h.run('insights',{}, {...h.source,userId:'outsider'})).code,403);assert.equal(h.queries.length,0);
  assert.equal((await h.run('insights',{period:'invalid'})).code,400);assert.equal(h.queries.length,0);
  h.state.steam=null;assert.equal((await h.run('insights')).code,409);assert.equal(h.queries.length,0);
  h.state.allowed=false;assert.equal((await h.run('insights')).code,429);
});
test('recap uses fresh authorized data and cannot override privacy with request fields',async()=>{
  const h=harness(),r=await h.run('recap',{period:'locktober',discreet:false,hideTimeLogs:false},{...h.source,lockForUser:{}});
  assert.equal(r.code,200);assert.equal(r.mime,'png');assert.match(r.headers['Content-Disposition'],/locktober-2026.png/);assert.equal(h.state.rendered.netSeconds,null);assert.equal(h.state.rendered.identity,null);assert.ok(h.queries.every(q=>q.sql.startsWith('SELECT')));
});
test('recap concurrency is bounded and renderer failures release capacity without exposing errors',async()=>{
  const releases=[],h=harness(()=>new Promise(resolve=>releases.push(resolve)));
  const first=h.run('recap'),second=h.run('recap');
  assert.equal((await h.run('recap')).code,429);
  await new Promise(setImmediate);assert.equal(releases.length,2);
  releases.forEach(resolve=>resolve(Buffer.from('png')));assert.equal((await first).code,200);assert.equal((await second).code,200);
  let fail=true;const broken=harness(()=>{if(fail)throw Error('private database token detail');return Buffer.from('png');});
  assert.equal((await broken.run('recap')).code,503);fail=false;assert.equal((await broken.run('recap')).code,200);
});
