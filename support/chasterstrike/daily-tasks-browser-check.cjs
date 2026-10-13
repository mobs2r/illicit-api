'use strict';
// Offline browser fixture: every API call is intercepted, including playercard requests.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {normalizeExtensionConfiguration}=require('./extension'),{summarize}=require('./daily-tasks');
(async()=>{
  const output=fs.mkdtempSync(path.join(os.tmpdir(),'strike-tasks-')),browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1000,height:950},reducedMotion:'reduce'}),errors=[],requests=[];
    page.on('pageerror',error=>errors.push(error.message));
    const config=normalizeExtensionConfiguration({scoring:'rank_v2',dailyTasks:[{kind:'kills',target:10},{kind:'win',target:2},{kind:'positive_kd',target:2},{kind:'assists',target:10}]}),now=new Date('2026-10-02T12:00:00Z');
    const rows=[{id:'match-7',map_name:'de_mirage',analyzed_at:'2026-10-02T11:00:00Z',stats:{kills:12,result:'win',assists:5,kdRatio:1,dailyTasks:[{kind:'win',target:2,progress:1,completed:false,date:'2026-10-01'}]}},{id:'outside-history',map_name:'de_inferno',analyzed_at:'2026-10-01T11:00:00Z',stats:{result:'win',kills:16}}];
    const fixture={auth:{signedIn:true},role:'wearer',selfLock:false,identity:{wearerLinked:true,holderLinked:true},session:{config},lock:{wearer:{username:'Example wearer'},keyholder:{username:'Example holder'},timer:{state:'frozen'},elapsed:{state:'running',seconds:86400}},readiness:{matchHistoryConnected:true,resolverOnline:true,automationEnabled:true},notifications:{enabled:true,available:true,bot:{online:true}},analyses:Array.from({length:8},(_,i)=>({id:'match-'+i,mapName:'de_mirage',analyzedAt:'2026-10-02T11:00:00Z',actionStatus:'applied',stats:{kills:12,deaths:8,assists:5,rounds:[],breakdown:[],result:'win'}}))};
    let fail=false,held=false,release,observed;
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url()),part=url.pathname.split('/').pop();if(url.hostname!=='strike.test')return route.abort();
      if(url.pathname.startsWith('/api/')){
        requests.push(part);assert.equal(route.request().postDataJSON().mainToken,'fixture');
        if(part==='session')return route.fulfill({json:fixture});
        if(part==='daily-tasks'){
          if(held)await new Promise(resolve=>{release=resolve;observed?.();});
          return route.fulfill(fail?{status:503,json:{error:'Daily Tasks are temporarily unavailable.'}}:{json:{enabled:true,...summarize(rows,config.dailyTasks,now)}});
        }
        if(part==='playercard')return route.fulfill({status:503,body:''});
        if(part==='match-leaderboard')return route.fulfill({json:{players:[]}});
        throw Error('Unexpected API call: '+part);
      }
      const file=({'main.js':'extension-main.js','experience.js':'experience-ui.js','insights.js':'insights-ui.js','daily-tasks.js':'daily-tasks-ui.js','settings.js':'settings-ui.js','premier-art.js':'premier-art.js','premier-badge.js':'premier-badge.js','extension.css':'extension.css'})[part]||'extension-main.html';
      return route.fulfill({path:path.join(__dirname,file),contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html'});
    });
    await page.goto('https://strike.test/#'+encodeURIComponent(JSON.stringify({mainToken:'fixture'})));
    await page.locator('.daily-task-grid .daily-task').first().waitFor();
    assert.equal(await page.locator('.daily-task-grid .daily-task').count(),4);assert.match(await page.locator('.task-complete .task-fraction').first().textContent(),/12 \/ 10/);
    assert.equal(await page.locator('.daily-task-info').getAttribute('open'),null);assert.equal(await page.locator('#dailyTasks button').filter({hasText:'Save'}).count(),0);
    await page.addStyleTag({content:'html {background:linear-gradient(140deg,#1f1d2b,#2e2c3b)}'});
    await page.screenshot({path:path.join(output,'desktop.png')});
    await page.locator('.daily-task-grid .daily-task').first().locator('summary').click();
    await page.locator('.daily-task-grid [data-task-match="match-7"]').first().click();
    assert.equal(await page.locator('#match-match-7').getAttribute('open'),'');assert.equal(await page.locator('#match-match-0').count(),0,'Link navigates to correct history page');
    await page.locator('.daily-task-info>summary').click();assert.equal(await page.locator('.task-missed').count(),1);assert.equal(await page.locator('[data-task-match="outside-history"]').count(),0);
    await page.setViewportSize({width:375,height:812});await page.locator('#dailyTasks').scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.screenshot({path:path.join(output,'mobile.png')});
    await page.locator('#openSettings').click();assert.equal(await page.locator('#dailyTasks').isVisible(),false);assert.equal(await page.locator('.site-footer').isVisible(),true);assert.equal(await page.locator('#settingsForm').count(),0);
    await page.locator('#closeSettings').click();fail=true;await page.locator('#refreshSession').click();await page.locator('#retryDailyTasks').waitFor();
    fail=false;await page.locator('#retryDailyTasks').click();await page.locator('.daily-task-grid').waitFor();
    // A late task response must not resurrect an old tracker after settings changed.
    held=true;const requested=new Promise(resolve=>observed=resolve);await page.locator('#refreshSession').click();await requested;
    fixture.session.config={...config,dailyTasks:[]};await page.locator('#refreshSession').click();await page.waitForFunction(()=>!document.getElementById('dailyTasks'));
    const response=page.waitForResponse(r=>r.url().endsWith('/daily-tasks'));release();await response;held=false;
    assert.equal(await page.locator('#dailyTasks').count(),0);
    assert.deepEqual(errors,[]);assert.ok(requests.every(p=>['session','daily-tasks','playercard','match-leaderboard'].includes(p)));
    console.log(JSON.stringify({result:'PASS',screenshots:output,requests}));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
