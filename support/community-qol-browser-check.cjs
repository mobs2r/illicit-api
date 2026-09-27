'use strict';
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
(async()=>{
  const browser = await chromium.launch({headless:true,channel:'msedge'});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:960}});
    page.setDefaultTimeout(12000);
    const errors=[];
    let blocked=false, reported=false;
    const fixtureMessage={id:12,steamId:'76561198000000001',channel:'general',body:'Hello from another player',createdAt:new Date().toISOString(),user:{steamId:'76561198000000001',username:'Other player'}};
    page.on('pageerror', e=>errors.push(e.message));
    await page.addInitScript(()=>localStorage.setItem('crabcoin_token','fixture'));
    await page.route('https://**/*', route=>{
      const url=new URL(route.request().url());
      if(url.hostname==='community.test' && url.pathname==='/')return route.fulfill({body:require('./atlantis-interface').render(require('node:fs').readFileSync(path.resolve(__dirname,'../index.html'),'utf8')),contentType:'text/html'});
      if(url.pathname==='/community-qol.js')return route.fulfill({path:path.resolve(__dirname,'community-qol-client.js'),contentType:'text/javascript'});
      if(url.pathname==='/api/me')return route.fulfill({json:{steamId:'76561198000000000',username:'Fixture',balance:10}});
      if(url.pathname==='/api/settings')return route.fulfill({json:{settings:{}}});
      if(url.pathname==='/api/chat/safety')return route.fulfill({json:{blocked:blocked?[{target_id:fixtureMessage.steamId,username:'Other player'}]:[],reported:reported?[fixtureMessage.steamId]:[],canReview:false}});
      if(url.pathname==='/api/chat/blocks'){blocked=route.request().postDataJSON().blocked;return route.fulfill({json:{blocked:blocked?[fixtureMessage.steamId]:[]}});}
      if(url.pathname==='/api/chat/reports'){reported=true;return route.fulfill({json:{submitted:true}});}
      if(url.pathname==='/api/chat/history')return route.fulfill({json:{messages:blocked?[]:[fixtureMessage],channel:'general'}});
      if(url.pathname==='/api/public/b1-collectors')return route.fulfill({json:{collectors:[],refreshing:false}});
      if(url.pathname==='/api/public/leaderboard')return route.fulfill({json:[]});
      if(url.pathname.startsWith('/api/'))return route.fulfill({json:{}});
      return route.abort();
    });
    await page.goto('https://community.test/?nav',{waitUntil:'domcontentloaded'});
    await page.locator('#chatMaximizeBtn').waitFor();
    for(const width of [1440,390]){
      await page.setViewportSize({width,height:900});
      await page.locator('#chatMaximizeBtn').click();
      assert.equal(await page.locator('#chatView > #chatWrapper').count(),1);
      assert.equal(await page.locator('#navigationView').isVisible(),false);
      assert.equal(await page.locator('#currentViewTitle').textContent(),'Community Chat');
      const bounds=await page.locator('#chatView').boundingBox();
      const composer=await page.locator('#communityChatInput').boundingBox();
      assert.ok(bounds.height>400,`Full chat height ${bounds.height}`);
      assert.ok(composer.x>=bounds.x-1 && composer.x+composer.width<=bounds.x+bounds.width+1);
      assert.ok(composer.y+composer.height<=bounds.y+bounds.height+1,'Composer outside full chat');
      await page.locator('#chatSafetyButton').click();
      await page.getByRole('dialog',{name:'Chat safety'}).getByText('No blocked users.').waitFor();
      const dialog=await page.getByRole('dialog',{name:'Chat safety'}).boundingBox();
      assert.ok(dialog.x>=0 && dialog.x+dialog.width<=width+1,'Safety dialog overflow');
      await page.getByRole('dialog',{name:'Chat safety'}).getByRole('button',{name:'Close',exact:true}).click();
      if(process.env.QA_OUTPUT_DIR)await page.screenshot({path:path.join(process.env.QA_OUTPUT_DIR,`community-chat-${width}.png`)});
      await page.locator('#tabProfiles').click();
      assert.equal(await page.locator('#chatView > #chatWrapper').count(),0);
      assert.equal(await page.locator('#communityDirectoryView').isVisible(),true);
      await page.locator('#communityDirectoryView').selectOption('b1');
      assert.equal(await page.locator('#b1CollectorsPanel').isVisible(),true);
      assert.equal(await page.locator('#communityRanking').isVisible(),false);
      await page.locator('#communityDirectoryView').selectOption('players');
      assert.equal(await page.locator('#standardLeaderboardPanel').isVisible(),true);
      await page.locator('#communityRanking').selectOption('coins');
      assert.equal(await page.locator('#communityRanking').inputValue(),'coins');
    }
    await page.locator('#chatMaximizeBtn').click();
    await page.locator('[data-chat-safety="12"]').click();
    await page.locator('#safetyDetails').fill('Please review this test report.');
    await page.locator('#safetyReport').click();
    await page.getByRole('status').filter({hasText:'Report submitted'}).waitFor();
    assert.equal(reported,true);
    await page.locator('#safetyBlock').click();
    await page.locator('[data-chat-safety="12"]').waitFor({state:'hidden'});
    assert.equal(blocked,true);
    await page.locator('#chatSafetyButton').click();
    await page.locator('[data-unblock]').click();
    await page.locator('[data-unblock]').waitFor({state:'hidden'});
    assert.equal(blocked,false);
    await page.getByRole('dialog',{name:'Chat safety'}).getByRole('button',{name:'Close',exact:true}).click();
    await page.locator('[data-chat-safety="12"]').click();
    await page.getByText('You already reported this account.',{exact:true}).waitFor();
    assert.equal(await page.locator('#safetyReport').count(),0);
    assert.deepEqual(errors,[]);
    console.log('Community QoL: desktop/mobile full chat, dock restore, safety dialog and shared leaderboards passed.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
