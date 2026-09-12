'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
function source(name){const start=html.indexOf('    function '+name+'('),end=html.indexOf('\n    function ',start+1);assert.ok(start>=0&&end>start);return html.slice(start,end);}
function rack(mode){
 const names=['POOL_TABLE_ASPECT','POOL_BALL_COLLISION_DIAMETER','POOL_RACK_ROW_DX','POOL_RACK_COL_DY'];
 const constants=names.map(name=>html.match(new RegExp('    const '+name+' = [^;]+;'))[0]).join('\n');
 return vm.runInNewContext(constants+source('poolRackRows')+source('poolRackSlots')+source('poolRackFramePath')+`({slots:poolRackSlots(${mode}),path:poolRackFramePath(${mode}),diameter:POOL_BALL_COLLISION_DIAMETER,aspect:POOL_TABLE_ASPECT})`,{poolMode:mode});
}
for(const mode of [8,9])test(`${mode}-ball rack is tangent, symmetric, nonoverlapping and fits its frame`,()=>{
 const {slots,diameter:d,aspect,path:frame}=rack(mode);
 assert.equal(slots.length,mode===8?15:9);assert.equal(new Set(slots.map(b=>b.num)).size,slots.length);
 assert.equal(slots[0].num,1);
 assert.equal(slots.find(b=>b.num===mode).y,50);
 let contacts=0;
 for(let i=0;i<slots.length;i++)for(let j=i+1;j<slots.length;j++){
  const dist=Math.hypot(slots[i].x-slots[j].x,(slots[i].y-slots[j].y)/aspect);
  assert.ok(dist>=d-1e-9,'no rack overlap');if(Math.abs(dist-d)<1e-9)contacts++;
 }
 assert.equal(contacts,mode===8?30:16);
 const vertices=[...frame.matchAll(/[ML]([\d.-]+) ([\d.-]+)/g)].map(m=>({x:+m[1],y:+m[2]}));
 for(const ball of slots){
  assert.ok(slots.some(other=>Math.abs(other.x-ball.x)<1e-8&&Math.abs(other.y-(100-ball.y))<1e-8));
  const p={x:ball.x,y:ball.y/aspect};
  for(let i=0;i<vertices.length;i++){
   const a=vertices[i],b=vertices[(i+1)%vertices.length];
   const distance=((b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x))/Math.hypot(b.x-a.x,b.y-a.y);
   assert.ok(distance>d/2+.2,`frame must enclose the entire ball ${ball.num}`);
  }
 }
});
test('animation contains only the rack, never a differently sized duplicate set of balls',()=>{
 const render=source('renderPoolRackAnimation');
 assert.doesNotMatch(render,/createElement\('img'\)|pool-rack-ball/);
 assert.match(render,/poolRackFramePath\(\)/);assert.match(render,/poolRackStartedAt/);
 assert.doesNotMatch(source('renderPoolTable'),/if \(poolRackAnimating && ball.id/);
 assert.match(html,/#poolTable \.pool-ball, #poolTable #poolGhostBall \{ width:var\(--pool-ball-size\)/);
});
test('a tight rack rests without drift and transfers a break without creating energy',()=>{
 const {slots,diameter,aspect}=rack(8);
 const balls=slots.map(b=>({...b,id:`ball${b.num}`,num:String(b.num),vx:0,vy:0}));
 const context={poolBallsState:balls,POOL_BALL_COLLISION_DIAMETER:diameter,POOL_TABLE_ASPECT:aspect,
  POOL_BALL_RESTITUTION:.93,POOL_BOUNDS:{minX:5.4,maxX:94.6,minY:11.8,maxY:88.2},poolFirstHit:null,
  performance:{now:()=>0},lastPoolBounceSoundAt:0,playSound(){}};
 const resolve=vm.runInNewContext(source('clampPoolBall')+source('resolvePoolBallCollisions')+';resolvePoolBallCollisions',context);
 const before=balls.map(b=>({...b}));resolve(12);
 balls.forEach((b,i)=>{assert.ok(Math.hypot(b.x-before[i].x,b.y-before[i].y)<1e-8);assert.equal(b.vx,0);});
 balls.unshift({id:'cue',num:'cue',x:balls[0].x-diameter+.01,y:50,vx:5,vy:0});
 resolve(12);
 assert.equal(context.poolFirstHit,'1');
 const energy=balls.reduce((sum,b)=>sum+b.vx*b.vx+(b.vy/aspect)**2,0);
 assert.ok(energy>0&&energy<=25+1e-8);assert.ok(balls.slice(1).some(b=>Math.hypot(b.vx,b.vy)>0));
 assert.ok(balls.every(b=>[b.x,b.y,b.vx,b.vy].every(Number.isFinite)));
});
test('quitting or changing modes cancels rack and physics callbacks before clearing',()=>{
 let stopped=0,canceled=0;
 const context={poolRackAnimTimer:7,poolRackAnimating:true,poolAnim:8,
  clearTimeout:id=>{assert.equal(id,7);stopped++;},cancelAnimationFrame:id=>{assert.equal(id,8);canceled++;},
  cancelPoolAim(){},stopPoolShotClock(){},renderPoolTable(){},setPoolStatus(){}};
 vm.runInNewContext(source('clearPoolTable')+';clearPoolTable()',context);
 assert.equal(stopped,1);assert.equal(canceled,1);assert.equal(context.poolRackAnimating,false);assert.equal(context.poolAnim,null);assert.equal(context.poolBallsState.length,0);
});
