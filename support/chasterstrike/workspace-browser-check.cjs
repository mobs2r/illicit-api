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
    page.setDefaultTimeout(15000);
    await page.clock.install();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const fixture={auth:{signedIn:true},identity:{steamId:'76561198000000001',wearerLinked:true,holderLinked:true},selfLock:true,role:'wearer',lock:{id:'l',title:'Self-lock'},session:{config:normalizeExtensionConfiguration({kickPenaltySeconds:600,coopBonusSeconds:300})},readiness:{matchHistoryConnected:true,resolverOnline:true,automationEnabled:true},analyses:[
      {id:'m1',mapName:'de_mirage',analyzedAt:'2026-09-27T22:10:00Z',actionStatus:'applied',appliedActions:[{name:'remove_time',seconds:600}],stats:{result:'win',kills:24,deaths:12,assists:8,kdRatio:2,headshotPercent:62.5,mvps:4,roundsWon:13,roundsLost:8,clutchesWon:2,coop:true,rounds:Array.from({length:21},(_,i)=>({n:i+1,won:i%3!==0,kills:i%4,deaths:i%2,assists:0})),breakdown:[{label:'MATCH · Kills',seconds:-3600},{label:'MATCH · Deaths',seconds:2160},{label:'MATCH · Keyholder Co-Op',seconds:-300}]}},
      {id:'m2',mapName:'de_inferno',analyzedAt:'2026-09-27T21:00:00Z',actionStatus:'pending',plannedActions:[{name:'add_time',seconds:960}],stats:{result:'loss',kills:9,deaths:17,assists:4,kdRatio:.53,kicked:true}}
    ]};
    fixture.analyses[0].stats.rank={source:'demo',mode:'premier',map:'de_mirage',value:18000,endValue:18100};
    fixture.analyses[0].stats.rounds[0].events=[{tick:10,label:'eliminated',actor:'You <safe>',target:'Enemy',weapon:'AK-47',seconds:-165},{tick:20,label:'team flash',actor:'You',target:'Teammate',seconds:40},{tick:30,label:'planted',actor:'You',seconds:-60}];
    fixture.analyses[1].stats.rank={source:'demo',mode:'competitive',map:'de_inferno',value:8,endValue:8};
    fixture.analyses[1].actionStatus='failed';
    fixture.lock.isTestLock=true;
    fixture.netTimeSeconds=-600;
    let saved=0, failureStatus=0;
    fixture.lock.timer={state:'active',remainingSeconds:90061};
    fixture.notifications={enabled:false,discreet:true,performance:true,available:true};
    await page.route('https://strike.test/**',async route=>{
      const url=new URL(route.request().url()),part=url.pathname.split('/').pop();
      if(url.pathname.startsWith('/api/')){
        const body=route.request().postDataJSON();
        if(part==='configuration'){
          assert.equal(body.configurationToken,'configuration-fixture');
          if(route.request().method()==='PUT'){assert.equal(body.config.scoring,'rank_v2');assert.equal(body.config.deathTax,undefined);assert.ok(body.config.enabledModes.includes('rush'));return route.fulfill({json:{config:body.config}});}
          return route.fulfill({json:{config:normalizeExtensionConfiguration({preset:'strict'})}});
        }
        assert.equal(body.mainToken,'fixture-token');
        if(part==='session')return route.fulfill(failureStatus?{status:failureStatus,json:{error:'Session expired'}}:{json:fixture});
        if(part==='settings'){assert.equal(body.config.kickPenaltyEnabled,false);assert.equal(body.config.kickPenaltySeconds,undefined);assert.equal(body.config.scoring,'rank_v2');fixture.session.config=normalizeExtensionConfiguration(body.config);saved++;return route.fulfill({json:{config:fixture.session.config}});}
        if(part==='steam-connection'){assert.equal(body.steamId,fixture.identity.steamId);return route.fulfill({json:{success:true}});}
        if(part==='login')return route.fulfill({json:{url:'https://strike.test/signed-in'}});
        if(part==='notifications'){assert.equal(body.enabled,true);assert.equal(body.discreet,false);fixture.notifications={...fixture.notifications,...body};return route.fulfill({json:{notifications:fixture.notifications}});}
        if(part==='check'&&url.pathname.includes('/notifications/'))return route.fulfill({json:{status:'ready'}});
        if(part==='leaderboard')return route.fulfill({json:{leaderboard:[{rank:1,name:'Player <safe>',wins:2,matches:3,kills:40,deaths:20,you:true}]}});
      }
      const file={'main.js':'extension-main.js','settings.js':'settings-ui.js','extension.css':'extension.css','config.js':'extension-config.js','config':'extension-config.html'}[part]||'extension-main.html';
      return route.fulfill({path:path.join(__dirname,file),contentType:file.endsWith('.css')?'text/css':file.endsWith('.js')?'application/javascript':'text/html'});
    });
    let visits=0;
    const visit=()=>page.goto(`https://strike.test/?fixture=${++visits}#`+encodeURIComponent(JSON.stringify({mainToken:'fixture-token'})));
    await visit();await page.locator('.match').first().waitFor();
    assert.equal(await page.locator('#steamLogin').count(),0);
    assert.equal(new URL(page.url()).hash,'');
    assert.equal(await page.getByText('Help & status',{exact:true}).count(),0);
    assert.equal(await page.locator('.session-summary').count(),0);
    assert.equal(await page.locator('#netTime').textContent(),'−10m');
    assert.equal(await page.locator('#netTime').getAttribute('class'),'relief');
    fixture.netTimeSeconds=900;
    await page.locator('#refreshSession').click();await page.locator('#netTime.time-added').waitFor();
    assert.equal(await page.locator('#netTime').textContent(),'+15m');
    assert.equal(await page.locator('#netTime').evaluate(el=>getComputedStyle(el).color),'rgb(255, 146, 158)');
    fixture.netTimeSeconds=0;
    await page.locator('#refreshSession').click();await page.locator('#netTime').filter({hasText:'0m'}).waitFor();
    assert.equal(await page.locator('#netTime').getAttribute('class'),'');
    fixture.netTimeSeconds=null;
    await page.locator('#refreshSession').click();await page.locator('#netTime').filter({hasText:'—'}).waitFor();
    fixture.netTimeSeconds=-600;
    await page.locator('#refreshSession').click();await page.locator('#netTime.relief').waitFor();
    assert.equal(await page.locator('[name="preset"]').count(),0);
    assert.equal(await page.locator('#match-m2 .match-time').textContent(),'+16m');
    assert.equal(await page.locator('#match-m1 .match-time').textContent(),'−10m');
    assert.equal(await page.locator('.match-time small').count(),0);
    assert.equal(await page.locator('.match-art .map-icon').count(),2);
    assert.equal(await page.locator('.match-art .result-mark').count(),0);
    assert.equal(await page.locator('.match-art > :not(.map-icon)').count(),0);
    assert.equal(await page.locator('.session-role + .lock-type').textContent(),'Test Lock');
    for(const image of await page.locator('.match-art .map-icon img').all()){
      assert.match(await image.getAttribute('src'),/^https:\/\/raw\.githubusercontent\.com\/MurkyYT\/cs2-map-icons\/55d196b3ac675f84012a343b40bb6cfddba2f943\/images\/de_(mirage|inferno)\.png$/);
      assert.equal(await image.getAttribute('referrerpolicy'),'no-referrer');
      assert.ok(await image.evaluate(async img=>{await img.decode();return img.naturalWidth>0;}));
    }
    assert.match(await page.locator('.premier-rank').textContent(),/18,100/);
    assert.doesNotMatch(await page.locator('.competitive-ranks').textContent(),/Mirage|18,100/);
    assert.match(await page.locator('.competitive-ranks').textContent(),/Inferno.*Gold Nova II/);
    await page.locator('#match-m2 > summary').click();
    await page.getByText('Time change unconfirmed.',{exact:false}).waitFor();
    await page.locator('#match-m2 > summary').click();
    assert.match(await page.locator('#lockTime').textContent(),/^1d 01:01:/);
    assert.equal(await page.locator('.holder-profiles').count(),0);
    const before=await page.locator('#lockTime').textContent();
    await page.clock.fastForward(2000);
    assert.notEqual(await page.locator('#lockTime').textContent(),before);
    await page.locator('#match-m1 > summary').click();
    await page.getByText('Keyholder Co-Op verified',{exact:true}).waitFor();
    assert.equal(await page.locator('.round-detail:visible').count(),0);
    await page.getByRole('button',{name:'Round 1',exact:true}).click();
    assert.equal(await page.locator('.killfeed li:visible').count(),3);
    assert.match(await page.locator('.killfeed').textContent(),/You <safe>.*−165s.*\+40s/s);
    assert.equal(await page.locator('safe').count(),0);
    await page.getByRole('button',{name:'Replay',exact:true}).click();
    assert.equal(await page.locator('.killfeed li:visible').count(),0);
    await page.clock.fastForward(750);
    assert.equal(await page.locator('.killfeed li:visible').count(),1);
    await page.getByRole('button',{name:'Pause',exact:true}).click();
    await page.getByRole('button',{name:'Next',exact:true}).click();
    assert.equal(await page.locator('.killfeed li:visible').count(),2);
    await page.getByRole('button',{name:'Round 2',exact:true}).click();
    await page.getByText('Event replay is unavailable for this older demo.',{exact:true}).waitFor();
    assert.equal(await page.locator('.killfeed').count(),0);
    await page.getByRole('button',{name:'Round 1',exact:true}).click();
    await page.locator('#refreshSession').click();
    await page.locator('[data-round="0"][aria-pressed="true"]').waitFor();
    await page.screenshot({path:path.join(output,'desktop.png'),fullPage:true});
    await page.locator('#openSettings').click();
    assert.equal(await page.locator('.feed').isVisible(),false);
    assert.equal(await page.locator('.site-footer').isVisible(),false);
    assert.equal(await page.locator('#settingsForm input[type="number"],#settingsForm select').count(),0);
    assert.equal(await page.locator('#settingsForm [name="enabledModes"]').count(),8);
    assert.ok(await page.locator('#connectionSection').isVisible());
    assert.equal(await page.locator('#notificationsForm [name="enabled"]').isChecked(),false);
    await page.locator('#notificationsForm [name="enabled"]').check();
    await page.locator('#notificationsForm [name="discreet"]').uncheck();
    await page.locator('[name="bombEnabled"]').uncheck();
    await page.locator('#notificationsForm button[type="submit"]').click();
    await page.getByText('Saved.',{exact:true}).waitFor();
    assert.equal(fixture.notifications.enabled,true);
    assert.equal(await page.locator('[name="bombEnabled"]').isChecked(),false);
    await page.locator('#checkBot').click();await page.getByText('Friends. Ready to send.',{exact:true}).waitFor();
    assert.equal(await page.locator('a[href="steam://run/730"]').textContent(),'Get ↗');
    await page.locator('[name="kickPenaltyEnabled"]').uncheck();
    await page.locator('#refreshSession').click();
    assert.equal(await page.locator('[name="kickPenaltyEnabled"]').isChecked(),false);
    await page.locator('#settingsForm button').click();
    await page.getByText('Saved.',{exact:true}).waitFor();assert.equal(saved,1);
    await page.screenshot({path:path.join(output,'settings.png'),fullPage:true});
    await page.locator('#closeSettings').click();
    for(const width of [390,320]){
      await page.setViewportSize({width,height:844});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      assert.equal((await page.locator('#openSettings').boundingBox()).y,(await page.locator('#refreshSession').boundingBox()).y);
      await page.screenshot({path:path.join(output,`mobile-${width}.png`),fullPage:true});
      await page.locator('#openSettings').click();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await page.locator('#closeSettings').click();
    }
    fixture.lock.isTestLock=false;
    await page.locator('#refreshSession').click();await page.getByText('Standard Lock',{exact:true}).waitFor();
    assert.equal(await page.locator('.test-lock').count(),0);
    fixture.lock.isTestLock=null;
    await page.locator('#refreshSession').click();await page.locator('.lock-type').waitFor({state:'detached'});
    fixture.role='keyholder';fixture.selfLock=false;fixture.lock.keyholder={username:'Holder'};fixture.auth.signedIn=false;fixture.identity.steamId=null;
    await visit();await page.locator('#steamLogin').waitFor();assert.equal(await page.locator('#matchSetup').count(),0);
    assert.equal(await page.locator('#notificationsForm').count(),0);
    fixture.auth.signedIn=true;fixture.identity.steamId='76561198000000002';await page.locator('#refreshSession').click();await page.locator('#steamLogin').waitFor({state:'detached'});
    fixture.holderLinks={steam:'https://steamcommunity.com/profiles/76561198000000002',chaster:'https://chaster.app/user/Holder',omerta:'https://omerta.chat/?id=42'};
    fixture.lock.timer={state:'frozen',remainingSeconds:90061};
    await page.locator('#refreshSession').click();await page.locator('.holder-profiles').waitFor();
    assert.equal(await page.locator('.holder-profiles a').count(),3);
    assert.equal(await page.locator('#lockTimeNote').textContent(),'Frozen');
    const frozen=await page.locator('#lockTime').textContent();await page.clock.fastForward(2000);
    assert.equal(await page.locator('#lockTime').textContent(),frozen);
    for(const width of [320,390,1280]){
      await page.setViewportSize({width,height:850});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await page.screenshot({path:path.join(output,`holder-${width}.png`),fullPage:true});
    }
    fixture.lock.timer={state:'hidden',remainingSeconds:null};
    fixture.holderLinks.omerta=null;
    await page.locator('#openSettings').click();
    await page.locator('[name="hostageEnabled"]').uncheck();
    await page.locator('#refreshSession').click();await page.locator('#lockTime').filter({hasText:'Hidden'}).waitFor({state:'attached'});
    assert.equal(await page.locator('[name="hostageEnabled"]').isChecked(),false);
    await visit();await page.getByRole('timer').filter({hasText:'Hidden'}).waitFor();
    assert.equal(await page.locator('.holder-profiles a').count(),2);
    await page.locator('#leaderboardSection summary').click();await page.getByText('Player <safe> · You',{exact:true}).waitFor();
    assert.equal(await page.locator('safe').count(),0);
    failureStatus=401;
    await page.locator('#refreshSession').click();
    await page.getByText('Reopen Chaster-Strike from your lock.',{exact:true}).waitFor();
    assert.equal(await page.locator('#lockTime').textContent(),'Updating…');
    assert.equal(await page.locator('.match').count(),2);
    failureStatus=0;
    await page.locator('#refreshSession').click();
    await page.locator('#refreshState').filter({hasText:'Reopen'}).waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
    fixture.selfLock=true;fixture.role='wearer';delete fixture.lock.keyholder;
    fixture.analyses=Array.from({length:9},(_,i)=>({id:`page-${i+1}`,mapName:'de_mirage',analyzedAt:'2026-09-28T01:00:00Z',actionStatus:'applied',appliedActions:[],stats:{kills:i,deaths:2,assists:1}}));
    await visit();await page.locator('#match-page-1').waitFor();
    assert.equal(await page.locator('.match').count(),4);
    assert.equal(await page.locator('#previousMatches').isDisabled(),true);
    assert.equal(await page.locator('#nextMatches').isDisabled(),false);
    assert.match(await page.locator('.history-page').textContent(),/1–4 of 9.*Page 1 \/ 3/);
    assert.equal(await page.locator('#rankSection').getAttribute('open'),null);
    for(const [width,height] of [[1280,720],[390,844],[320,844]]){
      await page.setViewportSize({width,height});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),'No outer page scrolling');
      assert.ok(await page.locator('#app').evaluate(el=>el.scrollHeight<=el.clientHeight+1),'Collapsed four-match overview fits without scrolling');
      await page.screenshot({path:path.join(output,`pagination-${width}.png`),fullPage:true});
    }
    await page.locator('#nextMatches').click();
    assert.deepEqual(await page.locator('.match').evaluateAll(rows=>rows.map(row=>row.id)),['match-page-5','match-page-6','match-page-7','match-page-8']);
    await page.locator('#refreshSession').click();await page.locator('#match-page-5').waitFor();
    assert.match(await page.locator('.history-page').textContent(),/Page 2 \/ 3/);
    await page.locator('#nextMatches').click();
    assert.equal(await page.locator('.match').count(),1);
    assert.equal(await page.locator('#nextMatches').isDisabled(),true);
    assert.match(await page.locator('.history-page').textContent(),/9–9 of 9/);
    await page.locator('#openSettings').click();await page.locator('[name="bombEnabled"]').check();
    await page.locator('#closeSettings').click();await page.locator('#previousMatches').click();
    await page.locator('#openSettings').click();
    assert.equal(await page.locator('[name="bombEnabled"]').isChecked(),true,'Pagination preserves unsaved settings');
    await page.locator('#closeSettings').click();
    await visit();await page.locator('#match-page-1').waitFor();
    await page.locator('#nextMatches').click();await page.locator('#nextMatches').click();
    fixture.analyses=fixture.analyses.slice(0,1);
    await page.locator('#refreshSession').click();await page.locator('#match-page-1').waitFor();
    assert.match(await page.locator('.history-page').textContent(),/Page 1 \/ 1/);
    assert.equal(await page.locator('#nextMatches').isDisabled(),true);
    fixture.analyses=[];await page.locator('#refreshSession').click();await page.locator('.feed-empty').waitFor();
    assert.equal(await page.locator('.history-pagination').count(),0);
    await page.goto('https://strike.test/config#'+encodeURIComponent(JSON.stringify({partnerConfigurationToken:'configuration-fixture'})));
    await page.locator('#configForm').waitFor();
    assert.equal(await page.locator('#preset').count(),0);
    await page.getByText('Save to enable the new rules for future analyses.',{exact:false}).waitFor();
    await page.evaluate(()=>dispatchEvent(new MessageEvent('message',{origin:'https://chaster.app',data:JSON.stringify({type:'chaster',event:'partner_configuration_save'})})));
    await page.getByText('Saved.',{exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.deepEqual(errors,[]);
    console.log('Browser checks passed: live/hidden/frozen timers, verified profile links, linked/unlinked accounts, wearer/holder, settings persistence, feed, escaped leaderboard, 320px/390px/1280px layouts. Screenshots: '+output);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
