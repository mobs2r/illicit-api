const test = require('node:test'), assert = require('node:assert/strict');
const items = require('./codcity-items'), { prestigeAccount } = require('./codcity-prestige');
const maxXP = Array.from({length:39}, (_,i) => items.xpToNext(i+1)).reduce((a,b) => a+b, 0);
test('rank 40 caps cycle XP, retains lifetime totals, and resets display after prestige', () => {
  assert.equal(items.progressPayload(maxXP).level, 40);
  assert.equal(items.progressPayload(maxXP).prestige_available, true);
  assert.equal(items.applyMatchXp(maxXP, { result:'win', xp:2500 }).gained, 0);
  assert.deepEqual(items.applyMatchXp(maxXP-100, { result:'win', xp:2500 }).levels, [40]);
  const p = items.progressPayload(maxXP + 1000, { prestige:1, prestige_xp:maxXP });
  assert.equal(p.level, 2); assert.equal(p.lifetime_xp, maxXP+1000); assert.equal(p.prestige, 1);
});
test('every prestige roll is Rare or better and is a weapon skin or player model', () => {
  for (let i=0; i<1000; i++) { const {item} = items.rollPrestigeDrop(() => i/1000); assert.ok(items.RARITIES.indexOf(item.rarity)>=2); assert.ok(item.type===items.SKIN_TYPE || item.slot==='character'); }
});
function fixture({ level40 = true, failGrant = false } = {}) {
  const sql = [], state = { xp:level40 ? maxXP : 0, prestige:0, prestige_xp:0 };
  const client = { async query(q, args) { sql.push(q); if(q.startsWith('SELECT')) return {rows:[{...state}]}; if(q.startsWith('UPDATE codcity_progress')) { state.prestige=args[1]; state.prestige_xp=state.xp; } return {rows:[]}; }, release() {} };
  let grants=0;
  return { state, sql, get grants(){return grants;}, args:{pool:{connect:async()=>client},accountId:'verified',expectedPrestige:0,grant:async()=>{grants++; if(failGrant)throw Error('Unavailable'); return 'instance';}} };
}
test('one prestige atomically grants one item; replay and low rank do not grant', async () => {
  const f=fixture(); const r=await prestigeAccount(f.args); assert.equal(r.progress.level,1); assert.equal(r.progress.prestige,1); assert.equal(f.grants,1); assert.ok(f.sql.includes('COMMIT'));
  await assert.rejects(prestigeAccount(f.args), /rank 40/); assert.equal(f.grants,1);
  const low=fixture({level40:false}); await assert.rejects(prestigeAccount(low.args), /rank 40/); assert.equal(low.grants,0);
});
test('grant failure rolls back and never resets rank', async () => {
  const f=fixture({failGrant:true}); await assert.rejects(prestigeAccount(f.args), /Unavailable/); assert.equal(f.state.prestige,0); assert.ok(f.sql.includes('ROLLBACK')); assert.ok(!f.sql.includes('COMMIT'));
});
