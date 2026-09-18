'use strict';
const { createHash } = require('node:crypto');

// Version IDs when eligibility or payouts change. Periods are supplied by the
// server's Regina reset clock, never by the browser.
const dailyPool = [
  ['type','Warm up the keys','Complete a verified typing run.','typing', [1,2,3], [15,25,35], '⌨','typing'],
  ['clean','No backspace energy','Finish a typing run with no errors and at least 40 correct characters.','typing_clean',[1],[25],'⌨','typing'],
  ['chat','Say hello to the family','Post a visible message in a public channel.','chat',[1],[10],'💬','chat'],
  ['react','Good company','React to someone else’s visible public message.','reaction',[1],[10],'♥','chat'],
  ['pool','Rack up a round','Finish a tracked Pool match. Untracked practice does not count.','pool',[1,2],[20,30],'🎱','pool'],
  ['zap','A little spark','Collect a coin from the welcome zap.','zap',[1,5],[5,10],'⚡','zap'],
  ['pachinko','Down the board','Finish one Pachinko drop. The stake and outcome do not matter.','pachinko',[1],[10],'●','pachinko'],
  ['crash','Flight log','Finish one tracked Crash round. The stake and outcome do not matter.','crash',[1],[10],'↗','crash'],
  ['roulette','At the table','Join one Roulette round. The stake and outcome do not matter.','roulette',[1],[10],'◉','roulette']
];
const achievementPool = [
  ['hello','Welcome to the family','Claim your first check-in.','checkin',1,25,'★','rewards'],
  ['regular','A familiar face','Check in on seven different reward days.','checkin',7,100,'★','rewards'],
  ['resident','Part of the furniture','Check in on 30 different reward days.','checkin',30,250,'★','rewards'],
  ['typing1','First draft','Complete a verified typing run.','typing',1,25,'⌨','typing'],
  ['typing25','Keyboard regular','Complete 25 verified typing runs.','typing',25,100,'⌨','typing'],
  ['typing100','The novelist','Complete 100 verified typing runs.','typing',100,250,'⌨','typing'],
  ['clean','Not a typo in sight','Complete a clean run with at least 40 correct characters.','typing_clean',1,50,'⌨','typing'],
  ['speed','Sixty in a thirty','Reach 60 WPM in a verified run lasting at least 15 seconds.','typing_speed',1,75,'⌨','typing'],
  ['pool','Chalk it up','Finish a tracked Pool match.','pool',1,25,'🎱','pool'],
  ['pool8','Eight is enough','Finish a tracked 8-ball match.','pool8',1,25,'🎱','pool'],
  ['pool9','Nine lives','Finish a tracked 9-ball match.','pool9',1,25,'🎱','pool'],
  ['pool25','Table manners','Finish 25 tracked Pool matches.','pool',25,100,'🎱','pool'],
  ['pachinko','Gravity works','Finish a Pachinko drop, whatever the outcome.','pachinko',1,20,'●','pachinko'],
  ['roulette','Round and round','Join a Roulette round, whatever the outcome.','roulette',1,20,'◉','roulette'],
  ['crash','Flight recorder','Finish a tracked Crash round, whatever the outcome.','crash',1,20,'↗','crash'],
  ['chat','Icebreaker','Post your first visible public message.','chat',1,15,'💬','chat'],
  ['chat25','Good conversation','Post 25 visible public messages.','chat',25,50,'💬','chat'],
  ['reaction','I felt that','React to someone else’s visible public message.','reaction',1,15,'♥','chat'],
  ['reaction10','Appreciation society','React to ten different public messages from other people.','reaction',10,50,'♥','chat'],
  ['zap','Static electricity','Collect 25 confirmed zap coins.','zap',25,25,'⚡','zap']
];
// Display-only difficulty: neither the tier nor its order affects eligibility,
// progress, claim receipts, or payouts. Longer milestones and skill challenges
// sit above first steps; participation never requires a larger wager or a loss.
const achievementTiers = Object.freeze(['iron','bronze','silver','gold','platinum','diamond']);
const achievementTierById = Object.freeze({
  hello:'iron', typing1:'iron', chat:'iron', reaction:'iron',
  pool:'bronze', pool8:'bronze', pool9:'bronze', pachinko:'bronze', roulette:'bronze', crash:'bronze', zap:'bronze',
  clean:'silver', chat25:'silver', reaction10:'silver',
  regular:'gold', typing25:'gold',
  speed:'platinum', pool25:'platinum',
  resident:'diamond', typing100:'diamond'
});
const hash = value => createHash('sha256').update(value).digest().readUInt32BE(0);
function dailyCatalog(account, date) {
  const seed = `omerta-rewards-v1:${account}:${date}`;
  // Always offer check-in + community + skill play; two wildcards rotate across
  // the remaining modes. There is no completion bonus requiring a wager.
  const pick = rows => [...rows].filter(row => process.env.PRODUCT_PROFILE !== 'atlantis' || !['pool','pachinko','roulette','crash'].includes(row[0])).sort((a,b)=>hash(seed+a[0])-hash(seed+b[0])||a[0].localeCompare(b[0]));
  const chosen = [pick(dailyPool.filter(row=>['type','clean'].includes(row[0])))[0],pick(dailyPool.filter(row=>['chat','react'].includes(row[0])))[0]];
  chosen.push(...pick(dailyPool.filter(row=>!chosen.includes(row))).slice(0,3));
  return [{id:'v1.checkin',name:'Daily check-in',description:'Drop by and claim your daily coins.',metric:'checkin_ready',target:1,reward_coins:process.env.PRODUCT_PROFILE==='atlantis'?100:20,icon:'★',action:'rewards',difficulty:'Easy'}, ...chosen.map(row=>{
    const [id,name,description,metric,targets,rewards,icon,action]=row,variant=hash(seed+id+':target')%targets.length;
    const target=targets[variant];
    const detail = target>1 ? ({type:`Complete ${target} verified typing runs.`,pool:`Finish ${target} tracked Pool matches. Untracked practice does not count.`,zap:`Collect ${target} coins from the welcome zap.`})[id] || description : description;
    return {id:`v1.${id}`,name,description:detail,metric,target,reward_coins:rewards[variant],icon,action,difficulty:target>1?'Medium':'Easy'};
  })];
}
const achievements = achievementPool.filter(row => process.env.PRODUCT_PROFILE !== 'atlantis' || !['pool','pachinko','roulette','crash'].includes(row[7])).map(([id,name,description,metric,target,reward_coins,icon,action])=>({id:`v1.${id}`,name,description,metric,target,reward_coins,icon,action,tier:achievementTierById[id]}));

