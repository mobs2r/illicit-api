// Headless, deterministic UI QA. All rewards and accounts are mocked.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' })});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],receipts=new Map();
  let balance=100,attempts=0;
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>localStorage.setItem('crabcoin_token','zap-fixture-not-real'));
  await page.route('https://**/*',async route=>{
   const p=new URL(route.request().url()).pathname;
   if(p==='/api/me')return route.fulfill({json:{steamId:'fixture',username:'Test Player',balance,identities:[]}});
   if(p==='/api/settings')return route.fulfill({json:{settings:{}}});
   if(p==='/api/game/zap'){
    attempts++;
    const {receipt}=route.request().postDataJSON();
    const replayed=receipts.has(receipt);
    if(!replayed){const amount=receipts.size===0?1:5;receipts.set(receipt,amount);balance+=amount;}
    // Simulate a committed bonus whose first response is lost.
    if(attempts===3)return route.abort();
    const amount=receipts.get(receipt);
    return route.fulfill({json:{amount,bonus:amount===5,new_balance:balance,replayed}});
   }
   if(route.request().resourceType()==='image')return route.continue();
   return route.abort();
  });
  await page.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href);
  await page.waitForTimeout(800);await page.locator('#tabNavigation').click();
  const zap=page.locator('#welcomeZap'),art=page.locator('#navigationView .omerta-welcome-art');
  assert.equal(await art.locator('.welcome-mark-name span').count(),6);
  assert.equal(await art.locator('.welcome-mark-name').getAttribute('aria-label'),'OMERTA');
  await zap.click();
  await page.waitForFunction(()=>document.getElementById('welcomeZapStatus').textContent==='+1 COIN');
  assert.equal(balance,101);
  assert.equal(await zap.evaluate(el=>getComputedStyle(el).animationName),'none');
  await page.waitForTimeout(300);
  await zap.click();await page.waitForTimeout(80);
  assert.equal(await page.locator('#welcomeZapStatus').textContent(),'+5 COINS · BONUS SPIN');
  assert.equal(await zap.locator('.zap-logo').evaluate(el=>getComputedStyle(el).animationName),'zap-bonus-spin');
  let rates=await art.evaluate(el=>el.getAnimations({subtree:true}).filter(a=>['navigation-orbit','dial-letter-pass'].includes(a.animationName)).map(a=>a.playbackRate));
  assert.equal(rates.length,8);assert.ok(rates.every(rate=>rate===28));
  assert.equal(balance,106);
  if(process.env.QA_SCREENSHOTS)await art.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'zap-dial.png'),animations:'allow'});
  await page.waitForTimeout(1000);
  rates=await art.evaluate(el=>el.getAnimations({subtree:true}).filter(a=>['navigation-orbit','dial-letter-pass'].includes(a.animationName)).map(a=>a.playbackRate));
  assert.ok(rates.every(rate=>rate===1));assert.equal(await zap.getAttribute('class'),'');
  // Scrub both clocks together: letters dim individually as the arc passes.
  const samples=await art.evaluate(el=>{
   const animations=el.getAnimations({subtree:true}).filter(a=>['navigation-orbit','dial-letter-pass'].includes(a.animationName));
   animations.forEach(a=>a.pause());
   const letters=[...el.querySelectorAll('.welcome-mark-name span')];
   const phases=[315,45].flatMap(edge=>letters.map((_,index)=>{
    const angle=(index-2.5)*9, crossing=(edge-angle)/360*48000+300;
    animations.forEach(a=>a.currentTime=crossing);
    return letters.map(l=>Number(getComputedStyle(l).opacity));
   }));
   animations.forEach(a=>a.play());
   return phases;
  });
  samples.forEach((phase,index)=>phase.forEach((opacity,letter)=>{
   const dim=index<6?letter>=index:letter<index%6;
   assert.ok(dim?opacity<.15:opacity>.98,`phase ${index}, letter ${letter}: ${opacity}`);
  }));
  await zap.click();await page.waitForTimeout(150);
  assert.equal(balance,111);assert.equal(await page.locator('#welcomeZapStatus').textContent(),'NOT CONFIRMED · RETRY');
  const retryReceipt=await zap.getAttribute('data-receipt');assert.ok(retryReceipt);
  await zap.click();await page.waitForTimeout(100);
  assert.equal(balance,111);assert.equal(receipts.size,3);assert.equal(attempts,4);
  assert.equal(await zap.getAttribute('data-receipt'),null);
  assert.equal(await page.locator('#welcomeZapStatus').textContent(),'+5 COINS · BONUS SPIN');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForTimeout(1000);await zap.click();await page.waitForTimeout(80);
  assert.equal(await zap.locator('.zap-logo').evaluate(el=>getComputedStyle(el).animationName),'none');
  assert.equal(await art.locator('.welcome-mark-name span').first().evaluate(el=>getComputedStyle(el).animationName),'none');
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>document.getElementById('themeToggle').click());await page.waitForTimeout(500);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.QA_SCREENSHOTS)await art.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'zap-dial-mobile-light.png')});
  assert.deepEqual(errors,[]);
  console.log('PASS: curved per-letter dial, 1/5-coin feedback, temporary 28x speed, lost-response replay, reduced motion, mobile light mode');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
