'use strict';
// All requests are fulfilled locally; no live sessions, games, Steam messages or lock actions.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {summarize}=require('./insights'),{period}=require('./recap-periods'),{renderRecap}=require('./recap-card');
const {normalizeExtensionConfiguration}=require('./extension');
(async()=>{
  const output=fs.mkdtempSync(path.join(os.tmpdir(),'strike-insights-')),browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1100,height:950},reducedMotion:'reduce',acceptDownloads:true}),errors=[],requests=[];
    page.on('pageerror',e=>errors.push(e.message));
    const lock={_id:'fixture-lock',status:'locked',startDate:'2026-09-30T00:00:00Z',hideTimeLogs:false,user:{username:'Example wearer'}},viewer={...lock,isAllowedToViewTime:true};
    const fixture={auth:{signedIn:true},role:'wearer',selfLock:false,identity:{wearerLinked:true,holderLinked:true},session:{config:normalizeExtensionConfiguration({})},lock:{wearer:{username:'Example wearer'},keyholder:{username:'Example holder'},timer:{state:'active',remainingSeconds:3600},elapsed:{state:'running',seconds:86400}},recap:{locktoberYear:2026},readiness:{matchHistoryConnected:true,resolverOnline:true,automationEnabled:true},notifications:{enabled:true,discreet:true,identityOnly:true,available:true,bot:{online:true}},analyses:[]};
    const rows=Array.from({length:12},(_,i)=>({map_name:['de_mirage','de_inferno','de_dust2'][i%3],played_at:new Date(Date.UTC(2026,9,20-i)).toISOString(),action_status:'applied',applied_actions:[{name:i%3?'remove_time':'add_time',seconds:i%3?1800:1200}],stats:{result:['loss','win','tie','win'][i%4],kills:22-i,deaths:12+i,assists:5}}));
    let hidden=false,empty=false,fail=false,holdSeven=false,releaseSeven=null,releaseObserved;
    const summary=key=>summarize(empty?[]:rows.slice(0,key==='7'?3:key==='30'?6:12),{discreet:true,identity_only:true,performance:true},{...viewer,isAllowedToViewTime:!hidden},lock,period(key,lock,new Date('2026-10-21T00:00:00Z')));
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());if(url.hostname!=='strike.test')return route.abort();
      const part=url.pathname.split('/').pop();
      if(url.pathname.startsWith('/api/')){
        const body=route.request().postDataJSON();requests.push({part,body});assert.equal(body.mainToken,'fixture');
        if(part==='session')return route.fulfill({json:fixture});
        if(part==='insights'){
          if(fail)return route.fulfill({status:503,json:{error:'unavailable'}});
          if(holdSeven&&body.period==='7')await new Promise(resolve=>{releaseSeven=resolve;releaseObserved?.();});
          return route.fulfill({json:{stats:summary(body.period),locktoberYear:2026}});
        }
        if(part==='recap')return route.fulfill({contentType:'image/png',body:await renderRecap(summary(body.period))});
        throw Error(`Unexpected API call: ${part}`);
      }
      const files={'main.js':'extension-main.js','experience.js':'experience-ui.js','insights.js':'insights-ui.js','daily-tasks.js':'daily-tasks-ui.js','settings.js':'settings-ui.js','premier-art.js':'premier-art.js','premier-badge.js':'premier-badge.js','extension.css':'extension.css'};
      const file=files[part]||'extension-main.html';return route.fulfill({path:path.join(__dirname,file),contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html'});
    });
    await page.goto('https://strike.test/#'+encodeURIComponent(JSON.stringify({mainToken:'fixture'})));
    await page.locator('#locktoberPill').waitFor();
    assert.equal(requests.filter(r=>r.part==='insights').length,0,'Stats load only when opened');
    await page.addStyleTag({content:'html {background:linear-gradient(140deg,#1f1d2b,#2e2c3b)}'});
    assert.equal(await page.locator('#locktoberPill').evaluate(el=>el.tagName),'SPAN');
    await page.locator('#openInsights').click();await page.locator('.insight-metric').first().waitFor();
    await page.locator('#insightsPeriod').selectOption('locktober');await page.locator('.insight-metric').first().waitFor();
    assert.equal(await page.locator('#insightsPeriod').inputValue(),'locktober');
    assert.equal(await page.locator('.insight-metric strong').first().textContent(),'12');
    assert.equal(await page.locator('.insight-maps tbody tr').count(),3);
    assert.equal(await page.locator('.insight-form li').count(),10);assert.equal(await page.locator('.site-footer').isVisible(),true);
    assert.equal(await page.locator('#helpStatus,#appearanceForm,#deliveryScheduleForm').count(),0);
    await page.screenshot({path:path.join(output,'desktop.png')});
    const downloadEvent=page.waitForEvent('download');await page.locator('#downloadRecap').click();const download=await downloadEvent;
    assert.equal(download.suggestedFilename(),'chaster-strike-locktober-2026.png');await download.saveAs(path.join(output,'locktober.png'));
    const metadata=await require('sharp')(path.join(output,'locktober.png')).metadata();assert.equal(metadata.width,1200);assert.equal(metadata.height,630);
    await page.locator('#insightsPeriod').selectOption('7');await page.waitForFunction(()=>document.querySelector('.insight-metric strong')?.textContent==='3');
    await page.locator('#insightsPeriod').selectOption('lock');await page.waitForFunction(()=>document.querySelector('.insight-metric strong')?.textContent==='12');
    holdSeven=true;const sevenRequested=new Promise(resolve=>releaseObserved=resolve);
    await page.locator('#insightsPeriod').selectOption('7');await sevenRequested;
    await page.locator('#insightsPeriod').selectOption('30');await page.waitForFunction(()=>document.querySelector('.insight-metric strong')?.textContent==='6');
    const lateResponse=page.waitForResponse(r=>r.url().endsWith('/insights')&&r.request().postDataJSON().period==='7');releaseSeven();await lateResponse;holdSeven=false;
    assert.equal(await page.locator('.insight-metric strong').first().textContent(),'6','Old response does not replace newer selection');
    await page.setViewportSize({width:375,height:812});
    await page.locator('#insightsPeriod').selectOption('locktober');await page.waitForFunction(()=>document.querySelector('.insight-metric strong')?.textContent==='12');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.equal(await page.locator('#insightsSection').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
    await page.screenshot({path:path.join(output,'mobile.png')});
    hidden=true;await page.locator('#insightsPeriod').selectOption('lock');await page.waitForFunction(()=>document.querySelector('.insight-metric:last-child strong')?.textContent==='Hidden');
    assert.equal(await page.locator('.insight-relief').count(),0);
    empty=true;await page.locator('#insightsPeriod').selectOption('7');await page.locator('.insight-empty').waitFor();assert.equal(await page.locator('#downloadRecap').isDisabled(),true);
    empty=false;fail=true;await page.locator('#insightsPeriod').selectOption('30');await page.locator('#retryInsights').waitFor();
    fail=false;await page.locator('#retryInsights').click();await page.locator('.insight-metric').first().waitFor();
    await page.locator('#closeInsights').click();assert.equal(await page.evaluate(()=>document.activeElement.id),'openInsights');
    assert.equal(await page.locator('#insightsSection').isVisible(),false);assert.equal(await page.locator('.feed').isVisible(),true);
    assert.deepEqual(errors,[]);assert.ok(requests.every(r=>['session','insights','recap'].includes(r.part)));
    console.log(JSON.stringify({result:'PASS',screenshots:output,requests:requests.map(r=>r.part)}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
