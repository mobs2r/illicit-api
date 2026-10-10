const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' })});
 try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>localStorage.setItem('crabcoin_token','qa-fixture'));
  await page.route('https://**/*',route=>{
   const p=new URL(route.request().url()).pathname;
   if(p==='/api/me')return route.fulfill({json:{steamId:'fixture',uid:42,username:'Trail Player',balance:120}});
   if(p==='/api/settings')return route.fulfill({json:{settings:{}}});
   if(p==='/api/inventory')return route.fulfill({json:{inventory:[{item_id:'nonbinaryTrail',quantity:1,status:'active'}],loadout:{trail_item_id:'nonbinaryTrail'}}});
   if(p==='/api/inventory/overview')return route.fulfill({json:{}});
   if(p==='/api/auth/config')return route.fulfill({json:{providers:{steam:{enabled:true}}}});
   if(route.request().resourceType()==='image')return route.continue();
   return route.abort();
  });
  await page.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href);
  await page.waitForTimeout(1000);
  await page.locator('#tabNavigation').click();
  for(const mode of ['pachinko','crash']) {
   const trail=page.locator(`.preview-${mode} .home-trail-render`).first();
   await trail.waitFor({state:'attached'});
   assert.equal(await trail.getAttribute('data-trail'),'nonbinaryTrail');
   assert.ok((await trail.getAttribute('src')).startsWith('data:image/png;base64,'));
   assert.ok(await trail.evaluate(el=>el.complete&&el.naturalWidth===560));
  }
  await page.getByRole('button',{name:'Change your avatar',exact:true}).click();
  assert.ok(await page.locator('#avatarSource').isVisible());
  await page.locator('#closeSettings').click();
  await page.locator('#tabGames').click();await page.locator('[data-mini-tab="poolPanel"]').click();
  await page.locator('#poolBreak').click();
  await page.waitForFunction(()=>document.querySelectorAll('#poolTable [data-pool-ball]').length===16);
  await page.waitForFunction(()=>!document.querySelector('#poolTable .pool-rack-anim'));
  assert.equal(await page.locator('#poolTable [data-pool-ball]').count(),16);
  const cue=page.locator('#poolTable [data-pool-ball="cue"]');
  const before=await cue.boundingBox(),table=await page.locator('#poolTable').boundingBox();
  await page.mouse.move(before.x+before.width/2,before.y+before.height/2);await page.mouse.down();
  await page.mouse.move(before.x-table.width*.09,before.y+before.height/2,{steps:12});await page.mouse.up();
  await page.waitForTimeout(350);
  const after=await cue.boundingBox();assert.ok(after&&Math.abs(after.x-before.x)>4,'cue ball moves after a pull-back shot');
  await page.waitForTimeout(3000);
  assert.equal(await page.locator('#poolTable .pool-pocket').count(),6);
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'pool-redux.png')});
  await page.locator('#poolQuitMatch').click();
  assert.deepEqual(errors,[]);
  console.log('PASS: equipped canvas trail previews, avatar-settings focus, playable Pool rack/shot, six pockets, zero runtime errors');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
