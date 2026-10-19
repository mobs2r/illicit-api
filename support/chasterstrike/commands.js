'use strict';
const { classicSessionStatus } = require('../css/status');
const { messageFor, DEFAULTS } = require('./notifications');
const { cardData } = require('./player-card');
const {RULES,USAGE,parseSetting,changeSetting}=require('./command-settings');
const HELP = [
  '• !status — connections, processing, and CS:S / 1.6 sessions',
  '• !last [pet] — latest playercard (e.g. !last mobs2r)',
  '• !tf2 — last TF2 match. Use !tf2 stats for recent totals.',
  '• !match 1–5 — recent card (1 = newest)',
  '• !matches — five recent matches',
  '• !result — result and confirmed time change',
  '• !rank — recorded ranks',
  '• !stats — recent stats',
  '• !queue — processing and retries',
  '• !settings — preferences and controls',
  USAGE,
  '• !links — Chaster and the bots',
  '• !ping — connection check',
  '• !help — commands',
  '• !feedback <text> — send to the devs with your Steam profile',
  '• !card — alias for !last',
  '• !history — alias for !matches',
  '• !commands — alias for !help',
  'Chaster-hidden time stays hidden.'
].join('\n');
const PRIVATE = 'Match details are private. Open the extension to view what your lock allows. Turn off Private in Settings for chat details; hidden Chaster time stays private.';
const CANDIDATES = `SELECT s.session_id,s.lock_id,s.chaster_user_id,s.account_id
  FROM chasterstrike_extension_sessions s
  WHERE s.status='active' AND s.deleted_at IS NULL AND (
    s.chaster_user_id IN (SELECT chaster_user_id FROM chasterstrike_steam_identities WHERE steam_id=$1)
    OR s.account_id=$1 OR s.account_id IN (SELECT account_id FROM auth_identities WHERE provider='steam' AND provider_user_id=$1)
    OR s.session_id IN (SELECT session_id FROM chasterstrike_card_preferences WHERE steam_id=$1))
  ORDER BY s.updated_at DESC LIMIT 10`;
const LATEST = `SELECT id,map_name,stats,action_status,applied_actions,analyzed_at FROM chasterstrike_demo_logs
  WHERE chaster_lock_id=$1 AND player_steam_id=$2 AND source_type='share_code'
  AND stats->'automation'->>'extensionSessionId'=$3 ORDER BY analyzed_at DESC,id DESC LIMIT 1`;
