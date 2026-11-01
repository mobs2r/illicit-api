'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatSafety, registerChatSafetyRoutes } = require('./chat-safety');
const { createInventoryReader, nextInventoryCursor } = require('./steam-inventory-reader');

test('blocks stop direct contact in either direction and can be removed', async () => {
  const rows = new Set();
  const db = {query: async (sql, p) => {
    if (sql.startsWith('SELECT steam_id')) return {rows:[{steam_id:p[0]}]};
    if (sql.startsWith('INSERT INTO chat_user_blocks')) rows.add(p.join(':'));
    if (sql.startsWith('DELETE FROM chat_user_blocks')) rows.delete(p.join(':'));
    if (sql.startsWith('SELECT 1')) return {rows:rows.has(p.join(':')) || rows.has([...p].reverse().join(':')) ? [{}] : []};
    return {rows:[...rows].filter(x=>x.startsWith(p[0]+':')).map(x=>({target_id:x.split(':')[1]}))};
  }};
  const safety = createChatSafety(db);
  assert.deepEqual(await safety.block('a','b',true), ['b']);
  await assert.rejects(safety.assertContact('a','b'), {statusCode:403});
  await assert.rejects(safety.assertContact('b','a'), {statusCode:403});
  await safety.assertContact('a','c');
  await safety.block('a','b',false);
  await safety.assertContact('a','b');
  await assert.rejects(safety.block('a','a',true), {statusCode:400});
});

test('reports are one per pair and do not leak another DM or inaccessible adult message', async () => {
  const saved = new Set();
  let message = {id:12,steam_id:'b',recipient_steam_id:'a',channel:'dm',body:'Evidence'};
  const db = {query: async(sql,p) => {
    if (sql.startsWith('SELECT steam_id')) return {rows:[{}]};
    if (sql.startsWith('SELECT id,')) return {rows:[message]};
    assert.match(sql,/ON CONFLICT \(reporter_id,target_id\) WHERE channel <> 'profile' DO NOTHING/);
    const key = p.slice(0,2).join(':');
    if (saved.has(key)) return {rows:[]};
    saved.add(key); assert.equal(p[5],'Evidence'); return {rows:[{id:1}]};
  }};
  const safety = createChatSafety(db), input = {targetId:'b',messageId:12,category:'harassment',details:'Please review this.'};
  await assert.rejects(safety.report('c',input,false), {statusCode:404});
  await safety.report('a',input,false);
  await assert.rejects(safety.report('a',input,false), {statusCode:409});
  message = {...message,recipient_steam_id:null,channel:'nsfw'};
  await assert.rejects(safety.report('c',input,false), {statusCode:404});
  await safety.report('c',input,true);
  await assert.rejects(safety.report('d',{...input,details:'x'},true),{statusCode:400});
});

test('report queue requires site moderation, not room ownership', async () => {
  const routes = new Map(); let canModerate = false, reads = 0;
  registerChatSafetyRoutes({get:(path,...handlers)=>routes.set(path,handlers.at(-1)),post(){}}, {
    pool:{query:async()=>{reads++;return {rows:[]};}}, requireUser(){},
    moderation:{role:async()=>({roomOwner:true,canModerate})},adultAccess:async()=>false
  });
  const res = {setHeader(){},status(n){this.code=n;return this;},json(data){this.data=data;return this;}};
  await routes.get('/api/chat/reports')({steamId:'a',query:{}},res);
  assert.equal(res.code,403); assert.equal(reads,0);
  canModerate = true;
  await routes.get('/api/chat/reports')({steamId:'a',query:{}},res);
  assert.equal(reads,1); assert.deepEqual(res.data.reports,[]);
});

test('inventory retries use smaller pages and coalesce requests', async () => {
  let calls = 0; const delays = [];
  const reader = createInventoryReader({sleep:async ms=>delays.push(ms),fetchImpl:async url=>{
    calls++;
    if (calls === 1) return {ok:false,status:503};
    assert.equal(new URL(url).searchParams.get('count'),'500');
    return {ok:true,json:async()=>({success:1,total_inventory_count:0})};
  }});
  const [a,b] = await Promise.all([reader.page('76561198053376127'),reader.page('76561198053376127')]);
  assert.equal(a,b); assert.equal(calls,2); assert.deepEqual(delays,[750]);
});

test('a Steam rate limit pauses all inventory scans without retry storms', async () => {
  let time=1000, calls=0;
  const reader=createInventoryReader({now:()=>time,fetchImpl:async()=>{
    calls++;
    return calls===1 ? {ok:false,status:429,headers:{get:()=> '120'}} : {ok:true,json:async()=>({success:1,total_inventory_count:0})};
  }});
  await assert.rejects(reader.page('76561198053376127'),/429/);
  await assert.rejects(reader.page('76561198181686915'),/rate limited/);
  assert.equal(calls,1);
  time+=120001;
  await reader.page('76561198181686915');
  assert.equal(calls,2);
});

test('private inventory is not repeatedly fetched; malformed pages never count as empty', async () => {
  let calls=0;
  const privateReader=createInventoryReader({fetchImpl:async()=>{calls++;return {ok:false,status:403};}});
  await assert.rejects(privateReader.page('76561198181686915'),/private/); assert.equal(calls,1);
  const broken=createInventoryReader({sleep:async()=>{},fetchImpl:async()=>({ok:true,json:async()=>({success:1})})});
  await assert.rejects(broken.page('76561198181686915'),/incomplete/);
});

test('pagination accepts descending opaque cursors but rejects loops and truncated pages', () => {
  const visited=new Set();
  assert.equal(nextInventoryCursor({more_items:1,last_assetid:'900',assets:[{}]},visited),'900');
  assert.equal(nextInventoryCursor({more_items:'1',last_assetid:'100',assets:[{}]},visited),'100');
  assert.throws(()=>nextInventoryCursor({more_items:1,last_assetid:'900',assets:[{}]},visited),/incomplete/);
  assert.throws(()=>nextInventoryCursor({more_items:true,last_assetid:'101',assets:[]},visited),/incomplete/);
  assert.throws(()=>nextInventoryCursor({more_items:1,assets:[{}]},visited),/incomplete/);
  assert.equal(nextInventoryCursor({more_items:0,assets:[]},visited),null);
});