// Existing, account-scoped records only. No generic browser-supplied progress API.
const activitySql = `WITH events AS (
 SELECT 'typing' AS metric, created_at AS at FROM arcade_typing_results WHERE steam_id=$1 AND completed=true
 UNION ALL SELECT 'typing_clean',created_at FROM arcade_typing_results WHERE steam_id=$1 AND completed=true AND errors=0 AND correct_chars>=40
 UNION ALL SELECT 'typing_speed',created_at FROM arcade_typing_results WHERE steam_id=$1 AND completed=true AND wpm>=60 AND duration_ms>=15000
 UNION ALL SELECT 'pool',settled_at FROM arcade_pool_sessions WHERE steam_id=$1 AND status IN ('won','lost') AND settled_at>=created_at+interval '30 seconds'
 UNION ALL SELECT CASE WHEN mode ILIKE '9%' THEN 'pool9' ELSE 'pool8' END,settled_at FROM arcade_pool_sessions WHERE steam_id=$1 AND status IN ('won','lost') AND settled_at>=created_at+interval '30 seconds'
 UNION ALL SELECT 'pachinko',created_at FROM pachinko_scores WHERE steam_id=$1
 UNION ALL SELECT 'crash',ended_at FROM arcade_crash_sessions WHERE steam_id=$1 AND status IN ('cashed_out','crashed') AND ended_at IS NOT NULL
 UNION ALL SELECT 'roulette',created_at FROM transactions WHERE steam_id=$1 AND reason='roulette_bet' AND amount<0
 UNION ALL SELECT 'zap',created_at FROM transactions WHERE steam_id=$1 AND reason='welcome_zap' AND amount=1
 UNION ALL SELECT 'chat',created_at FROM chat_messages WHERE steam_id=$1 AND recipient_steam_id IS NULL AND deleted_at IS NULL AND moderation_status='visible'
 UNION ALL SELECT 'reaction',MIN(r.created_at) FROM chat_reactions r JOIN chat_messages m ON m.id=r.message_id WHERE r.steam_id=$1 AND m.steam_id<>$1 AND m.recipient_steam_id IS NULL AND m.deleted_at IS NULL AND m.moderation_status='visible' GROUP BY r.message_id
 UNION ALL SELECT 'checkin',claimed_at FROM reward_claims WHERE steam_id=$1 AND kind='daily' AND reward_id='v1.checkin'
) SELECT metric,COUNT(*)::int AS lifetime,COUNT(*) FILTER (WHERE at >= $2 AND at < $3)::int AS daily FROM events WHERE at < $3 GROUP BY metric`;

