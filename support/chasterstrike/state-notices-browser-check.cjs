'use strict';
// Offline fixtures only; no live Chaster or Steam requests.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {normalizeExtensionConfiguration}=require('./extension');
(async()=>{
  const output=fs.mkdtempSync(path.join(os.tmpdir(),'strike-notices-')),browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1050,height:900},reducedMotion:'reduce'}),errors=[],requests=[];
    await page.clock.install();page.on('pageerror',e=>errors.push(e.message));
    const fixture={auth:{signedIn:true},role:'wearer',selfLock:false,identity:{steamId:'76561198000000001',wearerLinked:true,holderLinked:true},session:{config:normalizeExtensionConfiguration({})},lock:{isFrozen:true,wearer:{username:'Example wearer'},keyholder:{username:'Example holder'},timer:{state:'frozen',remainingSeconds:183845},elapsed:{state:'running',seconds:86400}},readiness:{matchHistoryConfigured:true,matchHistoryConnected:false,connectionError:'Steam rejected the game authentication code.',resolverOnline:true,automationEnabled:true},notifications:{enabled:true,available:true,bot:{online:true}},analyses:Array.from({length:6},(_,i)=>({id:'match-'+i,severeLoss:i===0,mapName:'de_mirage',analyzedAt:'2026-10-01T12:00:00Z',actionStatus:'applied',appliedActions:[],stats:{kills:5,deaths:16,assists:2,rounds:[],breakdown:[]}}))};
    fixture.recap={locktoberYear:2026};
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url()),part=url.pathname.split('/').pop();if(url.hostname!=='strike.test')return route.abort();
      if(url.pathname.startsWith('/api/')){
        requests.push(part);assert.equal(route.request().postDataJSON().mainToken,'fixture');
        if(part==='session')return route.fulfill({json:fixture});
        if(part==='playercard')return route.fulfill({status:503,body:''});
        if(part==='match-leaderboard')return route.fulfill({json:{players:[]}});
        throw Error('Unexpected request: '+part);
      }
      const file=({'main.js':'extension-main.js','experience.js':'experience-ui.js','insights.js':'insights-ui.js','daily-tasks.js':'daily-tasks-ui.js','settings.js':'settings-ui.js','premier-art.js':'premier-art.js','premier-badge.js':'premier-badge.js','extension.css':'extension.css'})[part]||'extension-main.html';
      return route.fulfill({path:path.join(__dirname,file),contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html'});
    });
    await page.goto('https://strike.test/#'+encodeURIComponent(JSON.stringify({mainToken:'fixture'})));
    await page.locator('.state-notices').waitFor();await page.addStyleTag({content:'html {background:linear-gradient(140deg,#1f1d2b,#2e2c3b)}'});
    assert.equal(await page.locator('.state-notice').count(),3);assert.equal(await page.locator('.feed #matchSetup').count(),0);assert.equal(await page.locator('#matchSetup').count(),1);
    assert.deepEqual(await page.locator('.state-notices>.state-notice').evaluateAll(rows=>rows.map(r=>r.className.split(' ').find(c=>/^notice-/.test(c)))),['notice-frozen','notice-loss','notice-history']);
    assert.equal(await page.locator('.notice-frozen svg path').getAttribute('d'),await page.locator('#lockTime svg path').getAttribute('d'));
    assert.equal(await page.locator('#lockTimeNote').count(),0);
    assert.equal(await page.locator('.hero-actions>#locktoberPill').count(),1);
    assert.equal(await page.locator('#locktoberPill').evaluate(el=>el.tagName),'SPAN');
    assert.equal(await page.locator('#locktoberPill').getAttribute('aria-controls'),null);
    await page.locator('#locktoberPill').click();assert.equal(await page.locator('#insightsSection').isVisible(),false);
    assert.equal(await page.locator('#locktoberPill svg').count(),1);
    assert.deepEqual(await page.locator('.hero-tools>button').evaluateAll(buttons=>buttons.map(b=>b.id)),['openInsights','openCommunity','exportData','openSettings','refreshSession']);
    for(const [id,label] of [['openInsights','Stats'],['openCommunity','Community']]){
      const button=page.getByRole('button',{name:label,exact:true});
      assert.equal(await button.getAttribute('id'),id);assert.equal(await button.getAttribute('title'),label);
      assert.equal(await button.textContent(),'');assert.equal(await button.locator('svg[aria-hidden="true"]').count(),1);
      assert.deepEqual(await button.evaluate(b=>({w:b.offsetWidth,h:b.offsetHeight})),await page.locator('#openSettings').evaluate(b=>({w:b.offsetWidth,h:b.offsetHeight})));
      assert.equal(await button.evaluate(b=>getComputedStyle(b).padding),'0px');
      assert.equal(await button.locator('svg').evaluate(s=>s.getBoundingClientRect().width),18);
    }
    assert.equal(await page.locator('#setupResult').textContent(),'');assert.match(await page.locator('#lockTime').textContent(),/2d 03:04:05/);
    const before=await page.locator('#lockTime').textContent();await page.clock.fastForward(65000);assert.equal(await page.locator('#lockTime').textContent(),before,'Frozen time stays paused and visible');assert.equal(requests.filter(r=>r==='session').length,1);
    await page.locator('#nextMatches').click();assert.equal(await page.locator('.feed #matchSetup').count(),0);
    await page.locator('.notice-loss').click();assert.equal(await page.locator('#match-match-0').getAttribute('open'),'');
    await page.locator('#match-match-0>summary').click();await page.screenshot({path:path.join(output,'desktop.png')});
    const heights=await page.locator('.state-notice').evaluateAll(rows=>rows.map(r=>r.getBoundingClientRect().height));assert.ok(Math.max(...heights)-Math.min(...heights)<=2,'Notice heights match');
    await page.locator('[data-notice-settings]').click();assert.equal(await page.locator('#connectionSection').isVisible(),true);assert.equal(await page.locator('#matchSetup').isVisible(),true);assert.equal(await page.locator('.site-footer').isVisible(),true);
    assert.equal(await page.locator('#profileRemaining').textContent(),before);assert.match(await page.locator('#historyConnectionError').textContent(),/Steam rejected/);assert.equal(await page.evaluate(()=>document.activeElement.name),'gameAuthCode');
    await page.locator('#closeSettings').click();fixture.lock.timer={state:'hidden',remainingSeconds:null};fixture.analyses[5].actionStatus='review';await page.locator('#refreshSession').click();
    await page.locator('.notice-hidden').waitFor();assert.equal(await page.locator('.state-notice').count(),5);assert.equal(await page.locator('#lockTime').textContent(),'Hidden');assert.equal(await page.locator('#lockTime .timer-eye-off').count(),1);
    await page.locator('#reviewNotice>summary').click();await page.locator('#reviewNotice [data-notice-match="match-5"]').click();assert.equal(await page.locator('#match-match-5').getAttribute('open'),'');
    await page.locator('#match-match-5>summary').click();await page.locator('#reviewNotice>summary').click();
    await page.setViewportSize({width:375,height:812});await page.locator('.state-notices').scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:path.join(output,'mobile-all-states.png')});
    fixture.role='keyholder';fixture.disputes=[{id:'dispute',analysisId:'match-5',status:'pending',scope:'match',message:'Please review',analysis:{mapName:'Mirage'}}];await page.locator('#refreshSession').click();
    await page.locator('#reviewNotice>summary').click();assert.equal(await page.locator('[data-dispute-decision]').count(),2);assert.match(await page.locator('#reviewNotice>summary').textContent(),/your review/);
    fixture.role='wearer';fixture.disputes=[];fixture.analyses=[];fixture.lock.isFrozen=false;fixture.lock.timer={state:'active',remainingSeconds:3600};fixture.readiness={...fixture.readiness,matchHistoryConfigured:false,connectionError:''};await page.locator('#refreshSession').click();
    await page.locator('.feed #matchSetup').waitFor();assert.equal(await page.locator('.state-notice').count(),0);assert.equal(await page.locator('#matchSetup').count(),1,'First-time setup stays on front page');
    assert.deepEqual(errors,[]);assert.ok(requests.every(r=>['session','playercard','match-leaderboard'].includes(r)));console.log(JSON.stringify({result:'PASS',screenshots:output,requests}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