const RECENT = LATEST.replace('LIMIT 1','LIMIT 5');
const safeStat = value => Number.isFinite(value) && value >= 0 && value <= 10000 ? Math.trunc(value) : 0;
function textResult(log, prefs, lock) {
  const data=cardData(log,prefs,lock);
  return [data.mapName+' · '+({win:'Win',loss:'Loss',tie:'Draw'}[log.stats?.result]||'Complete'),data.date,
    prefs.performance ? data.stats : '',prefs.performance ? data.rank : '',
    `Time: ${data.time}${log.action_status==='partial'?' (confirmed portion only)':''}`].filter(Boolean).join('\n');
}
function createCommands(deps) {
  let running = false, lastResolverReady = false;
  const replies=new Map();
  async function answer(command, steamId, resolverReady) {
    if (!/^7656119\d{10}$/.test(steamId || '')) return 'Open the extension and reconnect Steam.';
    async function gmodLine(discreet) {
      if (typeof deps.gmodStatus !== 'function') return '';
      const gmod = await deps.gmodStatus(steamId);
      if (!gmod || gmod.active !== true) return '';
      return discreet ? "Garry's Lock: active session." : `Garry's Lock: active session, ${Number(gmod.ruleCount) || 0} rules.`;
    }
    if (command==='ping') return `Pong! Bot and backend connected. Resolver: ${resolverReady?'ready':'reconnecting'}.`;
    if (command==='links') return 'Open Chaster-Strike from your lock: https://chaster.app/locks\nBot: https://steamcommunity.com/id/ChasterStrike/\nX: https://x.com/ChasterStrike\nDiscord: open Chaster-Strike and choose Link Discord, then DM the bot.';
    if (command === 'tf2' || command === 'tf2 last' || command === 'tf2 stats') {
      if (!deps.tf2Command) return 'No active TF2 session is linked to this Steam account.';
      try { return await deps.tf2Command(command, steamId); }
      catch { return 'TF2 status is temporarily unavailable.'; }
    }
    const selection=/^match ([1-5])$/.exec(command);
    const pet=/^last ([a-z0-9_.-]{1,80})$/i.exec(command)?.[1]?.toLowerCase();
    if(pet)command='last';
    const setting=parseSetting(command);
    if (!selection && !setting && !['last','status','queue','matches','rank','stats','result','settings','modes','rules'].includes(command)) return HELP;
    const candidates = await deps.pool.query(CANDIDATES, [steamId]);
    const valid = [];
    for (const row of candidates.rows) {
      const remote = await deps.chasterApi(`/sessions/${encodeURIComponent(row.session_id)}`);
      const live = remote?.session || remote;
      const lock = live?.lock;
      if (String(lock?._id || '') !== row.lock_id || String(lock?.user?._id || '') !== row.chaster_user_id || lock.status !== 'locked') continue;
      const wearerSteam=await deps.steamIdentity(row.chaster_user_id,row.lock_id);
      const recipient=wearerSteam===steamId ? row.chaster_user_id : lock.keyholder?._id && await deps.steamIdentity(lock.keyholder._id,row.lock_id)===steamId ? lock.keyholder._id : null;
      if(!recipient)continue;
      valid.push({ row, lock, recipient, wearerSteam, live });
      if (valid.length > 1 && command!=='last') {
        if (command === 'status') {
          const classic = await classicSessionStatus(deps, steamId);
          const base = 'More than one active session is linked. Open the extension on the lock you want to inspect.';
          return classic ? `${base}\n${classic}` : base;
        }
        return 'More than one active session is linked. Open the extension on the lock you want to inspect.';
      }
    }
    if (!valid.length) {
      if (command === 'status') {
        const classic = await classicSessionStatus(deps, steamId);
        let tf2 = '';
        if (deps.tf2Status) {
          try { tf2 = await deps.tf2Status(steamId) || ''; }
          catch { tf2 = 'TF2: status is temporarily unavailable.'; }
        }
        const gmod = await gmodLine(false);
        const lines = [];
        if (classic) lines.push(classic);
        if (tf2) lines.push(tf2);
        else if (classic) lines.push('No CS2 session is linked.');
        if (gmod) lines.push(gmod);
        if (lines.length) return lines.join('\n');
      }
      return 'No active linked session found. Open Chaster-Strike from your Chaster lock and connect this Steam account in Settings.';
    }
    const selected=pet?valid.filter(item=>String(item.lock.user?.username||'').toLowerCase()===pet):valid;
    if(!selected.length)return 'No active linked pet matches that name. Use their Chaster username, for example !last mobs2r.';
    if(selected.length>1){
      if(!pet){
        const names=[...new Set(valid.map(item=>String(item.lock.user?.username||'')))].filter(name=>/^[a-z0-9_.-]{1,80}$/i.test(name));
        if(names.length>1)return 'More than one active session is linked. Choose a pet:\n'+names.map(name=>`• !last ${name}`).join('\n');
      }
      return 'More than one active session is linked for this pet. Open the extension on the lock you want to inspect.';
    }
    const { row, lock, recipient, wearerSteam, live } = selected[0];
    const source={role:recipient===row.chaster_user_id?'wearer':'keyholder',userId:recipient,session:{...live,sessionId:row.session_id,lock}};
    if(setting){
      try{return await changeSetting(deps,source,steamId,setting);}
      catch(error){if([400,401,403,409].includes(error.statusCode))return error.message;throw error;}
    }
    if(command==='modes'||command==='rules'){
      const {config}=await deps.hydrate({session_id:row.session_id,config:live.config});
      if(config.scoring!=='rank_v2')return 'Save the current rules in the extension once to enable chat controls.';
      return command==='modes'?'Modes: '+config.enabledModes.filter(mode=>['premier','competitive','wingman'].includes(mode)).join(', ')+'\n!mode <mode> on/off\nAvailable: premier, competitive, wingman.':Object.entries(RULES).map(([key,field])=>`${key}: ${config[field]?'on':'off'}`).join('\n')+`\ndaily tasks: ${(config.dailyTasks||[]).map(task=>`${task.kind} ×${task.target||1}`).join(', ')||'none'}\nChange with !<rule> on/off or !task off|win[:target]|positive_kd[:target]|top_frag[:target]. Keyholder permissions apply.`;
    }
    const result = await deps.pool.query('SELECT enabled,discreet,performance,identity_only FROM chasterstrike_card_preferences WHERE session_id=$1 AND chaster_user_id=$2 AND steam_id=$3', [row.session_id,recipient,steamId]);
    const prefs = { ...DEFAULTS, ...result.rows[0] };
    if (command==='settings') return `Cards: ${prefs.enabled?'on':'off'}\nPrivate: ${prefs.discreet?'on':'off'}\nPerformance: ${prefs.performance?'on':'off'}\n${USAGE}\nKeyholder permissions apply. Private hides names and rank from your cards.`;
    const visible=(!prefs.discreet || prefs.identity_only===true) && lock.displayRemainingTime===true && lock.hideTimeLogs===false;
    if (['matches','rank','stats','result','queue'].includes(command) && !visible) return PRIVATE;
    if (['rank','stats'].includes(command) && !prefs.performance) return 'Performance sharing is off. Send !performance on to receive ranks and stats in chat.';
    if (['matches','rank','stats'].includes(command)) {
      const {rows:logs}=await deps.pool.query(RECENT,[row.lock_id,wearerSteam,row.session_id]);
      if(!logs.length)return 'No analyzed match yet for this session. Send !status to check processing.';
      if(command==='matches')return ['Recent matches (newest first):',...logs.map((log,index)=>{
        const data=cardData(log,prefs,lock);
        return `${index+1}. ${data.mapName} · ${data.date} · ${data.time}${log.action_status==='partial'?' (partial)':''}`;
      }),'Send !match 1–5 for a playercard.'].join('\n');
      if(command==='rank'){
        const ranks=new Map();
        for(const log of logs){const data=cardData(log,{...prefs,discreet:false},lock),rank=data.rankInfo;if(!rank)continue;const key=rank.mode==='premier'?'premier':rank.mode+':'+rank.map;if(!ranks.has(key))ranks.set(key,`${rank.mode==='premier'?'':data.mapName+' · '}${data.rank}${rank.value===0?' (unranked)':''}`);}
        return ranks.size?'Latest recorded ranks within five recent matches:\n'+[...ranks.values()].join('\n'):'No rank was recorded in your five most recent analyzed matches.';
      }
      const kills=logs.reduce((sum,log)=>sum+safeStat(log.stats?.kills),0),deaths=logs.reduce((sum,log)=>sum+safeStat(log.stats?.deaths),0),assists=logs.reduce((sum,log)=>sum+safeStat(log.stats?.assists),0);
      return `Recent ${logs.length} analyzed match${logs.length===1?'':'es'} (not lifetime):\n${logs.filter(log=>log.stats?.result==='win').length} wins · ${logs.filter(log=>log.stats?.result==='loss').length} losses · ${logs.filter(log=>log.stats?.result==='tie').length} draws\n${kills} K / ${deaths} D / ${assists} A\nK/D: ${deaths?(kills/deaths).toFixed(2):'— (no deaths recorded)'}`;
    }
    if (command === 'last' || command==='result' || selection) {
      const logs = await deps.pool.query(selection?RECENT:LATEST,[row.lock_id,wearerSteam,row.session_id]);
      const log=logs.rows[selection?Number(selection[1])-1:0];
      if (!log) return selection?'That recent match is not available. Send !matches for the list.':'No analyzed match yet for this session. Send !status to check match history and processing.';
      if(command==='result')return textResult(log,prefs,lock);
      if(deps.cards)return deps.cards.issue({sessionId:row.session_id,recipient,steamId,analysisId:log.id,purpose:'command'});
      if (prefs.discreet) return 'Your latest match report is available in the extension. Turn off Private in Settings to receive details here; hidden Chaster time stays private.';
      return messageFor(log,prefs,lock);
    }
    const connection = await deps.pool.query('SELECT connection_status,last_sync_at FROM chasterstrike_steam_connections WHERE account_id=$1 AND steam_id=$2', [row.account_id,wearerSteam]);
    const history = connection.rows[0];
    const lines = ['Steam: connected.',`Match history: ${!history ? 'not connected. Open Settings and save your Steam codes.' : history.connection_status === 'ready' ? 'connected.' : history.connection_status === 'rate_limited' ? 'Steam rate limit; retrying automatically.' : 'needs attention. Recheck your Steam codes in Settings.'}`,
      `Resolver: ${resolverReady ? 'ready' : 'reconnecting; matches may be delayed'}.`,
      `Automatic reports: ${prefs.enabled ? 'on' : 'off'}. Discreet: ${prefs.discreet ? 'on' : 'off'}.`];
    if (visible) {
      const queue = await deps.pool.query(`SELECT
        COUNT(*) FILTER (WHERE status='queued')::int AS queued,
        COUNT(*) FILTER (WHERE status='analyzing')::int AS processing,
        COUNT(*) FILTER (WHERE status='failed')::int AS failed
        FROM chasterstrike_share_codes WHERE account_id=$1 AND steam_id=$2`,[row.account_id,wearerSteam]);
      const counts = queue.rows[0] || {};
      lines.push(`Processing: ${Number(counts.queued) || 0} queued; ${Number(counts.processing) || 0} downloading/analyzing; ${Number(counts.failed) || 0} failed.`);
      const problem = await deps.pool.query(`SELECT last_error FROM chasterstrike_share_codes
        WHERE account_id=$1 AND steam_id=$2 AND status IN ('queued','failed') AND last_error IS NOT NULL
        ORDER BY last_attempt_at DESC NULLS LAST LIMIT 1`,[row.account_id,wearerSteam]);
      const error = problem.rows[0]?.last_error || '';
      if (/size limit|larger than/i.test(error)) lines.push('Blocked: replay exceeds the server size limit. An operator must adjust it before retrying.');
      else if (/decompress|pars/i.test(error)) lines.push('Last attempt: demo could not be processed. Check the extension for details.');
      else if (/replay download returned HTTP 50[234]/i.test(error)) lines.push('Last attempt: Valve replay download unavailable. Queued downloads retry after at least five minutes.');
      else if (/429|rate.?limit/i.test(error)) lines.push('Last attempt: upstream rate limit. Queued matches retry automatically.');
      else if (error) lines.push('Last attempt: upstream service unavailable. Queued matches will retry automatically.');
      const last = await deps.pool.query(LATEST,[row.lock_id,wearerSteam,row.session_id]);
      lines.push(last.rows[0] ? 'A match report is available. Send !last.' : 'No analyzed match yet for this session.');
    }
    if (command === 'status' && deps.tf2Status) {
      try {
        const extra = await deps.tf2Status(steamId);
        if (extra) lines.push(extra);
      } catch { lines.push('TF2: status is temporarily unavailable.'); }
    }
    if (command === 'status') {
      const line = await gmodLine(prefs.discreet === true);
      if (line) lines.push(line);
    }
    if(command==='queue')return lines.filter(line=>line.startsWith('Processing:')||line.startsWith('Last attempt:')||line.startsWith('Blocked:')).concat('Queued jobs retry after at least five minutes; this command does not force a retry.').join('\n');
    if (command === 'status') {
      const classic = await classicSessionStatus(deps, steamId);
      if (classic) lines.push(classic);
    }
    return lines.join('\n');
  }
  async function tick() {
    if (running || !deps.enabled()) return;
    running = true;
    try {
      let batch;
      try { batch = await deps.transport('/commands/poll',{}); }
      catch (error) { lastResolverReady = false; throw error; }
      lastResolverReady = batch?.resolverReady === true;
      if (!Array.isArray(batch.commands) || !batch.commands.length) return;
      await deps.ensureSchema();
      for(const [id,entry] of replies)if(Date.now()-entry.time>600000)replies.delete(id);
      for (const job of batch.commands.slice(0,10)) {
        if (!/^[a-f0-9-]{36}$/.test(String(job.id || ''))) continue;
        let message;
        const cached=replies.get(job.id);
        if(cached&&(cached.steamId!==job.steamId||cached.command!==job.command))continue;
        try {
          message = cached?cached.message:await answer(job.command,job.steamId,batch.resolverReady === true);
          replies.set(job.id,{message,time:Date.now(),steamId:job.steamId,command:job.command});
          if(replies.size>1000)replies.delete(replies.keys().next().value);
        }
        catch { message = 'Your command could not be verified right now. Please retry shortly or open the extension.'; }
        await deps.transport('/commands/reply',{ id:job.id,...(typeof message==='string'?{message}:message) }).catch(() => {});
      }
    } finally { running = false; }
  }
  return { answer, tick, resolverReady: () => lastResolverReady };
}
module.exports = { createCommands, CANDIDATES, LATEST, RECENT };
