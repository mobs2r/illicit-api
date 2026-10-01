'use strict';
const {participants}=require('./workspace');
const {period,locktoberYear}=require('./recap-periods');
const LIMIT=1000;
// Only the fields used in this view are selected; never load round tapes or roster identities.
const PLAYED_AT=`CASE WHEN jsonb_typeof(stats->'matchTime')='number' THEN
  CASE WHEN (stats->>'matchTime')::numeric>0 AND (stats->>'matchTime')::numeric<4102444800
    THEN to_timestamp((stats->>'matchTime')::double precision) ELSE analyzed_at END ELSE analyzed_at END`;
const HISTORY=`SELECT id,map_name,analyzed_at,action_status,applied_actions,played_at,
  jsonb_build_object('kills',stats->'kills','deaths',stats->'deaths','assists',stats->'assists','result',stats->'result') AS stats
  FROM (SELECT id,map_name,analyzed_at,action_status,applied_actions,stats,${PLAYED_AT} AS played_at
    FROM chasterstrike_demo_logs WHERE chaster_lock_id=$1 AND player_steam_id=$2
    AND stats->'automation'->>'extensionSessionId'=$3 AND source_type='share_code') scoped
  WHERE played_at>=$4 AND played_at<$5 ORDER BY played_at DESC,analyzed_at DESC,id DESC LIMIT 1001`;
const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=10000?v:0;
const clean=v=>[...String(v||'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'')].slice(0,60).join('');
const kd=(k,d)=>d?Math.round(k/d*100)/100:null;
function summarize(rows,prefs,viewer,fullLock,range){
  const data=rows.slice(0,LIMIT),fullPrivate=prefs.discreet!==false&&prefs.identity_only!==true;
  const performanceVisible=prefs.performance!==false&&!fullPrivate;
  const timeVisible=!fullPrivate&&viewer.isAllowedToViewTime===true&&fullLock.hideTimeLogs===false;
  const maps=new Map();let kills=0,deaths=0,assists=0,wins=0,losses=0,draws=0,unknown=0,added=0,removed=0,confirmed=0,unconfirmed=0;
  const matches=data.map(row=>{
    const s=row.stats||{},k=count(s.kills),d=count(s.deaths),a=count(s.assists),map=clean(row.map_name)||'CS2';
    const result=['win','loss','tie'].includes(s.result)?s.result:'unknown';
    kills+=k;deaths+=d;assists+=a;
    if(result==='win')wins++;else if(result==='loss')losses++;else if(result==='tie')draws++;else unknown++;
    const bucket=maps.get(map)||{map,matches:0,wins:0,losses:0,draws:0,unknown:0,kills:0,deaths:0,assists:0};
    bucket.matches++;bucket[result==='win'?'wins':result==='loss'?'losses':result==='tie'?'draws':'unknown']++;bucket.kills+=k;bucket.deaths+=d;bucket.assists+=a;maps.set(map,bucket);
    let seconds=null;
    if(['applied','partial'].includes(row.action_status)){
      const actions=Array.isArray(row.applied_actions)?row.applied_actions:[];
      seconds=0;
      for(const action of actions){if(!action||!['add_time','remove_time'].includes(action.name)||!Number.isSafeInteger(action.seconds)||action.seconds<0||action.seconds>31536000)continue;
        if(action.name==='add_time'){added+=action.seconds;seconds+=action.seconds;}else{removed+=action.seconds;seconds-=action.seconds;}}
      confirmed++;
    }else if(row.action_status==='skipped')seconds=0;
    if(!['applied','skipped'].includes(row.action_status))unconfirmed++;
    return {map:performanceVisible?map:null,result:performanceVisible?result:null,kills:performanceVisible?k:null,deaths:performanceVisible?d:null,assists:performanceVisible?a:null,at:row.played_at||row.analyzed_at,seconds:timeVisible?seconds:null};
  });
  const trend=items=>({matches:items.length,kd:kd(items.reduce((n,r)=>n+r.kills,0),items.reduce((n,r)=>n+r.deaths,0))});
  const sorted=[...maps.values()].sort((a,b)=>b.matches-a.matches||a.map.localeCompare(b.map)).map(row=>({...row,kd:kd(row.kills,row.deaths)}));
  return {period:range,coverage:{matches:data.length,limited:rows.length>LIMIT,limit:LIMIT,from:data.at(-1)?.played_at||data.at(-1)?.analyzed_at||null,to:data[0]?.played_at||data[0]?.analyzed_at||null},performanceVisible,timeVisible,
    identity:prefs.discreet===false?clean(viewer.user?.username)||null:null,
    wins:performanceVisible?wins:null,losses:performanceVisible?losses:null,draws:performanceVisible?draws:null,unknown:performanceVisible?unknown:null,
    kills:performanceVisible?kills:null,deaths:performanceVisible?deaths:null,assists:performanceVisible?assists:null,kd:performanceVisible?kd(kills,deaths):null,
    netSeconds:timeVisible?added-removed:null,addedSeconds:timeVisible?added:null,removedSeconds:timeVisible?removed:null,confirmedMatches:timeVisible?confirmed:null,unconfirmedMatches:timeVisible?unconfirmed:null,
    maps:performanceVisible?sorted:[],trend:performanceVisible?{recent:trend(matches.slice(0,10)),previous:trend(matches.slice(10,20))}:null,recent:performanceVisible?matches.slice(0,10):[]};
}
function registerInsights(app,authenticate,deps){
  let rendering=0;
  const route=fn=>async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');
    try{const who=participants(req.chasterExtensionSession);if(!deps.rateLimit(`strike-insights:${who.actor}`,60000,20))throw Object.assign(Error('Try again shortly.'),{statusCode:429});await fn(req,res,who);}
    catch(e){res.status(e.statusCode||503).json({error:e.statusCode?e.message:'Stats are temporarily unavailable.'});}
  };
  async function load(source,who,value){
    const now=deps.now?deps.now():new Date(),lock=source.session.lock,range=period(value,lock,now);
    const steam=await deps.steamIdentity(who.wearer,who.lockId);
    if(!/^7656119\d{10}$/.test(steam||''))throw Object.assign(Error('Connect Steam to view stats.'),{statusCode:409});
    const pref=await deps.pool.query('SELECT discreet,identity_only,performance FROM chasterstrike_card_preferences WHERE session_id=$1 AND chaster_user_id=$2',[who.id,who.actor]);
    const prefs={discreet:true,identity_only:true,performance:true,...pref.rows[0]};
    const result=await deps.pool.query(HISTORY,[who.lockId,steam,who.id,range.start||'1970-01-01T00:00:00.000Z',range.end]);
    return {stats:summarize(result.rows,prefs,source.lockForUser||{},lock,range),locktoberYear:locktoberYear(lock,now)};
  }
  app.post('/api/chasterstrike/extension/insights',authenticate,route(async(req,res,who)=>res.json(await load(req.chasterExtensionSession,who,req.body?.period))));
  app.post('/api/chasterstrike/extension/recap',authenticate,route(async(req,res,who)=>{
    if(rendering>=2)throw Object.assign(Error('Try again shortly.'),{statusCode:429});rendering++;
    try{
      const {stats}=await load(req.chasterExtensionSession,who,req.body?.period||'locktober');
      res.setHeader('Content-Disposition',`attachment; filename="chaster-strike-${stats.period.key}${stats.period.year?'-'+stats.period.year:''}.png"`);
      res.type('png').send(await (deps.render||require('./recap-card').renderRecap)(stats));
    }finally{rendering--;}
  }));
}
module.exports={registerInsights,summarize,HISTORY,LIMIT};
