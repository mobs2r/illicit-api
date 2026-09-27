'use strict';
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {normalizeExtensionConfiguration}=require('./extension');
(async()=>{
  const output=fs.mkdtempSync(path.join(os.tmpdir(),'strike-workspace-'));
  const browser=await chromium.launch({headless:true,channel:'msedge'});
  try {
    const page=await browser.newPage({viewport:{width:1280,height:850}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const fixture={auth:{signedIn:true},identity:{steamId:'76561198000000001',wearerLinked:true,holderLinked:true},selfLock:true,role:'wearer',lock:{id:'l',title:'Self-lock'},session:{config:normalizeExtensionConfiguration({kickPenaltySeconds:600,coopBonusSeconds:300})},readiness:{matchHistoryConnected:true,resolverOnline:true,automationEnabled:true},analyses:[
      {id:'m1',mapName:'de_mirage',analyzedAt:'2026-09-27T22:10:00Z',actionStatus:'applied',appliedActions:[{name:'remove_time',seconds:600}],stats:{result:'win',kills:24,deaths:12,assists:8,kdRatio:2,headshotPercent:62.5,mvps:4,roundsWon:13,roundsLost:8,clutchesWon:2,coop:true,rounds:Array.from({length:21},(_,i)=>({n:i+1,won:i%3!==0,kills:i%4,deaths:i%2,assists:0})),breakdown:[{label:'MATCH · Kills',seconds:-3600},{label:'MATCH · Deaths',seconds:2160},{label:'MATCH · Keyholder Co-Op',seconds:-300}]}},
      {id:'m2',mapName:'de_inferno',analyzedAt:'2026-09-27T21:00:00Z',actionStatus:'pending',plannedActions:[{name:'add_time',seconds:960}],stats:{result:'loss',kills:9,deaths:17,assists:4,kdRatio:.53,kicked:true}}
    ]};
    let saved=0, failureStatus=0;
    await page.route('https://strike.test/**',async route=>{
      const url=new URL(route.request().url()),part=url.pathname.split('/').pop();
      if(url.pathname.startsWith('/api/')){
        const body=route.request().postDataJSON();assert.equal(body.mainToken,'fixture-token');
        if(part==='session')return route.fulfill(failureStatus?{status:failureStatus,json:{error:'Session expired'}}:{json:fixture});
        if(part==='settings'){assert.equal(body.config.kickPenaltySeconds,1200);fixture.session.config=body.config;saved++;return route.fulfill({json:{config:body.config}});}
        if(part==='steam-connection'){assert.equal(body.steamId,fixture.identity.steamId);return route.fulfill({json:{success:true}});}
        if(part==='login')return route.fulfill({json:{url:'https://strike.test/signed-in'}});
        if(part==='leaderboard')return route.fulfill({json:{leaderboard:[{rank:1,name:'Player <safe>',wins:2,matches:3,kills:40,deaths:20,you:true}]}});
      }
      const file={'main.js':'extension-main.js','extension.css':'extension.css','config.js':'extension-config.js'}[part]||'extension-main.html';
      return route.fulfill({path:path.join(__dirname,file),contentType:file.endsWith('.css')?'text/css':file.endsWith('.js')?'application/javascript':'text/html'});
    });
    const visit=()=>page.goto('https://strike.test/#'+encodeURIComponent(JSON.stringify({mainToken:'fixture-token'})));
    await visit();await page.locator('.match').first().waitFor();
    assert.equal(await page.locator('#steamLogin').count(),0);
    assert.equal(new URL(page.url()).hash,'');
    assert.equal(await page.getByText('Help & status',{exact:true}).count(),0);
    assert.equal(await page.locator('.session-summary').count(),0);
    await page.locator('#match-m1 summary').click();
    await page.getByText('Keyholder Co-Op verified',{exact:true}).waitFor();
    await page.screenshot({path:path.join(output,'desktop.png'),fullPage:true});
    await page.locator('#connectionSection summary').click();
    assert.equal(await page.locator('a[href="steam://run/730"]').textContent(),'Get ↗');
    await page.locator('[name="kickPenaltySeconds"]').fill('1200');
    await page.locator('#refreshSession').click();
    assert.equal(await page.locator('[name="kickPenaltySeconds"]').inputValue(),'1200');
    await page.locator('#settingsForm button').click();
    await page.getByText('Saved.',{exact:true}).waitFor();assert.equal(saved,1);
    await page.screenshot({path:path.join(output,'settings.png'),fullPage:true});
    await page.locator('#connectionSection summary').click();
    for(const width of [390,320]){
      await page.setViewportSize({width,height:844});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await page.screenshot({path:path.join(output,`mobile-${width}.png`),fullPage:true});
      await page.locator('#connectionSection summary').click();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await page.locator('#connectionSection summary').click();
    }
    fixture.role='keyholder';fixture.selfLock=false;fixture.lock.keyholder={username:'Holder'};fixture.auth.signedIn=false;fixture.identity.steamId=null;
    await visit();await page.locator('#steamLogin').waitFor();assert.equal(await page.locator('#matchSetup').count(),0);
    fixture.auth.signedIn=true;fixture.identity.steamId='76561198000000002';await page.locator('#refreshSession').click();await page.locator('#steamLogin').waitFor({state:'detached'});
    await page.locator('#leaderboardSection summary').click();await page.getByText('Player <safe> · You',{exact:true}).waitFor();
    assert.equal(await page.locator('safe').count(),0);
    failureStatus=401;
    await page.locator('#refreshSession').click();
    await page.getByText('Reopen Chaster-Strike from your lock.',{exact:true}).waitFor();
    assert.equal(await page.locator('.match').count(),2);
    failureStatus=0;
    await page.locator('#refreshSession').click();
    await page.locator('#refreshState').filter({hasText:'Reopen'}).waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
    assert.deepEqual(errors,[]);
    console.log('Browser checks passed: linked/unlinked accounts, wearer/holder, settings persistence, feed, escaped leaderboard, 320px/390px/1280px layouts. Screenshots: '+output);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
