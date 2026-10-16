const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createPillService,slots,PILLS,PREFIX}=require('./codcity-pills');
function fixture({balance=5000,failGrant=false,failDebit=false}={}){
 let data={balance,stock:{},slots:[null,null,null,null,null],rolls:{},offers:{},debits:0,grants:0,events:0};
 let tail=Promise.resolve();const sql=[];
 const pool={async connect(){let unlock;const next=new Promise(r=>unlock=r),prior=tail;tail=next;await prior;let snapshot;
  return {release:unlock,async query(q,a=[]){sql.push(q);let rows=[];
   if(q==='BEGIN')snapshot=structuredClone(data);
   else if(q==='ROLLBACK')data=snapshot;
   else if(q.startsWith('SELECT balance'))rows=[{balance:data.balance}];
   else if(q.startsWith('SELECT receipt'))rows=data.rolls[a[1]]?[{receipt:data.rolls[a[1]]}]:[];
   else if(q.startsWith('UPDATE players')){if(failDebit)throw Error('debit failed');data.balance-=a[1];data.debits++;rows=[{balance:data.balance}];}
   else if(q.startsWith('INSERT INTO codcity_pill_rolls'))data.rolls[a[1]]=JSON.parse(a[2]);
   else if(q.startsWith('SELECT item_id, SUM'))rows=Object.entries(data.stock).filter(([,n])=>n>0).map(([item_id,quantity])=>({item_id,quantity}));
   else if(q.startsWith('SELECT slots'))rows=[{slots:data.slots}];
   else if(q.startsWith('SELECT COUNT(*)::text AS total'))rows=[{total:String(Object.values(data.offers).filter(o=>o.account_id===a[0]&&o.consumed_at).length)}];
   else if(q.startsWith('INSERT INTO codcity_pill_loadouts'))data.slots=JSON.parse(a[1]);
   else if(q.startsWith('SELECT id, pill_id'))rows=Object.values(data.offers).filter(o=>!o.consumed_at&&o.match_id===a[1]&&o.valid);
   else if(q.startsWith('SELECT 1 FROM codcity_pill_offers'))rows=[];
   else if(q.startsWith('INSERT INTO codcity_pill_offers'))data.offers[a[0]]={id:a[0],account_id:a[1],match_id:a[2],pill_id:a[3],valid:true};
   else if(q.startsWith('SELECT *, expires_at')){const o=data.offers[a[0]];rows=o&&o.account_id===a[1]&&o.match_id===a[2]?[o]:[];}
   else if(q.startsWith('SELECT id, instance_id'))rows=data.stock[a[1]]>0?[{id:a[1],instance_id:randomUUID()}]:[];
   else if(q.startsWith('UPDATE user_inventory'))data.stock[a[0]]--;
   else if(q.startsWith('UPDATE codcity_pill_offers'))data.offers[a[0]].consumed_at=true;
   else if(q.startsWith('INSERT INTO inventory_events'))data.events++;
   else if(q==='COMMIT'||q.startsWith('SET LOCAL')||q.startsWith('INSERT INTO transactions')){}
   else throw Error('Unhandled test SQL: '+q);
   return {rows};
  }};
 }};
 const service=createPillService({pool,choose:()=>0,reserve:(b,c)=>{if(b<c)throw Error('Insufficient balance');},grant:async(db,account,item)=>{data.grants++;if(failGrant)throw Error('grant failed');data.stock[item]=(data.stock[item]||0)+1;return randomUUID();}});
 return {service,get data(){return data;},sql};
}
test('five distinct valid selections; no fabricated or duplicate pills',()=>{
 assert.deepEqual(slots([PILLS[0].id,null,null,null,null]),[PILLS[0].id,null,null,null,null]);
 for(const value of [[],['fake',null,null,null,null],[PILLS[0].id,PILLS[0].id,null,null,null]])assert.throws(()=>slots(value));
});
test('concurrent retries charge 1,000 and grant exactly one instance',async()=>{
 const f=fixture(),key=randomUUID();const [a,b]=await Promise.all([f.service.roll('owner',key),f.service.roll('owner',key)]);
 assert.deepEqual(a,b);assert.equal(a.price,1000);assert.equal(f.data.balance,4000);assert.equal(f.data.grants,1);assert.equal(f.data.debits,1);
});
test('two intentional rolls charge separately; every grant failure rolls everything back',async()=>{
 const f=fixture();await f.service.roll('owner',randomUUID());await f.service.roll('owner',randomUUID());assert.equal(f.data.balance,3000);assert.equal(f.data.grants,2);
 for(const options of [{failGrant:true},{failDebit:true}]){const x=fixture(options);await assert.rejects(x.service.roll('owner',randomUUID()));assert.equal(x.data.balance,5000);assert.equal(x.data.grants,0);assert.deepEqual(x.data.stock,{});assert.deepEqual(x.data.rolls,{});assert.ok(x.sql.includes('ROLLBACK'));}
});
test('insufficient balance and invalid request IDs do not grant or debit',async()=>{
 const f=fixture({balance:999});await assert.rejects(f.service.roll('owner',randomUUID()),/Insufficient/);await assert.rejects(f.service.roll('owner','bad'),/request ID/);assert.equal(f.data.grants,0);assert.equal(f.data.balance,999);
});
test('equip validates ownership; draw does not consume, retries return the same offer',async()=>{
 const f=fixture(),match=randomUUID();await assert.rejects(f.service.equip('owner',[PILLS[0].id,null,null,null,null]),/collection/);
 await f.service.roll('owner',randomUUID());await f.service.equip('owner',[PILLS[0].id,null,null,null,null]);
 const a=await f.service.draw('owner',match),b=await f.service.draw('owner',match);assert.deepEqual(a,b);assert.equal(f.data.stock[PREFIX+PILLS[0].id],1);assert.equal(f.data.balance,4000);
 const state=await f.service.state('owner');assert.equal(state.catalog[0].quantity,1);assert.equal(state.slots[0],PILLS[0].id);assert.equal(state.pills_popped,0);
});
test('only swallowing consumes; concurrent retry consumes exactly once, never charges again',async()=>{
 const f=fixture(),match=randomUUID();await f.service.roll('owner',randomUUID());await f.service.equip('owner',[PILLS[0].id,null,null,null,null]);const offer=await f.service.draw('owner',match);
 const [a,b]=await Promise.all([f.service.swallow('owner',offer.offer_id,match),f.service.swallow('owner',offer.offer_id,match)]);
 assert.deepEqual(a,b);assert.equal(f.data.stock[PREFIX+PILLS[0].id],0);assert.equal(f.data.balance,4000);assert.equal(f.data.events,1);
 assert.equal((await f.service.state('owner')).pills_popped,1);assert.equal((await f.service.state('other')).pills_popped,0);
 await f.service.roll('owner',randomUUID());assert.equal((await f.service.state('owner')).pills_popped,1);
 await f.service.equip('owner',[PILLS[0].id,null,null,null,null]);await f.service.equip('owner',[null,null,null,null,null]);assert.deepEqual(f.data.slots,[null,null,null,null,null]);
});
test('wrong account, wrong match, expired offer and depleted stock fail closed',async()=>{
 const f=fixture(),match=randomUUID();await f.service.roll('owner',randomUUID());await f.service.equip('owner',[PILLS[0].id,null,null,null,null]);const offer=await f.service.draw('owner',match);
 await assert.rejects(f.service.swallow('other',offer.offer_id,match),/belong/);await assert.rejects(f.service.swallow('owner',offer.offer_id,randomUUID()),/belong/);
 f.data.offers[offer.offer_id].valid=false;await assert.rejects(f.service.swallow('owner',offer.offer_id,match),/expired/);
 f.data.offers[offer.offer_id].valid=true;f.data.stock[PREFIX+PILLS[0].id]=0;await assert.rejects(f.service.swallow('owner',offer.offer_id,match),/no longer own/);assert.equal(f.data.events,0);
});
