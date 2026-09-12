'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
function helper(name, context){
 const start=html.indexOf('    function '+name+'('),end=html.indexOf('\n    function ',start+1);
 assert.ok(start>=0&&end>start);
 return vm.runInNewContext(html.slice(start,end)+';'+name,context);
}
test('Pool simulates the same number of ticks at 60, 120 and 144 Hz',()=>{
 const results=[60,120,144].map(hz=>{
  let callback,ticks=0;
  const context={poolAnim:null,performance:{now:()=>0},poolMoving:()=>true,advancePoolPhysics:()=>{ticks++;return true;},poolNeedsTableRebuild:false,updatePoolTablePositions(){},requestAnimationFrame:fn=>{callback=fn;return 1;}};
  helper('runPoolPhysics',context)();
  for(let frame=1;frame<=hz*3;frame++)callback(frame*1000/hz);
  return ticks;
 });
 assert.ok(Math.max(...results)-Math.min(...results)<=1,JSON.stringify(results));
 assert.ok(results.every(n=>n>=180&&n<=181));
});
test('Pool caps background-tab catchup and settles exactly once',()=>{
 let callback,ticks=0,ends=0;
 const context={poolAnim:null,performance:{now:()=>0},poolMoving:()=>true,advancePoolPhysics:()=>{ticks++;return ticks<10;},poolNeedsTableRebuild:false,updatePoolTablePositions(){},renderPoolTable(){},endPoolShot(){ends++;},fadePoolTrailsToClear(){},requestAnimationFrame:fn=>{callback=fn;return 1;}};
 helper('runPoolPhysics',context)();callback(60000);
 assert.ok(ticks<=7);assert.equal(ends,0);
 callback(60100);assert.equal(ends,1);assert.equal(context.poolAnim,null);
});
test('Pool speed caps preserve aim and give vertical shots the same speed as horizontal shots',()=>{
 const cap=helper('capPoolVelocity',{POOL_TABLE_ASPECT:2});
 const vertical={vx:0,vy:20},horizontal={vx:10,vy:0},diagonal={vx:10,vy:20};
 for(const ball of [vertical,horizontal,diagonal]) {cap(ball);assert.ok(Math.abs(Math.hypot(ball.vx,ball.vy/2)-6.6)<1e-10);}
 assert.ok(Math.abs(diagonal.vy/diagonal.vx-2)<1e-10);
 const broken={vx:NaN,vy:Infinity};cap(broken);assert.deepEqual(broken,{vx:0,vy:0});
});
test('Pocket drag is independent of collision substep count',()=>{
 const context={nearestPoolPocket:()=>({dx:0,dy:0,dist:1}),POOL_TABLE_ASPECT:2,POOL_POCKET_MOUTH_RADIUS:4.6,POOL_POCKET_SINK_RADIUS:2.4};
 const gravity=helper('applyPocketGravity',context);
 const a={vx:1,vy:2},b={...a};gravity(a);
 for(let i=0;i<7;i++)gravity(b,1/7);
 assert.ok(Math.abs(a.vx-b.vx)<1e-10);assert.ok(Math.abs(a.vy-b.vy)<1e-10);
});
test('A ball entering a pocket is captured before it reflects off a rail',()=>{
 const ball={id:'cue',x:5.4,y:11.8,vx:-1,vy:-1};let captured;
 const context={poolBallsState:[ball],POOL_TABLE_ASPECT:2,POOL_BOUNDS:{minX:5.4,maxX:94.6,minY:11.8,maxY:88.2},POOL_RESTITUTION:.84,POOL_FRICTION:.962,POOL_ROLLING_RESISTANCE:.026,poolFirstHit:null,poolObjectRailContacts:new Set(),applyPocketGravity(){},pocketForBall:()=>true,pocketBall:b=>{captured={...b};context.poolBallsState=[];},resolvePoolBallCollisions(){},recordPoolTrailPoint(){}};
 assert.equal(helper('advancePoolPhysics',context)(),false);
 assert.ok(captured.vx<0&&captured.vy<0);
});
test('Preview trails use game renderers, cache by loadout/theme, and omit unequipped trails',()=>{
 let id='prideTrail',light=false;const calls=[];
 const context={homeTrailPreviewCache:new Map(),getEquippedTrailId:()=>id,getEquippedTrailName:()=>id==='none'?'none':'pride',drawCrashTickerLine:(_ctx,_a,_b,name)=>calls.push(['crash',name]),drawPachinkoTrail:(_ctx,ball,name)=>calls.push(['pachinko',name,ball.trail.length]),document:{querySelector:()=>({getAttribute:()=>light?'light':'dark'}),createElement:()=>({getContext:()=>({scale(){}}),toDataURL:()=> 'data:image/png;base64,fixture'})}};
 const preview=helper('homeTrailPreview',context);
 assert.match(preview('crash'),/data-trail="prideTrail"/);preview('crash');assert.equal(calls.length,1);
 preview('pachinko');assert.equal(calls[1][0],'pachinko');assert.ok(calls[1][2]>10);
 light=true;preview('crash');assert.equal(calls.length,3);
 id='none';assert.equal(preview('crash'),'');assert.equal(calls.length,3);
});
