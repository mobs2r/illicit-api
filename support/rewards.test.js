'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {dailyCatalog,achievements,activitySql,readState,claimReward}=require('./rewards');
const date='2026-09-11',slot={slotStart:new Date('2026-09-11T14:00:00Z'),nextStart:new Date('2026-09-12T14:00:00Z')};
function db({activity=[],claimed=[],failCredit=false}={}){
 const calls=[];
 return {calls,async query(sql,args=[]){
  calls.push([sql,args]);
  if(sql===activitySql)return {rows:activity};
  if(sql.startsWith('SELECT kind'))return {rows:claimed};
  if(sql.startsWith('SELECT balance'))return {rows:[{balance:100}]};
  if(sql.startsWith('INSERT INTO reward_claims'))return {rows:[{reward_id:args[3]}]};
  if(sql.startsWith('UPDATE players')){if(failCredit)throw Error('offline');return {rows:[{balance:100+args[1]}]};}
  return {rows:[]};
 }};
}
test('daily rotation is deterministic per account and date, unique and bounded',()=>{
 const a=dailyCatalog('alice',date);assert.deepEqual(a,dailyCatalog('alice',date));
 assert.equal(a.length,6);assert.equal(new Set(a.map(q=>q.id)).size,6);
 assert.equal(a[0].id,'v1.checkin');assert.ok(a.some(q=>q.action==='typing'));assert.ok(a.some(q=>q.action==='chat'));
 assert.notDeepEqual(a,dailyCatalog('alice','2026-09-12'));assert.notDeepEqual(a,dailyCatalog('bob',date));
 assert.ok(a.reduce((sum,q)=>sum+q.reward_coins,0)<=130);
 const modes=new Set();for(let d=1;d<=28;d++)dailyCatalog('alice',`2026-09-${String(d).padStart(2,'0')}`).forEach(q=>modes.add(q.action));
 for(const mode of ['typing','pool','pachinko','roulette','crash','chat','zap'])assert.ok(modes.has(mode));
});
test('milestones include each Arcade mode without rewards based on losses or stake sizes',()=>{
 assert.equal(new Set(achievements.map(q=>q.id)).size,achievements.length);
 for(const mode of ['typing','pool','pachinko','roulette','crash'])assert.ok(achievements.some(q=>q.action===mode));
 assert.ok(achievements.every(q=>q.reward_coins>0&&q.reward_coins<=250));
 assert.ok(achievements.every(q=>!/loss|stake|wager|spent/.test(q.metric)));
});
test('progress uses visible public chat and other-person reactions, ignores bare Pool reports',()=>{
 assert.match(activitySql,/recipient_steam_id IS NULL/);assert.match(activitySql,/moderation_status='visible'/);
 assert.match(activitySql,/m\.steam_id<>\$1/);assert.match(activitySql,/GROUP BY r\.message_id/);
 assert.match(activitySql,/arcade_pool_sessions/);assert.doesNotMatch(activitySql,/pool_matches/);
 assert.match(activitySql,/reason='welcome_zap'/);assert.match(activitySql,/at >= \$2 AND at < \$3/);
});
test('claim status survives deleted activity and daily receipts do not leak across rotations',async()=>{
 const client=db({claimed:[{kind:'achievement',period:'lifetime',reward_id:'v1.reaction'}]});
 const state=await readState(client,'alice',slot,date);
 assert.equal(state.achievements.find(q=>q.id==='v1.reaction').claimed,true);
 assert.equal(state.quests[0].claimed,false);assert.equal(state.quests[0].completed,true);
 assert.deepEqual(client.calls[0][1],['alice',slot.slotStart,slot.nextStart]);
});
test('claim locks account, inserts receipt and credits only the server catalog amount',async()=>{
 const client=db();const result=await claimReward(client,'alice',{id:'v1.checkin',kind:'daily',period:date,reward:999999,progress:999},slot,date);
 assert.equal(result.reward,20);assert.equal(result.new_balance,120);
 assert.match(client.calls[1][0],/FOR UPDATE/);
 const insert=client.calls.find(([sql])=>sql.startsWith('INSERT INTO reward_claims'));assert.deepEqual(insert[1],['alice','daily',date,'v1.checkin',20]);
 assert.equal(client.calls.at(-1)[0],'COMMIT');
});
test('retries never pay twice, even when the original response was lost',async()=>{
 const client=db({claimed:[{kind:'daily',period:date,reward_id:'v1.checkin'}]});
 const result=await claimReward(client,'alice',{id:'v1.checkin',kind:'daily',period:date},slot,date);
 assert.equal(result.already_claimed,true);assert.equal(result.reward,0);
 assert.ok(!client.calls.some(([sql])=>sql.startsWith('UPDATE players')));
});
test('expired periods, unavailable rotation entries and unfinished achievements reject',async()=>{
 await assert.rejects(claimReward(db(),'alice',{id:'v1.checkin',kind:'daily',period:'2026-09-10'},slot,date),e=>e.status===409);
 await assert.rejects(claimReward(db(),'alice',{id:'v1.invented',kind:'daily',period:date},slot,date),e=>e.status===404);
 await assert.rejects(claimReward(db(),'alice',{id:'v1.typing100',kind:'achievement',period:'lifetime'},slot,date),e=>e.status===409);
});
test('coin write failures roll back the receipt and audit together',async()=>{
 const client=db({failCredit:true});await assert.rejects(claimReward(client,'alice',{id:'v1.checkin',kind:'daily',period:date},slot,date));
 assert.equal(client.calls.at(-1)[0],'ROLLBACK');assert.ok(!client.calls.some(([sql])=>sql==='COMMIT'));
});
test('receipt schema is private, cascades account deletion and has a unique claim key',()=>{
 const sql=fs.readFileSync(path.join(__dirname,'rewards-schema.sql'),'utf8');
 assert.match(sql,/ENABLE ROW LEVEL SECURITY/);assert.match(sql,/REVOKE ALL.*FROM PUBLIC, anon, authenticated/);
 assert.match(sql,/PRIMARY KEY \(steam_id,kind,period,reward_id\)/);assert.match(sql,/ON DELETE CASCADE/);
});
