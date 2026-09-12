const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {spawn}=require('node:child_process');const path=require('node:path');const assert=require('node:assert/strict');
(async()=>{
 const base='http://127.0.0.1:'+(33000+process.pid%1000),root=path.resolve(__dirname,'..');
 const child=spawn(process.execPath,['server.js'],{cwd:root,windowsHide:true,env:{...process.env,NODE_ENV:'development',PORT:new URL(base).port,API_BASE_URL:base,FRONTEND_URL:base,DATABASE_URL:'postgresql://invalid:invalid@127.0.0.1:1/invalid',SUPABASE_DB_URL:''},stdio:'ignore'});
 let browser;
 try {
  for(let i=0;i<60;i++){try{await fetch(base);break;}catch{await new Promise(r=>setTimeout(r,100));}}
  // The app rejects requests at readiness (503) before auth (401) when the test DB is unavailable.
  assert.ok([401,503].includes((await fetch(base+'/api/place/pixel',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status));
  assert.ok([401,503].includes((await fetch(base+'/api/place/palette')).status));
  assert.equal((await fetch(base+'/arcade-assets/not-allowed.js')).status,404);
  assert.equal((await fetch(base+'/arcade-lab/not-a-game')).status,404);
  browser=await chromium.launch({headless:true,channel:'msedge'});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error('Browser error:',e.message);});
  page.on('console',msg=>{if(msg.type()==='error'&&process.env.QA_VERBOSE)console.error('Browser console:',msg.text());});
  await page.addInitScript(()=>localStorage.setItem('crabcoin_token','qa-fixture'));
  let coins=120,writes=0,charges=0,lastReceipt=null,pixels=[];
  await page.route('**/api/**',route=>{
   const p=new URL(route.request().url()).pathname;
   const send=json=>route.fulfill({json});
   if(p==='/api/me')return send({steamId:'fixture',uid:42,username:'Arcade Player',balance:coins});
   if(p==='/api/settings')return send({settings:{}});
   if(p==='/api/auth/config')return send({providers:{steam:{enabled:true}}});
   if(p==='/api/inventory')return send({inventory:[],loadout:{}});
   if(p==='/api/inventory/overview')return send({});
   if(p==='/api/place')return send({size:96,price:1,palette:['#FFFFFF','#000000','#BE0039'],pixels});
   if(p==='/api/place/palette')return send({colors:[{item_id:'testFelt',name:'Fixture felt',color:'#123456'}]});
   if(p==='/api/place/pixel'){
    assert.equal(route.request().headers().authorization,'Bearer qa-fixture');const body=route.request().postDataJSON();writes++;
    if(lastReceipt){assert.equal(body.receipt,lastReceipt);return send({replayed:true,new_balance:coins,price:1});}
    lastReceipt=body.receipt;coins--;charges++;pixels=[{x:body.x,y:body.y,color:body.color}];return route.abort();
   }
   return route.abort();
  });
  await page.goto(base);await page.locator('#tabGames').click();
  await page.locator('[data-mini-tab="chessPanel"]').click();const chess=page.frameLocator('[data-arcade-lab="chess"]');
  await chess.locator('.square').first().waitFor();assert.equal(await chess.locator('.square').count(),64);
  await chess.locator('#opponent').selectOption('local');
  for(const [from,to] of [['f2','f3'],['e7','e5'],['g2','g4'],['d8','h4']]){await chess.locator(`[data-square="${from}"]`).click();await chess.locator(`[data-square="${to}"]`).click();}
  assert.match(await chess.locator('#chessStatus').textContent(),/Black wins by checkmate/);
  await chess.locator('#newGame').click();await chess.locator('#opponent').selectOption('computer');await chess.locator('[data-square="e2"]').click();await chess.locator('[data-square="e4"]').click();
  await chess.locator('#moves').getByText(/e4\s+\S+/).waitFor();assert.match(await chess.locator('#chessStatus').textContent(),/White to move/);
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'chess-game.png')});
  await page.locator('[data-mini-tab="feedPanel"]').click();const feed=page.frameLocator('[data-arcade-lab="feed"]');await feed.locator('#feedStart').click();await page.waitForTimeout(900);
  assert.equal(await feed.locator('#feedOverlay').isVisible(),false);assert.ok(Number(await feed.locator('#feedMass').textContent())>=16);
  await feed.locator('#feedPause').click();assert.equal(await feed.locator('#feedPause').textContent(),'Resume');await feed.locator('#feedPause').click();
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'feed-game.png')});
  await page.locator('[data-mini-tab="placePanel"]').click();let place=page.frameLocator('[data-arcade-lab="place"]');await place.locator('.swatch').first().waitFor();
  await place.locator('#placeCanvas').click();await place.locator('#placeConfirm').click();await place.getByRole('button',{name:'Retry placement · 1 coin',exact:true}).waitFor();
  // Lost-response receipt survives iframe reload, not just a second click.
  await page.locator('[data-arcade-lab="place"]').evaluate(el=>el.contentWindow.location.reload());
  place=page.frameLocator('[data-arcade-lab="place"]');await place.getByRole('button',{name:'Retry placement · 1 coin',exact:true}).click();
  await place.locator('#notice').getByText(/No second charge/).waitFor();assert.equal(writes,2);assert.equal(charges,1);assert.equal(coins,119);
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'place-game.png')});
  await page.setViewportSize({width:390,height:844});await page.locator('#themeToggle').evaluate(el=>el.click());await page.waitForTimeout(1100);
  assert.ok(await place.locator('body').evaluate(el=>el.classList.contains('light')));assert.ok(await place.locator('body').evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await place.locator('#placeConfirm').scrollIntoViewIfNeeded();assert.ok(await place.locator('#placeConfirm').isVisible());
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'place-mobile.png')});
  const guest=await browser.newPage();await guest.goto(base+'/arcade-lab/chess');await guest.locator('.square').first().waitFor();assert.equal(await guest.locator('.square').count(),64);
  await guest.goto(base+'/arcade-lab/feed');await guest.locator('#feedStart').click();assert.equal(await guest.locator('#feedOverlay').isVisible(),false);await guest.close();
  assert.deepEqual(errors,[]);console.log('PASS: Chess checkmate/computer, free guest games, Feed arena, Place lost-response retry across reload, single debit, mobile/light mode, protected endpoints, zero runtime errors');
 }finally{await browser?.close();child.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
