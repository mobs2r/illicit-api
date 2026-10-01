'use strict';
// Read-only projection of the existing daily-task evaluator. Never judges or applies a task.
const {participants}=require('./workspace');
const {normalizeExtensionConfiguration}=require('./extension');
const LABELS={win:'Wins',positive_kd:'Positive K/D',top_frag:'Top Fragger',kills:'Kills',assists:'Assists',headshots:'Headshots',mvps:'MVPs',clutchesWon:'Clutches'};
const LIMIT=1000;
const HISTORY=`SELECT id,map_name,analyzed_at,jsonb_build_object(
  'result',stats->'result','kdRatio',stats->'kdRatio','topFragger',stats->'topFragger',
  'kills',stats->'kills','assists',stats->'assists','headshots',stats->'headshots',
  'mvps',stats->'mvps','clutchesWon',stats->'clutchesWon',
  'dailyTasks',stats->'dailyTasks','dailyTask',stats->'dailyTask') AS stats
  FROM chasterstrike_demo_logs WHERE account_id=$1 AND chaster_lock_id=$2
  AND analyzed_at >= $3 AND analyzed_at < $4 ORDER BY analyzed_at DESC,id DESC LIMIT 1001`;
function contribution(stats,kind){
  if(kind==='win')return stats?.result==='win'?1:0;
  if(kind==='positive_kd')return Number(stats?.kdRatio)>=1?1:0;
  if(kind==='top_frag')return stats?.topFragger===true?1:0;
  if(['kills','assists','headshots','mvps','clutchesWon'].includes(kind))return Math.max(0,Number(stats?.[kind])||0);
  return 0;
}
function progress(rows,kind){return rows.reduce((sum,row)=>sum+contribution(row.stats,kind),0);}
function dates(now){
  const start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()));
  return {start:start.toISOString(),previous:new Date(+start-86400000).toISOString(),end:new Date(+start+86400000).toISOString()};
}
function summarize(rows,tasks,now){
  if(rows.length>LIMIT)throw Error('Daily history exceeds display limit'); // Never report partial totals as complete.
  const day=dates(now),today=rows.filter(r=>+new Date(r.analyzed_at)>=+new Date(day.start)&&+new Date(r.analyzed_at)<+now);
  const previous=rows.filter(r=>+new Date(r.analyzed_at)>=+new Date(day.previous)&&+new Date(r.analyzed_at)<+new Date(day.start));
  const contributions=(records,kind)=>records.filter(r=>contribution(r.stats,kind)>0).map(r=>({id:String(r.id),map:String(r.map_name||'CS2').slice(0,80),at:r.analyzed_at,amount:contribution(r.stats,kind)}));
  const current=tasks.map(task=>{const value=progress(today,task.kind);return {kind:task.kind,label:LABELS[task.kind],target:task.target,progress:value,remaining:Math.max(0,task.target-value),state:value>=task.target?'complete':'remaining',basePenaltySeconds:task.penaltySeconds*task.target,matches:contributions(today,task.kind)};});
  // Historical targets and completion come only from the saved judgement, never today's settings.
  const saved=new Map();
  for(const row of today){
    const states=Array.isArray(row.stats?.dailyTasks)?row.stats.dailyTasks:[row.stats?.dailyTask];
    for(const state of states){
      if(!state||!Object.hasOwn(LABELS,state.kind)||state.date!==day.previous.slice(0,10)||saved.has(state.kind)||typeof state.completed!=='boolean'||!Number.isFinite(state.progress)||!Number.isFinite(state.target)||state.target<1)continue;
      saved.set(state.kind,{kind:state.kind,label:LABELS[state.kind],target:state.target,progress:state.progress,state:state.completed?'complete':'missed',reviewMatchId:String(row.id),matches:contributions(previous,state.kind)});
    }
  }
  return {date:day.start.slice(0,10),deadline:day.end,asOf:now.toISOString(),tasks:current,
    previous:{date:day.previous.slice(0,10),state:saved.size?'recorded':previous.length?'awaiting_check':'no_matches',tasks:[...saved.values()]}};
}
function registerDailyTasks(app,authenticate,deps){
  app.post('/api/chasterstrike/extension/daily-tasks',authenticate,async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');res.setHeader('Referrer-Policy','no-referrer');
    try{
      const source=req.chasterExtensionSession,who=participants(source);
      if(!deps.rateLimit(`strike-tasks:${who.actor}`,60000,20))throw Object.assign(Error('Try again shortly.'),{statusCode:429});
      const pref=await deps.pool.query('SELECT config FROM chasterstrike_extension_preferences WHERE session_id=$1',[who.id]);
      const config=normalizeExtensionConfiguration({...source.session.config,...pref.rows[0]?.config});
      const tasks=config.scoring==='rank_v2'?config.dailyTasks:[];
      if(!tasks?.length)return res.json({enabled:false});
      const account=await deps.owner(deps.pool,who.wearer,who.lockId,false);
      if(!account)throw Object.assign(Error('Daily Tasks are not available yet.'),{statusCode:409});
      const now=deps.now?deps.now():new Date(),day=dates(now);
      const result=await deps.pool.query(HISTORY,[account,who.lockId,day.previous,now.toISOString()]);
      res.json({enabled:true,...summarize(result.rows,tasks,now)});
    }catch(error){res.status(error.statusCode||503).json({error:error.statusCode?error.message:'Daily Tasks are temporarily unavailable.'});}
  });
}
module.exports={registerDailyTasks,summarize,dates,contribution,progress,HISTORY,LIMIT};
