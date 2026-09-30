'use strict';
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const {normalizeExtensionConfiguration}=require('./extension');

(async()=>{
  const browser=await chromium.launch({headless:true,channel:'msedge'});
  try {
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const fixture={auth:{signedIn:true},role:'wearer',selfLock:false,
      identity:{steamId:'76561198000000001',wearerLinked:true,holderLinked:true},
      lock:{title:'Test',keyholder:{username:'Holder'}},
      session:{config:normalizeExtensionConfiguration({})},
      analyses:[{id:'wingman',mapName:'de_inferno',actionStatus:'applied',stats:{rank:{mode:'wingman',value:0}}},
        {id:'competitive',mapName:'de_mirage',actionStatus:'applied',stats:{rank:{mode:'competitive',value:12}}},
        {id:'unknown',mapName:'de_dust2',actionStatus:'applied',stats:{}}],
      readiness:{matchHistoryConnected:true,resolverOnline:true,automationEnabled:true},
      notifications:{enabled:true,discreet:false,performance:true,available:true,bot:{online:true}}};
    await page.route('https://strike.test/**',route=>{
      const url=new URL(route.request().url()),part=url.pathname.split('/').pop();
      if(url.pathname.startsWith('/api/'))return route.fulfill({json:fixture});
      const file={'main.js':'extension-main.js','settings.js':'settings-ui.js',
        'premier-art.js':'premier-art.js','premier-badge.js':'premier-badge.js',
        'extension.css':'extension.css'}[part]||'extension-main.html';
      return route.fulfill({path:path.join(__dirname,file),
        contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html'});
    });
    for(const [role,selfLock,editable] of [['wearer',false,false],['keyholder',false,true],['wearer',true,true]]){
      Object.assign(fixture,{role,selfLock});
      await page.goto(`https://strike.test/?role=${role}&selfLock=${selfLock}#`+encodeURIComponent(JSON.stringify({mainToken:'fixture-token'})));
      await page.locator('#openSettings').click();
      assert.deepEqual(await page.locator('.listing-rank').allTextContents(),['',''],'Rank listings are icon-only');
      assert.deepEqual(await page.locator('.match-rank').allTextContents(),['',''],'Expanded ranks are icon-only');
      assert.equal(await page.locator('#match-wingman .listing-rank img').getAttribute('alt'),'Wingman · Unranked');
      assert.equal(await page.locator('#match-unknown .listing-rank,#match-unknown .match-rank').count(),0,'Missing ranks are not invented');
      assert.equal(await page.locator('#settingsForm').count(),editable?1:0,`${role}, selfLock=${selfLock}`);
      assert.equal(await page.locator('#notificationsForm').isVisible(),true,'Personal preferences remain available');
      assert.equal(await page.locator('#matchSetup').count(),role==='wearer'?1:0,'Wearer retains Steam history controls');
      await page.locator('#closeSettings').click();
      await page.locator('#refreshSession').click();
      await page.locator('#openSettings').click();
      assert.equal(await page.locator('#settingsForm').count(),editable?1:0,'Refresh preserves role visibility');
    }
    assert.deepEqual(errors,[]);
    console.log('Settings visibility and icon-only ranks passed: held wearer, keyholder, Self-Lock; personal controls retained.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
