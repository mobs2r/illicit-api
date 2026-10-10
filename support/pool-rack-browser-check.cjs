const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {pathToFileURL}=require('node:url');
const path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' })});
 const errors=[];
 try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>localStorage.setItem('crabcoin_token','qa-fixture'));
  await page.route('https://**/*',route=>{
   const p=new URL(route.request().url()).pathname;
   if(p==='/api/auth/config')return route.fulfill({json:{providers:{}}});
   if(p==='/api/me')return route.fulfill({json:{steamId:'fixture',uid:42,username:'Pool QA',balance:120}});
   if(p.startsWith('/api/'))return route.fulfill({json:{messages:[],inventory:[],items:[],settings:{},emotes:[]}});
   return route.abort();
  });
  await page.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href);
  await page.waitForTimeout(700);
  await page.locator('#tabGames').click();await page.locator('[data-mini-tab="poolPanel"]').click();
  const table=page.locator('#poolTable');
  const snapshot=()=>table.evaluate(el=>({table:el.getBoundingClientRect().toJSON(),balls:[...el.querySelectorAll('[data-pool-ball]')].map(b=>({id:b.dataset.poolBall,rect:b.getBoundingClientRect().toJSON()}))}));
  for(const mode of [8,9]){
   await page.locator(mode===8?'#poolEightMode':'#poolNineMode').click();
   await page.locator('#poolBreak').click();
   await page.waitForTimeout(360);
   const during=await snapshot();
   assert.equal(during.balls.length,mode===8?16:10);
   assert.equal(await table.locator('.pool-rack-anim').count(),1);
   if(process.env.QA_SCREENSHOTS)await table.screenshot({path:path.join(process.env.QA_SCREENSHOTS,`pool-rack-${mode}-during.png`)});
   await page.waitForTimeout(1000);
   const after=await snapshot();
   for(let i=0;i<during.balls.length;i++)for(const key of ['x','y','width','height'])assert.ok(Math.abs(during.balls[i].rect[key]-after.balls[i].rect[key])<.1,'balls must not jump on rack removal');
   if(process.env.QA_SCREENSHOTS)await table.screenshot({path:path.join(process.env.QA_SCREENSHOTS,`pool-rack-${mode}-set.png`)});
  }
  await page.locator('#poolEightMode').click();await page.locator('#poolBreak').click();
  await page.locator('#poolQuitMatch').click();await page.waitForTimeout(1350);
  assert.equal(await table.locator('[data-pool-ball]').count(),0);
  assert.equal(await table.locator('.pool-rack-anim').count(),0);
  assert.doesNotMatch(await page.locator('#poolStatus').textContent(),/Rack set|30s/);
  for(const viewport of [{width:1920,height:1080},{width:1024,height:768},{width:390,height:844}]){
   await page.setViewportSize(viewport);
   await page.locator('#poolBreak').click();await page.waitForTimeout(1300);
   const state=await snapshot();
   assert.ok(Math.abs(state.table.width/state.table.height-2)<.01,'2:1 table');
   assert.ok(state.table.x>=-1&&state.table.right<=viewport.width+1,'table stays in viewport');
   for(const b of state.balls){assert.ok(Math.abs(b.rect.width-b.rect.height)<.2);assert.ok(Math.abs(b.rect.width/state.table.width-.032)<.001);}
   const objectBalls=state.balls.filter(b=>b.id!=='cue');
   const distances=objectBalls.slice(1).map(b=>Math.hypot(b.rect.x-objectBalls[0].rect.x,b.rect.y-objectBalls[0].rect.y));
   assert.ok(Math.abs(Math.min(...distances)-objectBalls[0].rect.width)<.2,'visible rack neighbors touch');
   if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,`pool-layout-${viewport.width}.png`)});
  }
  await page.setViewportSize({width:1440,height:1000});
  await page.locator('#chatToggleBtn').click();await page.waitForTimeout(300);
  const opened=await snapshot();assert.ok(Math.abs(opened.table.width/opened.table.height-2)<.01);
  const panel=await page.locator('#poolPanel').boundingBox(),controls=await page.locator('#poolPanel .pool-controls').boundingBox();
  assert.ok(opened.table.bottom<=controls.y+1,'chat must not clip the table or overlap its controls');
  assert.ok(controls.y+controls.height<=panel.y+panel.height+1,'all Pool controls stay accessible with chat open');
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'pool-chat-open.png')});
  await page.locator('#poolQuitMatch').click();
  await page.emulateMedia({reducedMotion:'reduce'});await page.locator('#poolBreak').click();await page.waitForTimeout(100);
  assert.equal(await table.locator('.pool-rack-anim').count(),0);
  assert.equal(await table.locator('[data-pool-ball]').count(),16);
  assert.deepEqual(errors,[]);
  console.log('PASS: 8/9 racks, no animation jump, cancellation, tangent artwork, desktop/mobile/chat layout, reduced motion');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