async function readState(client, account, slot, date) {
  const result = await client.query(activitySql,[account,slot.slotStart,slot.nextStart]);
  const daily={checkin_ready:1},lifetime={};
  for(const row of result.rows){daily[row.metric]=Number(row.daily)||0;lifetime[row.metric]=Number(row.lifetime)||0;}
  const claims=await client.query('SELECT kind, period, reward_id FROM reward_claims WHERE steam_id=$1 AND (period=$2 OR kind=\'achievement\')',[account,date]);
  const claimed=new Set(claims.rows.map(row=>`${row.kind}:${row.period}:${row.reward_id}`));
  const decorate=(catalog,kind,period,stats)=>catalog.map(item=>{
    const progress=Math.min(item.target,Math.max(0,stats[item.metric]||0)),isClaimed=claimed.has(`${kind}:${period}:${item.id}`);
    return {...item,kind,period,progress:isClaimed?item.target:progress,completed:isClaimed||progress>=item.target,claimed:isClaimed};
  });
  const quests=decorate(dailyCatalog(account,date),'daily',date,daily);
  let streak;
  if (process.env.PRODUCT_PROFILE === 'atlantis') {
    const history=await client.query("SELECT period FROM reward_claims WHERE steam_id=$1 AND kind='daily' AND reward_id='v1.checkin' ORDER BY period DESC LIMIT 32",[account]);
    const days=new Set(history.rows.map(row=>row.period));
    streak=1;
    for(let offset=1;offset<=30;offset++) {
      const previous=new Date(Date.parse(date+'T00:00:00Z')-offset*86400000).toISOString().slice(0,10);
      if(!days.has(previous)) break;
      streak++;
    }
    quests[0].reward_coins=100+Math.min(30,streak-1);
    quests[0].description=`Claim daily coins · ${streak}${streak===31?'+':''}-day streak · +${Math.min(30,streak-1)}% daily bonus.`;
    for(const quest of quests) quest.description=quest.description.replace(/welcome zap/g,'trident');
  }
  return {reset_at:slot.nextStart.toISOString(),period:date,quests,achievements:decorate(achievements,'achievement','lifetime',lifetime),...(streak?{streak}:{})};
}

function rewardError(message,status=400){return Object.assign(new Error(message),{status});}
async function claimReward(client, account, input, slot, date) {
  if (!['daily','achievement'].includes(input.kind) || typeof input.id!=='string' || input.id.length>80) throw rewardError('Invalid reward.');
  const period=input.kind==='daily'?date:'lifetime';
  if(input.period!==period) throw rewardError('This reward rotation has ended. Refresh Rewards.',409);
  await client.query('BEGIN');
  try {
    // Same lock order as economy operations: player first, then receipt. This
    // serializes concurrent claims and rolls back the receipt if crediting fails.
    const player=await client.query('SELECT balance FROM players WHERE steam_id=$1 AND deleted_at IS NULL FOR UPDATE',[account]);
    if(!player.rows.length) throw rewardError('Account not found.',404);
    const state=await readState(client,account,slot,date);
    const reward=(input.kind==='daily'?state.quests:state.achievements).find(item=>item.id===input.id);
    if(!reward) throw rewardError('This reward is not in your rotation.',404);
    if(reward.claimed){await client.query('COMMIT');return {success:true,already_claimed:true,reward:0,new_balance:Number(player.rows[0].balance)};}
    if(!reward.completed) throw rewardError('This challenge is not complete.',409);
    const receipt=await client.query('INSERT INTO reward_claims (steam_id,kind,period,reward_id,coins) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING reward_id',[account,input.kind,period,reward.id,reward.reward_coins]);
    if(!receipt.rows.length) throw rewardError('Reward already claimed. Refresh Rewards.',409);
    const balance=await client.query('UPDATE players SET balance=balance+$2 WHERE steam_id=$1 RETURNING balance',[account,reward.reward_coins]);
    await client.query('INSERT INTO transactions (steam_id,amount,reason) VALUES ($1,$2,$3)',[account,reward.reward_coins,`reward:${input.kind}:${period}:${reward.id}`]);
    await client.query('COMMIT');
    return {success:true,reward:reward.reward_coins,new_balance:Number(balance.rows[0].balance)};
  } catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
}

module.exports={dailyCatalog,achievements,achievementTiers,activitySql,readState,claimReward};
