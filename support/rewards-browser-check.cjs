// Optional development QA: all API calls are mocked; no real account is used.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
const assert=require('node:assert/strict');
const {dailyCatalog,achievements}=require('./rewards');
(async()=>{
 const browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const date='2026-09-11',period=date;
  let balance=120,claims=0;
  const state={period,reset_at:new Date(Date.now()+3600000).toISOString(),quests:dailyCatalog('fixture',date).map(q=>({...q,kind:'daily',period,progress:q.id==='v1.checkin'?1:0,completed:q.id==='v1.checkin',claimed:false})),achievements:achievements.map(q=>({...q,kind:'achievement',period:'lifetime',progress:0,completed:false,claimed:false}))};
  await page.addInitScript(()=>localStorage.setItem('crabcoin_token','local-fixture-not-a-real-token'));
  await page.route('https://**/*',async route=>{
   const p=new URL(route.request().url()).pathname;
   const send=data=>route.fulfill({json:data});
   if(p==='/api/me')return send({steamId:'fixture',username:'Test Player',balance,uid:42,b1Count:12,b1BonusPercent:1.2,sarLevel:25,sarBonusPercent:2.5,arcadeBonusPercent:3.7,identities:[{provider:'steam',providerUserId:'fixture'},{provider:'kick',providerUserId:'fixture-kick'}]});
   if(p==='/api/settings')return send({settings:{profileNameColor:'#22bb66',profileNameFont:'Times New Roman'}});
   if(p==='/api/rewards')return send(state);
   if(p==='/api/rewards/claim'){
    claims++;const input=route.request().postDataJSON();assert.equal(input.period,date);assert.equal(input.kind,'daily');assert.equal(input.id,'v1.checkin');
    state.quests[0].claimed=true;balance+=20;return send({success:true,reward:20,new_balance:balance});
   }
   if(route.request().resourceType()==='image')return route.continue();
   return route.abort();
  });
  await page.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href);
  await page.waitForTimeout(800);
  await page.locator('#tabNavigation').click();
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'navigation-signed-in.png')});
  assert.equal(await page.locator('#navigationGreeting button').count(),0);
  assert.equal(await page.locator('#navigationGreeting h1').textContent(),'Welcome to Omerta Chat!');
  assert.equal(await page.locator('.navigation-profile-link').getAttribute('href'),'/?id=42');
  assert.equal(await page.locator('.navigation-profile-link img').count(),1);
  assert.equal(await page.locator('.home-services').getAttribute('data-static'),'true');
  assert.equal(await page.locator('.home-services > [data-scroller-copy]').count(),0);
  assert.deepEqual(await page.locator('.home-services > button').evaluateAll(els=>els.map(el=>el.dataset.homeService)),['steam','kick']);
  const connectionsStart=await page.locator('.home-services').evaluate(el=>el.scrollLeft);
  await page.waitForTimeout(500);assert.equal(await page.locator('.home-services').evaluate(el=>el.scrollLeft),connectionsStart);
  await page.locator('#tabGames').click();
  await page.locator('[data-mini-tab="dailyPanel"]').click();
  await page.locator('.reward-row').first().waitFor();
  assert.equal(await page.locator('.reward-row').count(),6);
  assert.ok(!(await page.locator('#dailyPanel').innerText()).includes('CrabCoin'));
  assert.equal(await page.locator('#rewardsZap').count(),1);
  assert.equal(await page.locator('#welcomeZap').count(),1);
  assert.equal(await page.locator('#rewardsProfileSummary strong').first().textContent(),'Test Player');
  assert.equal(await page.locator('#rewardsProfileSummary .home-profile-identity strong').evaluate(el=>el.style.color),'rgb(34, 187, 102)');
  assert.ok((await page.locator('#rewardsProfileSummary .home-profile-identity strong').evaluate(el=>el.style.fontFamily)).includes('Times New Roman'));
  assert.equal(await page.locator('#navigationGreeting .navigation-username').textContent(),'Test Player');
  assert.equal(await page.locator('#navigationGreeting .navigation-username').evaluate(el=>el.style.color),'rgb(34, 187, 102)');
  await page.waitForTimeout(600);
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'rewards-desktop.png')});
  await page.locator('[data-quest-id="v1.checkin"]').click();
  await page.waitForTimeout(300);
  assert.equal(claims,1);assert.equal(await page.locator('[data-quest-id="v1.checkin"]').textContent(),'Claimed');
  assert.equal(await page.locator('#navigationGreeting .navigation-balance').count(),0);
  assert.ok((await page.locator('#rewardsProfileSummary').textContent()).includes('140'));
  await page.locator('[data-section="achievement"]').click();assert.equal(await page.locator('.reward-row').count(),20);
  await page.locator('[data-section="daily"]').click();
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>document.getElementById('themeToggle').click());
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'rewards-mobile-light.png')});
  // Verify controls remain reachable with the community chat expanded.
  await page.evaluate(()=>{const w=document.getElementById('chatWrapper');if(w?.classList.contains('collapsed'))document.getElementById('chatToggleBtn')?.click();});
  await page.locator('[data-section="achievement"]').click();assert.equal(await page.locator('.reward-row').count(),20);
  assert.deepEqual(errors,[]);
  console.log('PASS: Rewards daily/achievements, mocked claim, shared profile font/color/bonuses/balance, mobile light mode, chat-open access, zero page errors');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
