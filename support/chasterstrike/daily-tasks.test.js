'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {summarize,contribution,progress,dates,registerDailyTasks,HISTORY,LIMIT}=require('./daily-tasks');
const {normalizeExtensionConfiguration}=require('./extension'),ui=require('./daily-tasks-ui');
const now=new Date('2026-10-02T12:00:00Z'),tasks=normalizeExtensionConfiguration({scoring:'rank_v2',dailyTasks:[{kind:'win',target:2},{kind:'kills',target:10},{kind:'positive_kd',target:1}]}).dailyTasks;
const row=(id,at,stats)=>({id,map_name:'de_mirage',analyzed_at:at,stats});
const today=row('new','2026-10-02T10:00:00Z',{kills:7,result:'win',kdRatio:1}),yesterday=row('old','2026-10-01T23:59:59Z',{kills:3,result:'loss'});
test('progress matches the unchanged production evaluator for every supported metric',()=>{
  const server=fs.readFileSync(path.join(__dirname,'../../server.js'),'utf8');
  const start=server.indexOf('function chasterStrikeTaskProgress('),end=server.indexOf('async function enrichChasterStrikeScoringContext(',start);
  const reference=vm.runInNewContext(server.slice(start,end)+';chasterStrikeTaskProgress');
  const rows=[{stats:{result:'win',kdRatio:1,topFragger:true,kills:14,assists:7,headshots:8,mvps:3,clutchesWon:2}}, {stats:{kdRatio:.9,kills:-2,assists:'3',topFragger:'true'}},{stats:{}},{stats:null}];
  for(const kind of ['win','positive_kd','top_frag','kills','assists','headshots','mvps','clutchesWon','unsupported'])assert.equal(progress(rows,kind),reference(rows,kind));
  assert.equal(contribution({kdRatio:1},'positive_kd'),1);
});
test('UTC days use analysis time, not played time, without filtering pending or uploaded matches',()=>{
  const rows=[today,yesterday,{...today,id:'midnight',analyzed_at:'2026-10-02T00:00:00Z',stats:{kills:2,matchTime:1},action_status:'pending',source_type:'upload'},row('future','2026-10-03T00:00:00Z',{kills:99})];
  const data=summarize(rows,tasks,now),before=JSON.stringify(rows);
  assert.deepEqual(dates(now),{start:'2026-10-02T00:00:00.000Z',previous:'2026-10-01T00:00:00.000Z',end:'2026-10-03T00:00:00.000Z'});
  assert.equal(data.tasks[1].progress,9);assert.equal(data.tasks[1].remaining,1);assert.equal(data.tasks[1].basePenaltySeconds,3000);
  assert.equal(data.tasks[2].state,'complete');assert.equal(data.previous.state,'awaiting_check');assert.deepEqual(data.previous.tasks,[]);assert.equal(JSON.stringify(rows),before);
  assert.doesNotMatch(HISTORY,/source_type|player_steam_id|extensionSessionId|action_status/);
});
test('no-match days are not marked missed; past targets and completion are read from saved states',()=>{
  const noMatches=summarize([],tasks,now);assert.equal(noMatches.previous.state,'no_matches');assert.ok(noMatches.tasks.every(t=>t.state==='remaining'));
  const judged={...today,stats:{...today.stats,dailyTasks:[{kind:'kills',target:4,progress:3,date:'2026-10-01',completed:false},{kind:'win',target:1,progress:1,date:'2026-10-01',completed:true}]}};
  const data=summarize([judged,yesterday],tasks,now);assert.equal(data.previous.state,'recorded');
  assert.equal(data.previous.tasks[0].target,4);assert.equal(data.previous.tasks[0].progress,3);assert.equal(data.previous.tasks[0].state,'missed');assert.equal(data.previous.tasks[0].reviewMatchId,'new');
  assert.equal(data.previous.tasks[1].state,'complete');assert.equal(data.previous.tasks[0].basePenaltySeconds,undefined);
  assert.equal(summarize([{...today,stats:{dailyTask:judged.stats.dailyTasks[0]}}],tasks,now).previous.tasks.length,1);
  assert.equal(summarize([{...today,stats:{dailyTask:{...judged.stats.dailyTasks[0],date:'2026-09-30'}}}],tasks,now).previous.tasks.length,0);
});
test('a too-large day fails instead of claiming partial progress; output contains only task data',()=>{
  assert.throws(()=>summarize(Array(LIMIT+1).fill(today),tasks,now),/limit/);
  const data=summarize([{...today,stats:{...today.stats,playerSteamId:'secret',playerName:'private',rounds:['secret'],judgement:{netSeconds:888}}}],tasks,now);
  assert.doesNotMatch(JSON.stringify(data),/secret|private|netSeconds|888|rounds/);
});
test('UI escapes names, keeps explanation in details and links only available matches',()=>{
  const data={enabled:true,...summarize([{...today,map_name:'<script>unsafe</script>'}],tasks,now)};
  const markup=ui.markup(data,['new']);assert.doesNotMatch(markup,/<script>/);assert.match(markup,/data-task-match="new"/);assert.match(markup,/&lt;script&gt;/);
  assert.match(markup,/If missed: \+50m base/);assert.match(markup,/not automatically at midnight/);assert.match(markup,/<details class="daily-task-info">/);
  assert.doesNotMatch(ui.markup(data),/data-task-match/);assert.match(ui.markup(data),/Outside recent match history/);assert.equal(ui.markup({enabled:false}),'');
});
function harness(){
  const queries=[],state={allowed:true,account:'owner',config:{scoring:'rank_v2',dailyTasks:[{kind:'kills',target:10}]},rows:[today,yesterday]},source={role:'wearer',userId:'wearer',session:{sessionId:'session',config:{scoring:'rank_v2',dailyTasks:[{kind:'win',target:1}]},lock:{_id:'lock',user:{_id:'wearer'},keyholder:{_id:'holder'}}}};
  const auth=()=>{};let handler;
  registerDailyTasks({post:(url,guard,fn)=>{assert.equal(url,'/api/chasterstrike/extension/daily-tasks');assert.equal(guard,auth);handler=fn;}},auth,{pool:{query:async(sql,args)=>{queries.push({sql,args});if(state.fail)throw Error('private connection secret');return {rows:sql===HISTORY?state.rows:[{config:state.config}]};}},rateLimit:()=>state.allowed,owner:async(db,user,lock,create)=>{assert.equal(create,false);assert.equal(user,'wearer');assert.equal(lock,'lock');return state.account;},now:()=>now});
  const run=async(input=source)=>{const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},json(data){this.body=data;return this;}};await handler({chasterExtensionSession:input,body:{lockId:'foreign',accountId:'foreign',dailyTasks:[]}},res);return res;};
  return {queries,state,source,run};
}
test('wearer and current holder read the current saved config and exact account/lock scope, without writes',async()=>{
  const h=harness(),result=await h.run();assert.equal(result.code,200);assert.equal(result.body.tasks[0].kind,'kills');assert.equal(result.headers['Cache-Control'],'private, no-store');
  assert.deepEqual(h.queries[0].args,['session']);assert.deepEqual(h.queries[1].args,['owner','lock','2026-10-01T00:00:00.000Z',now.toISOString()]);
  assert.equal((await h.run({...h.source,role:'keyholder',userId:'holder'})).code,200);assert.ok(h.queries.every(q=>q.sql.startsWith('SELECT')));
});
test('unauthorized actors cannot query tasks; no tasks needs no history query; failures are safe',async()=>{
  const h=harness();assert.equal((await h.run({...h.source,userId:'outsider'})).code,403);assert.equal(h.queries.length,0);
  h.state.allowed=false;assert.equal((await h.run()).code,429);assert.equal(h.queries.length,0);h.state.allowed=true;
  h.state.config.dailyTasks=[];assert.deepEqual((await h.run()).body,{enabled:false});assert.equal(h.queries.length,1);
  h.state.config.dailyTasks=[{kind:'kills',target:10}];h.state.account=null;assert.equal((await h.run()).code,409);
  h.state.account='owner';h.state.fail=true;const failed=await h.run();assert.equal(failed.code,503);assert.doesNotMatch(JSON.stringify(failed.body),/secret/);
});
