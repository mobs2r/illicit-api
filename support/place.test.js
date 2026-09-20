const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validate,placePixel}=require('./place');
const {Chess}=require('chess.js');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const receipt='12345678-1234-4234-8234-123456789012';
const input={x:4,y:5,color:'#BE0039',receipt};
function fixture({balance=3,prior=null,color=null,owned=true,failInsert=false}={}){
 const calls=[];let debits=0;
 return {calls,get debits(){return debits;},async query(sql,args=[]){calls.push([sql,args]);
  if(sql.startsWith('SELECT balance'))return {rows:[{balance}]};
  if(sql.startsWith('SELECT x,y,color'))return {rows:prior?[prior]:[]};
  if(sql.startsWith('SELECT 1 FROM user_inventory'))return {rows:owned?[{ok:1}]:[]};
  if(sql.startsWith('SELECT color'))return {rows:color?[{color}]:[]};
  if(sql.startsWith('UPDATE players')){debits++;return {rows:[{balance:balance-1}]};}
  if(failInsert&&sql.startsWith('INSERT INTO place_pixels'))throw new Error('database failure');
  return {rows:[]};
 }};
}
test('Place validates coordinates, receipts, and colors before opening a transaction',()=>{
 for(const bad of [{...input,x:-1},{...input,y:96},{...input,x:1.5},{...input,receipt:'bad'},{...input,color:'url(evil)'}])assert.throws(()=>validate(bad));
 assert.equal(validate({...input,color:'#be0039'}).color,'#BE0039');
});
test('Place atomically debits one coin, stores the pixel and receipt, and records the ledger',async()=>{
 const db=fixture();const result=await placePixel(db,'player',input,new Map());assert.equal(result.new_balance,2);assert.equal(db.debits,1);
 assert.equal(db.calls[0][0],'BEGIN');assert.equal(db.calls.at(-1)[0],'COMMIT');
 assert.ok(db.calls.some(([sql])=>sql.includes('FOR UPDATE')));assert.ok(db.calls.some(([sql])=>sql.includes('pg_advisory_xact_lock')));
 assert.ok(db.calls.some(([sql])=>sql.startsWith('INSERT INTO transactions')));
});
test('Place replay returns current balance without debiting, and rejects altered receipt payloads',async()=>{
 const db=fixture({prior:input});assert.equal((await placePixel(db,'p',input,new Map())).replayed,true);assert.equal(db.debits,0);
 await assert.rejects(placePixel(fixture({prior:{...input,x:8}}),'p',input,new Map()),{status:409});
});
test('Place refuses insufficient funds and same-color pixels without debit',async()=>{
 for(const db of [fixture({balance:.999}),fixture({color:input.color})]){await assert.rejects(placePixel(db,'p',input,new Map()),{status:409});assert.equal(db.debits,0);assert.equal(db.calls.at(-1)[0],'ROLLBACK');}
});
test('Place validates custom colors against an owned usable shop felt',async()=>{
 const catalog=new Map([['felt',{id:'felt',type:'felt',felt:'#123456'}]]),custom={...input,color:'#123456',item_id:'felt'};
 await assert.rejects(placePixel(fixture({owned:false}),'p',custom,catalog),{status:403});
 await assert.rejects(placePixel(fixture(),'p',{...custom,item_id:'missing'},catalog),{status:403});
 assert.equal((await placePixel(fixture(),'p',custom,catalog)).price,1);
});
test('Place rolls back a debit if the pixel write fails',async()=>{
 const db=fixture({failInsert:true});await assert.rejects(placePixel(db,'p',input,new Map()),/database failure/);assert.equal(db.calls.at(-1)[0],'ROLLBACK');assert.ok(!db.calls.some(([sql])=>sql==='COMMIT'));
});
test('World Place isolates adult pixels, erases to transparency, and binds receipts to canvas',async()=>{
 const erase={...input,color:'transparent'};
 const db=fixture({color:'#FFFFFF'});
 assert.equal((await placePixel(db,'p',erase,new Map(),true,'adult')).new_balance,2);
 assert.ok(db.calls.some(([sql,args])=>sql.startsWith('DELETE FROM place_world_adult_pixels')&&args[0]===4));
 assert.ok(db.calls.some(([sql,args])=>sql.includes('hashtextextended')&&args[0]==='place-world:adult:4:5'));
 assert.ok(db.calls.some(([sql,args])=>sql.startsWith('INSERT INTO place_world_adult_receipts')&&args[2]===4&&args[4]==='transparent'));
 await assert.rejects(placePixel(fixture({prior:{...erase,x:7,color:'transparent'}}),'p',erase,new Map(),true,'adult'),{status:409});
 await assert.rejects(placePixel(fixture(),'p',erase,new Map(),true,'wrong'),{status:400});
 const empty=fixture();await assert.rejects(placePixel(empty,'p',erase,new Map(),true,'main'),{status:409});assert.equal(empty.debits,0);
});
test('Chess rules cover checkmate, castling, en passant, promotion and stalemate',()=>{
 const game=new Chess();for(const move of ['f3','e5','g4','Qh4#'])game.move(move);assert.ok(game.isCheckmate());
 game.load('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');assert.ok(game.moves().includes('O-O'));game.move('O-O');assert.equal(game.get('f1').type,'r');
 game.load('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1');game.move('exd6');assert.equal(game.get('d5'),undefined);
 game.load('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');game.move({from:'a7',to:'a8',promotion:'n'});assert.equal(game.get('a8').type,'n');
 game.load('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');assert.ok(game.isStalemate());
});
test('New game frames are same-origin allowed and paid Place routes remain authenticated',()=>{
 const server=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
 const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
 assert.match(server,/app\.post\('\/api\/place\/pixel', requireUser/);
 assert.match(server,/app\.get\('\/api\/place\/palette', requireUser/);
 assert.match(server,/frame-src 'self'/);assert.match(html,/frame-src 'self'/);
 for(const game of ['chess','feed','place'])assert.match(html,new RegExp('data-arcade-lab="'+game+'"'));
});
test('Adult Place routes require fresh adult proof and never share main canvas reads',()=>{
 const server=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
 const migration=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20260920145250_place_canvas_maps.sql'),'utf8');
 assert.match(server,/if\(canvas==='adult'\)\{[\s\S]*requireAdultAccess\(req,res,next\)/);
 assert.match(server,/app\.get\('\/api\/place\/world',placeWorldCanvas/);
 assert.match(server,/app\.get\('\/api\/place\/world\/pixel',placeWorldCanvas/);
 assert.match(server,/app\.post\('\/api\/place\/world\/batch',requireUser,placeWorldCanvas/);
 assert.match(server,/app\.post\('\/api\/place\/world\/pixel',requireUser,placeWorldCanvas/);
 assert.match(server,/place_world_adult_pixels/);
 assert.match(migration,/CREATE TABLE IF NOT EXISTS public\.place_world_adult_pixels/);
 assert.match(migration,/PRIMARY KEY \(x,y\)/);
 assert.match(migration,/REVOKE ALL ON public\.place_world_adult_pixels, public\.place_world_adult_receipts/);
});
test('World canvas guard sends adult reads and writes through age proof',()=>{
 const server=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
 const source=server.match(/function placeWorldCanvas\(req,res,next\)\{[\s\S]*?\n\}/)?.[0];
 assert.ok(source);
 const calls=[];
 const guard=vm.runInNewContext(`(${source})`,{
   setNoStore:()=>calls.push('no-store'),
   requireUser:(req,res,next)=>{calls.push('user');req.steamId='verified';next();},
   requireAdultAccess:(req,res,next)=>{calls.push('adult');next();}
 });
 const res={status(){return this;},json(){return this;}};
 guard({method:'GET',query:{canvas:'main'}},res,()=>calls.push('next'));
 assert.deepEqual(calls,['next']);calls.length=0;
 guard({method:'GET',query:{canvas:'adult'}},res,()=>calls.push('next'));
 assert.deepEqual(calls,['no-store','user','adult','next']);calls.length=0;
 guard({method:'POST',body:{canvas:'adult'},steamId:'verified'},res,()=>calls.push('next'));
 assert.deepEqual(calls,['no-store','adult','next']);
});
test('Adult canvas artwork is cleared when access or iframe context ends',()=>{
 const ui=fs.readFileSync(path.join(__dirname,'arcade-lab/place.js'),'utf8');
 assert.match(ui,/canvas === "adult" && \(e\.status === 401 \|\| e\.status === 403\)/);
 assert.match(ui,/if \(oldToken !== context\.token\) \{[\s\S]*?if \(canvas === "adult"\) \{/);
 assert.match(ui,/if \(!context\.active\) \{[\s\S]*?if \(canvas === "adult"\) \{ pixels = \[\]; layer\.redraw\(\); \}/);
});
