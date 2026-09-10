'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../store');
function fixture(answer) {
  const queries=[]; let released=false;
  const client={query:async(sql,args)=>{queries.push({sql,args});return answer(sql,args);},release:()=>{released=true;}};
  return {store:new Store({connect:async()=>client}),queries,released:()=>released};
}
test('claim locks the account and commits one ledger credit',async()=>{
  const f=fixture(sql=>({rows:sql.includes('FROM atlantis_accounts')?[{coins:0,streak:0,last_claim_day:null}]:sql.includes('clock_timestamp')?[{now:'2026-09-09T12:00:00Z'}]:[]}));
  assert.equal((await f.store.claim('id')).coins,100);
  assert.ok(f.queries.some(q=>q.sql.includes('FOR UPDATE')));
  assert.deepEqual(f.queries.find(q=>q.sql.includes('INSERT INTO atlantis_ledger')).args,['id','daily','2026-09-09',100]);
  assert.equal(f.queries.at(-1).sql,'COMMIT'); assert.ok(f.released());
});
test('duplicate daily claim rolls back without a balance update',async()=>{
  const f=fixture(sql=>({rows:sql.includes('FROM atlantis_accounts')?[{streak:1,last_claim_day:'2026-09-09'}]:sql.includes('clock_timestamp')?[{now:'2026-09-09T12:00:00Z'}]:[]}));
  await assert.rejects(f.store.claim('id'),{status:409});
  assert.equal(f.queries.at(-1).sql,'ROLLBACK');assert.ok(f.released());assert.ok(!f.queries.some(q=>q.sql.startsWith('UPDATE')));
});
test('purchase trusts catalog pricing and debits exactly once',async()=>{
  const f=fixture(sql=>({rows:sql.includes('FROM atlantis_accounts')?[{coins:1000}]:[]}));
  await f.store.purchase('id','pearl');
  assert.deepEqual(f.queries.find(q=>q.sql.startsWith('UPDATE')).args,['id',150]);
  assert.equal(f.queries.at(-1).sql,'COMMIT');
});
test('insufficient balance and existing ownership never debit',async()=>{
  for (const owned of [false,true]) {
    const f=fixture(sql=>({rows:sql.includes('FROM atlantis_accounts')?[{coins:owned?1000:0}]:sql.includes('SELECT 1')&&owned?[{}]:[]}));
    await assert.rejects(f.store.purchase('id','pearl'),{status:409});
    assert.ok(!f.queries.some(q=>q.sql.startsWith('UPDATE')));assert.equal(f.queries.at(-1).sql,'ROLLBACK');
  }
});
test('database identity rejects legacy Omerta tables',async()=>{
  const store = new Store({query:async(sql)=>({rows:sql.includes('product')?[{product:'atlantis'}]:[{legacy:'players'}]})});
  await assert.rejects(store.ready(),/Omerta/);
});

test('equipment verifies ownership, derives the slot and never moves currency',async()=>{
  const f=fixture(sql=>({rows:sql.includes('FROM atlantis_accounts')?[{coins:100}]:sql.includes('SELECT 1')?[{}]:[]}));
  await f.store.equip('id','navigator',true);
  assert.deepEqual(f.queries.find(q=>q.sql.startsWith('INSERT INTO atlantis_equipment')).args,['id','badge','navigator']);
  assert.ok(!f.queries.some(q=>q.sql.includes('ledger')||q.sql.startsWith('UPDATE atlantis_accounts')));
  assert.equal(f.queries.at(-1).sql,'COMMIT');
  await f.store.equip('id','navigator',false);
  assert.deepEqual(f.queries.find(q=>q.sql.startsWith('DELETE')).args,['id','badge','navigator']);
});
test('unowned or invalid equipment fails without writing',async()=>{
  const f=fixture(sql=>({rows:sql.includes('FROM atlantis_accounts')?[{}]:[]}));
  await assert.rejects(f.store.equip('id','navigator',true),{status:403});
  await assert.rejects(f.store.equip('id','missing',true),{status:400});
  await assert.rejects(f.store.equip('id','navigator','true'),{status:400});
  assert.ok(!f.queries.some(q=>q.sql.startsWith('INSERT')||q.sql.startsWith('DELETE')));
});
