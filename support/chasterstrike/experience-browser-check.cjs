'use strict';
// Isolated browser fixtures: never connect to Chaster, Steam or the production API.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {normalizeExtensionConfiguration}=require('./extension');
(async()=>{
  const output=fs.mkdtempSync(path.join(os.tmpdir(),'strike-experience-'));
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1000,height:900},reducedMotion:'reduce'});
    await page.clock.install();
    const errors=[],requests=[];page.on('pageerror',error=>errors.push(error.message));
    const fixture={auth:{signedIn:true},role:'wearer',selfLock:false,identity:{wearerLinked:true,holderLinked:true},session:{config:normalizeExtensionConfiguration({})},lock:{isFrozen:true,wearer:{username:'Example wearer'},keyholder:{username:'Example holder'},timer:{state:'hidden',remainingSeconds:null},elapsed:{state:'running',seconds:80000}},readiness:{matchHistoryConnected:true,resolverOnline:true,automationEnabled:true},notifications:{enabled:true,available:true,discreet:true,identityOnly:true,options:{disputes:true,processing:false,deliveryErrors:false},bot:{online:true,level:13,friendCount:42,friendCapacity:315}},presentation:{queue:[{status:'queued',waiting:true}],deliveries:{match1:[{role:'wearer',own:true,status:'expired',reason:'offline',retryId:'22222222-2222-4222-8222-222222222222'},{role:'keyholder',own:false,status:'unknown'}]}},analyses:[{id:'match1',mapName:'de_mirage',analyzedAt:'2026-10-01T12:00:00Z',actionStatus:'applied',appliedActions:[{name:'freeze'}],stats:{kills:6,deaths:18,assists:4,roundsWon:4,roundsLost:13,rounds:[],breakdown:[]}}]};
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.hostname!=='strike.test')return route.abort();
      const part=url.pathname.split('/').pop();
      if(url.pathname.startsWith('/api/')){
        const body=route.request().postDataJSON();requests.push({part,body});assert.equal(body.mainToken,'fixture');
        if(part==='session')return route.fulfill({json:fixture});
        if(part==='retry-card')return route.fulfill({json:{status:'queued'}});
        if(part==='notification-options'){fixture.notifications.options=body.options;return route.fulfill({json:{options:body.options}});}
        if(part==='playercard')return route.fulfill({status:503,json:{error:'Fixture preview unavailable'}});
        if(part==='match-leaderboard')return route.fulfill({json:{players:[]}});
        throw Error(`Unexpected mutation: ${part}`);
      }
      const file={'main.js':'extension-main.js','experience.js':'experience-ui.js','insights.js':'insights-ui.js','daily-tasks.js':'daily-tasks-ui.js','settings.js':'settings-ui.js','premier-art.js':'premier-art.js','premier-badge.js':'premier-badge.js','extension.css':'extension.css'}[part]||'extension-main.html';
      return route.fulfill({path:path.join(__dirname,file),contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html'});
    });
    await page.goto('https://strike.test/#'+encodeURIComponent(JSON.stringify({mainToken:'fixture'})));
    await page.locator('.freeze-banner').waitFor();
    assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor),'rgba(0, 0, 0, 0)');
    // Simulate the dark parent canvas for fixture screenshots; the shipped iframe stays transparent.
    await page.addStyleTag({content:'html {background:linear-gradient(140deg,#1f1d2b,#2e2c3b)}'});
    assert.equal(await page.locator('.freeze-details').getAttribute('open'),null);
    await page.locator('.freeze-details>summary').click();
    assert.match(await page.locator('.freeze-banner').innerText(),/keyholder must unfreeze/);
    await page.locator('.freeze-details>summary').click();
    assert.equal(await page.locator('#lockTime').innerText(),'Hidden');
    assert.equal(await page.locator('#refreshSession').count(),1);
    assert.equal(await page.locator('.feed-live').count(),0);
    await page.locator('#match-match1>summary').click();
    await page.locator('[data-retry-card]').click();
    await page.locator('.delivery-feedback').filter({hasText:'Lock result unchanged'}).waitFor();
    assert.match(await page.locator('.delivery-feedback').innerText(),/Lock result unchanged/);
    assert.equal(requests.filter(r=>r.part==='retry-card').length,1);
    assert.equal(await page.locator('[data-retry-card]').isDisabled(),true);
    assert.equal(await page.locator('.delivery-recipient').count(),2);
    assert.match(await page.locator('.delivery-recipient').nth(1).innerText(),/Unconfirmed/);
    const previews=requests.filter(r=>r.part==='playercard').length;
    await page.getByRole('button',{name:'Retry preview',exact:true}).click();
    await page.getByRole('button',{name:'Retry preview',exact:true}).waitFor();
    assert.equal(requests.filter(r=>r.part==='playercard').length,previews+1);
    assert.equal(requests.filter(r=>r.part==='retry-card').length,1,'Preview retry does not send a Steam card');
    await page.screenshot({path:path.join(output,'desktop.png')});
    assert.equal(await page.locator('#helpStatus').count(),0);
    assert.equal(await page.locator('#openInsights').count(),1);
    const sessions=requests.filter(r=>r.part==='session').length;
    await page.clock.fastForward(60000);
    assert.equal(requests.filter(r=>r.part==='session').length,sessions,'No background refresh');
    assert.equal(await page.locator('#lockTimeNote').count(),0);
    await page.locator('#refreshSession').click();
    await page.waitForFunction(()=>document.getElementById('refreshSession').disabled===false);
    await page.locator('#openSettings').click();
    assert.equal(await page.locator('#settingsForm').count(),0,'Wearer cannot edit keyholder rules');
    assert.doesNotMatch(await page.locator('.scoring-preview').innerText(),/Premier|Competitive|Wingman|rush|Unlimited Relief|Match Penalty Limit|Penalties Scale With Rank/);
    assert.equal(await page.locator('#appearanceForm,#deliveryScheduleForm,#holderOverview').count(),0);
    await page.locator('#notificationOptionsForm [name=processing]').check();
    await page.locator('#notificationOptionsForm button').click();
    await page.locator('#setupResult').filter({hasText:'Saved.'}).waitFor();
    assert.deepEqual(requests.find(r=>r.part==='notification-options').body.options,{disputes:true,processing:true,deliveryErrors:false});
    assert.equal(await page.locator('#notificationOptionsForm [name=processing]').isChecked(),true);
    assert.equal(await page.locator('.site-footer').isVisible(),true);
    await page.setViewportSize({width:375,height:812});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'No page horizontal overflow');
    await page.locator('#notificationOptionsForm').scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(output,'mobile-settings.png')});
    await page.locator('#closeSettings').click();
    await page.locator('#match-match1').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('#match-match1').evaluate(el=>getComputedStyle(el).animationName),'none','Reduced motion respected');
    assert.equal(await page.evaluate(()=>document.getElementById('app').scrollWidth<=document.getElementById('app').clientWidth),true,'No internal horizontal overflow');
    await page.screenshot({path:path.join(output,'mobile-match.png')});
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({result:'PASS',requests:requests.map(r=>r.part),screenshots:output}));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
