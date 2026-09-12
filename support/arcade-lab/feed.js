import {root,context,notice} from './app.js';
export function mount(){
 root.innerHTML='<header><div><h1>Feed</h1><small>Free solo arena · Shop cosmetics · No wagers</small></div><div class="controls"><button id="feedSplit">Split · Space</button><button id="feedEject">Eject · W</button><button id="feedPause">Pause</button></div></header><div class="arena"><canvas id="feedCanvas" tabindex="0" aria-label="Feed arena. Move with pointer or arrow keys; Space splits; W ejects mass."></canvas><div class="arena-hud"><strong id="feedMass">0</strong> mass <span id="feedRank"></span></div><div class="overlay" id="feedOverlay"><h2>Small start. Big appetite.</h2><p>Eat pellets. Avoid larger cells.<br>Split to chase. Survive to grow.</p><button class="primary" id="feedStart">Enter free arena</button></div></div><div class="feed-help"><span>Pointer / arrows: move · Space: split · W: eject</span><span>Split cells merge after 12 seconds. No coins are spent or earned.</span></div>';
 const canvas=document.getElementById('feedCanvas'),ctx=canvas.getContext('2d'),overlay=document.getElementById('feedOverlay');
 const WORLD=2000,rand=n=>Math.random()*n,radius=mass=>Math.sqrt(mass)*3.2;
 let cells=[],food=[],viruses=[],running=false,paused=false,last=0,time=0,frame=0,pointer={x:0,y:0},camera={x:1000,y:1000,zoom:1},view={w:800,h:500},keys=new Set(),skin=new Image(),skinURL='',best=0;
 const colors=['#61c3cd','#e6b663','#d680a1','#91b972','#958bd0','#cd7964'];
 function cell(owner,x,y,mass){return {owner,x,y,mass,vx:0,vy:0,mergeAt:0,trail:[],color:colors[owner%colors.length]||'#ef9075'};}
 function resize(){const rect=canvas.getBoundingClientRect(),dpr=Math.min(2,devicePixelRatio||1);view={w:rect.width,h:rect.height};canvas.width=Math.round(rect.width*dpr);canvas.height=Math.round(rect.height*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);}
 new ResizeObserver(resize).observe(canvas);
 function start(){cells=[cell(0,1000,1000,24)];for(let i=1;i<=18;i++)cells.push(cell(i,rand(WORLD),rand(WORLD),22+rand(90)));food=Array.from({length:500},()=>({x:rand(WORLD),y:rand(WORLD),mass:1}));viruses=Array.from({length:12},()=>({x:100+rand(1800),y:100+rand(1800)}));time=0;running=true;paused=false;last=0;overlay.hidden=true;document.getElementById('feedPause').textContent='Pause';notice('');canvas.focus();wake();}
 function direction(){const dx=(keys.has('ArrowRight')?1:0)-(keys.has('ArrowLeft')?1:0),dy=(keys.has('ArrowDown')?1:0)-(keys.has('ArrowUp')?1:0);return dx||dy?{x:dx*100,y:dy*100}:pointer;}
 function split(force=false){const owned=cells.filter(c=>c.owner===0),dir=direction(),length=Math.hypot(dir.x,dir.y)||1;for(const c of owned){if(cells.filter(v=>v.owner===0).length>=8)break;if(c.mass<36)continue;c.mass/=2;const n=cell(0,c.x,c.y,c.mass),angle=force?rand(Math.PI*2):Math.atan2(dir.y/length,dir.x/length);n.x+=Math.cos(angle)*radius(c.mass);n.y+=Math.sin(angle)*radius(c.mass);n.vx=Math.cos(angle)*520;n.vy=Math.sin(angle)*520;n.mergeAt=c.mergeAt=time+12;cells.push(n);}}
 function eject(){const dir=direction(),length=Math.hypot(dir.x,dir.y)||1;for(const c of cells.filter(c=>c.owner===0)){if(c.mass<=20)continue;c.mass-=3;food.push({x:c.x+dir.x/length*(radius(c.mass)+20),y:c.y+dir.y/length*(radius(c.mass)+20),mass:2,ready:time+1});}if(food.length>900)food.splice(0,food.length-900);}
 function update(dt){time+=dt;const owned=cells.filter(c=>c.owner===0);if(!owned.length){running=false;overlay.hidden=false;overlay.querySelector('h2').textContent='Eaten — another round?';overlay.querySelector('p').textContent='Best mass this visit: '+best;return;}
  const mass=owned.reduce((s,c)=>s+c.mass,0);best=Math.max(best,Math.floor(mass));camera.x=owned.reduce((s,c)=>s+c.x*c.mass,0)/mass;camera.y=owned.reduce((s,c)=>s+c.y*c.mass,0)/mass;camera.zoom=Math.max(.28,Math.min(1.25,140/Math.sqrt(mass+180)));
  for(const c of cells){let target;
   if(c.owner===0){const d=direction();target={x:camera.x+d.x/camera.zoom,y:camera.y+d.y/camera.zoom};}
   else {const threats=cells.filter(o=>o.owner!==c.owner&&o.mass>c.mass*1.25&&Math.hypot(c.x-o.x,c.y-o.y)<260).sort((a,b)=>Math.hypot(c.x-a.x,c.y-a.y)-Math.hypot(c.x-b.x,c.y-b.y));
    if(threats.length)target={x:c.x+(c.x-threats[0].x)*5,y:c.y+(c.y-threats[0].y)*5};else {const prey=cells.find(o=>o.owner!==c.owner&&c.mass>o.mass*1.3&&Math.hypot(c.x-o.x,c.y-o.y)<250);target=prey||food.reduce((best,p)=>!best||Math.hypot(c.x-p.x,c.y-p.y)<Math.hypot(c.x-best.x,c.y-best.y)?p:best,null)||{x:1000,y:1000};}}
   const dx=target.x-c.x,dy=target.y-c.y,len=Math.hypot(dx,dy)||1,speed=170/Math.pow(c.mass/24,.18)*Math.min(1,len/30);
   c.x+=((dx/len)*speed+c.vx)*dt;c.y+=((dy/len)*speed+c.vy)*dt;c.vx*=Math.exp(-4*dt);c.vy*=Math.exp(-4*dt);
   const r=radius(c.mass);c.x=Math.max(r,Math.min(WORLD-r,c.x));c.y=Math.max(r,Math.min(WORLD-r,c.y));c.mass=Math.max(16,c.mass-dt*c.mass*.0015);
   if(c.owner===0){c.trail.unshift({x:c.x,y:c.y});c.trail.length=Math.min(18,c.trail.length);}
   for(let i=food.length-1;i>=0;i--){const p=food[i];if((p.ready||0)<=time&&Math.hypot(c.x-p.x,c.y-p.y)<r){c.mass+=p.mass;food.splice(i,1);}}
  }
  for(let i=0;i<cells.length;i++)for(let j=cells.length-1;j>i;j--){const a=cells[i],b=cells[j],distance=Math.hypot(a.x-b.x,a.y-b.y),ra=radius(a.mass),rb=radius(b.mass);
   if(a.owner===b.owner){if(time>=Math.max(a.mergeAt,b.mergeAt)&&distance<Math.max(ra,rb)){a.mass+=b.mass;cells.splice(j,1);}else if(distance<ra+rb&&distance>0){const push=(ra+rb-distance)*.2,dx=(b.x-a.x)/distance,dy=(b.y-a.y)/distance;a.x-=dx*push;a.y-=dy*push;b.x+=dx*push;b.y+=dy*push;}continue;}
   const big=a.mass>b.mass?a:b,small=big===a?b:a;if(big.mass>small.mass*1.25&&distance<radius(big.mass)-radius(small.mass)*.35){big.mass+=small.mass*.9;cells.splice(cells.indexOf(small),1);if(small===a){i--;break;}}
  }
  for(const c of cells.filter(c=>c.owner===0)){if(c.mass>110&&viruses.some(v=>Math.hypot(c.x-v.x,c.y-v.y)<radius(c.mass))&&time>c.mergeAt){split(true);break;}}
  while(food.length<500)food.push({x:rand(WORLD),y:rand(WORLD),mass:1});
  for(let owner=1;owner<=18;owner++)if(!cells.some(c=>c.owner===owner))cells.push(cell(owner,rand(WORLD),rand(WORLD),22+rand(35)));
  document.getElementById('feedMass').textContent=Math.floor(mass);const totals=Array.from({length:19},(_,owner)=>cells.filter(c=>c.owner===owner).reduce((s,c)=>s+c.mass,0));document.getElementById('feedRank').textContent=' · Rank '+(totals.filter(m=>m>mass).length+1)+'/19';
 }
 function draw(){ctx.clearRect(0,0,view.w,view.h);ctx.fillStyle=context.light?'#dce8df':'#0e181b';ctx.fillRect(0,0,view.w,view.h);ctx.save();ctx.translate(view.w/2,view.h/2);ctx.scale(camera.zoom,camera.zoom);ctx.translate(-camera.x,-camera.y);ctx.strokeStyle=context.light?'#c5d5cc':'#203135';ctx.lineWidth=1/camera.zoom;ctx.beginPath();for(let n=0;n<=WORLD;n+=80){ctx.moveTo(n,0);ctx.lineTo(n,WORLD);ctx.moveTo(0,n);ctx.lineTo(WORLD,n);}ctx.stroke();ctx.strokeStyle='#71867c';ctx.lineWidth=5;ctx.strokeRect(0,0,WORLD,WORLD);
  for(const p of food){ctx.fillStyle=colors[Math.floor(p.x)%colors.length];ctx.beginPath();ctx.arc(p.x,p.y,p.mass===1?3:5,0,Math.PI*2);ctx.fill();}
  for(const v of viruses){ctx.fillStyle='#489548';ctx.beginPath();for(let i=0;i<32;i++){const a=i*Math.PI/16,r=i%2?24:31;ctx.lineTo(v.x+Math.cos(a)*r,v.y+Math.sin(a)*r);}ctx.closePath();ctx.fill();}
  for(const c of [...cells].sort((a,b)=>a.mass-b.mass)){const r=radius(c.mass);if(c.owner===0&&context.trail.length){c.trail.forEach((p,i)=>{ctx.globalAlpha=(1-i/c.trail.length)*.2;ctx.fillStyle=context.trail[i%context.trail.length];ctx.beginPath();ctx.arc(p.x,p.y,r*(1-i/c.trail.length),0,Math.PI*2);ctx.fill();});ctx.globalAlpha=1;}
   ctx.save();ctx.beginPath();ctx.arc(c.x,c.y,r,0,Math.PI*2);ctx.fillStyle=c.owner===0?'#dc856c':c.color;ctx.fill();ctx.clip();if(c.owner===0&&skin.complete&&skin.naturalWidth)ctx.drawImage(skin,c.x-r,c.y-r,r*2,r*2);ctx.restore();ctx.lineWidth=2;ctx.strokeStyle='#ffffff88';ctx.beginPath();ctx.arc(c.x,c.y,r,0,Math.PI*2);ctx.stroke();ctx.fillStyle='#fff';ctx.textAlign='center';ctx.font=Math.max(10,r*.35)+'px system-ui';ctx.fillText(c.owner===0?'You':'Cell '+c.owner,c.x,c.y+4);
  }ctx.restore();
 }
 function loop(now){frame=0;if(!running||paused||!context.active||document.hidden){last=0;return;}const dt=last?Math.min(.04,(now-last)/1000):0;last=now;update(dt);draw();if(running)frame=requestAnimationFrame(loop);}
 function wake(){if(running&&!paused&&context.active&&!document.hidden&&!frame)frame=requestAnimationFrame(loop);}
 function sync(){if(context.ball!==skinURL){skinURL=context.ball;if(skinURL)skin.src=skinURL;else skin=new Image();}wake();}
 canvas.addEventListener('pointermove',e=>{const r=canvas.getBoundingClientRect();pointer={x:e.clientX-r.left-r.width/2,y:e.clientY-r.top-r.height/2};});canvas.addEventListener('pointerdown',e=>{canvas.focus();canvas.setPointerCapture(e.pointerId);});
 canvas.addEventListener('keydown',e=>{if(e.key.startsWith('Arrow')||e.code==='Space')e.preventDefault();if(!running||paused||!context.active)return;if(e.key.startsWith('Arrow'))keys.add(e.key);if(e.code==='Space'&&!e.repeat)split();if(e.key.toLowerCase()==='w'&&!e.repeat)eject();});canvas.addEventListener('keyup',e=>keys.delete(e.key));canvas.addEventListener('blur',()=>keys.clear());
 document.getElementById('feedStart').onclick=start;document.getElementById('feedSplit').onclick=()=>{if(running&&!paused)split();};document.getElementById('feedEject').onclick=()=>{if(running&&!paused)eject();};document.getElementById('feedPause').onclick=()=>{paused=!paused;document.getElementById('feedPause').textContent=paused?'Resume':'Pause';last=0;wake();};window.addEventListener('arcadecontext',sync);document.addEventListener('visibilitychange',wake);sync();resize();draw();
}
