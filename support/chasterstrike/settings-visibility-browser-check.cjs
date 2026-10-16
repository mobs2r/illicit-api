'use strict';
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const {normalizeExtensionConfiguration}=require('./extension');

(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'})});
  try {
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const fixture={auth:{signedIn:true},role:'wearer',selfLock:false,
      identity:{steamId:'76561198000000001',wearerLinked:true,holderLinked:true,steamProfile:{profileUrl:'https://steamcommunity.com/profiles/76561198000000001',username:'Steam Player',avatarUrl:'https://strike.test/bot-avatar.png'}},
      holderLinks:{chaster:'https://chaster.app/user/Holder',steam:'https://steamcommunity.com/profiles/76561198000000002'},holderSteamProfile:{profileUrl:'https://steamcommunity.com/profiles/76561198000000002',username:'Steam Holder',avatarUrl:'https://strike.test/bot-avatar.png'},
      lock:{title:'Test',wearer:{username:'Wearer',avatarUrl:'https://strike.test/bot-avatar.png'},keyholder:{username:'Holder',avatarUrl:'https://strike.test/bot-avatar.png'},status:'locked',timer:{state:'active',remainingSeconds:7200},elapsed:{state:'running',seconds:86400}},netTimeSeconds:600,
      session:{config:normalizeExtensionConfiguration({})},
      analyses:[{id:'wingman',mapName:'de_inferno',actionStatus:'applied',stats:{rank:{mode:'wingman',value:0},breakdown:[{label:'MATCH · 7 assists',seconds:-315},{label:'MATCH · Win reward',seconds:-1800},{label:'RANK · Premier · 1.20× penalties',seconds:60}],rounds:[{n:1,events:[]}] }},
        {id:'competitive',mapName:'de_mirage',actionStatus:'applied',stats:{rank:{mode:'competitive',value:12}}},
        {id:'unknown',mapName:'de_dust2',actionStatus:'applied',stats:{}}],
      readiness:{matchHistoryConnected:true,resolverOnline:true,automationEnabled:true},
      notifications:{enabled:true,discreet:false,performance:true,available:true,xReports:{dm:false,public:false,available:true,linked:false,canPublish:true,deliveries:[]},bot:{online:true,autoAccept:true,level:13,friendCount:27,friendCapacity:315,avatarUrl:'https://strike.test/bot-avatar.png'}}};
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),part=url.pathname.split('/').pop();
      if(url.hostname!=='strike.test')return route.abort();
      if(part==='bot-avatar.png')return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#786da6"/></svg>'});
      if(part==='check')return route.fulfill({json:{status:'ready',bot:{...fixture.notifications.bot,friendCount:28}}});
      if(part==='community'){
        const body=route.request().postDataJSON();
        return route.fulfill({json:{hasNext:!body.page,items:Array.from({length:5},(_,i)=>({id:'community-'+((body.page||0)*5+i),mapName:['de_mirage','de_inferno','de_overpass'][i%3],gameMode:i%2?'wingman':'premier',displayName:i===4?null:'Public <Player>',steamUrl:i===4?null:'https://steamcommunity.com/profiles/76561198000000001',rank:i===4?null:i%2?{mode:'wingman',value:0}:{mode:'premier',value:8464},result:['win','loss','tie'][i%3],roundsWon:13,roundsLost:9,kills:24,deaths:15,assists:7,headshots:12,mvps:3,clutchesWon:1,analyzedAt:'2026-09-30T18:00:00Z'}))}});
      }
      if(part==='leaderboard')return route.fulfill({json:{leaderboard:[{rank:1,name:'Wearer',wins:3,matches:4,kills:50,deaths:20}]}});
      if(part==='configuration')return route.fulfill({json:{config:fixture.session.config}});
      if(part==='match-leaderboard')return route.fulfill({json:{players:[{rank:1,name:'Player <One>',kills:12,deaths:3,assists:2,you:true,steamUrl:'https://steamcommunity.com/profiles/76561198000000001',chasterShared:true,chasterUrl:'https://chaster.app/user/Wearer',timer:{state:'frozen',remainingSeconds:3600}},{rank:2,name:'Unlinked',kills:1,deaths:2,assists:0,steamUrl:'https://steamcommunity.com/profiles/76561198000000002',chasterShared:false}]}});
      if(url.pathname.startsWith('/api/'))return route.fulfill({json:fixture});
      const file={'main.js':'extension-main.js','experience.js':'experience-ui.js','insights.js':'insights-ui.js','daily-tasks.js':'daily-tasks-ui.js','settings.js':'settings-ui.js','config.js':'extension-config.js','config':'extension-config.html',
        'premier-art.js':'premier-art.js','premier-badge.js':'premier-badge.js',
        'extension.css':'extension.css'}[part]||'extension-main.html';
      return route.fulfill({path:path.join(__dirname,file),
        contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html'});
    });
    for(const [role,selfLock,editable] of [['wearer',false,false],['keyholder',false,true],['wearer',true,true]]){
      Object.assign(fixture,{role,selfLock});
      await page.goto(`https://strike.test/?role=${role}&selfLock=${selfLock}#`+encodeURIComponent(JSON.stringify({mainToken:'fixture-token'})));
      assert.equal(await page.locator('.lock-heading h2').textContent(),`Welcome, ${role==='keyholder'?'Holder':'Wearer'}!`);
      await page.locator('#openSettings').click();
      assert.deepEqual(await page.locator('.listing-rank').allTextContents(),['',''],'Rank listings are icon-only');
      assert.equal(await page.locator('.match-rank').count(),0,'No duplicate expanded rank');
      assert.equal(await page.locator('.scoring-preview').isVisible(),true,'Wearer can read the contract');
      assert.equal(await page.locator('.site-footer').isVisible(),true,'Footer remains visible in settings');
      assert.equal(await page.locator('.footer-credit a').getAttribute('href'),'https://chaster.app/user/mobs2r');
      assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
      if(editable){
        await page.locator('[name="topFraggerEnabled"]').uncheck();
        assert.doesNotMatch(await page.locator('.scoring-preview').textContent(),/Top Fragger/);
        await page.locator('[name="bottomFraggerEnabled"]').check();
        assert.match(await page.locator('.scoring-preview').textContent(),/Bottom Fragger\+20m/);
        await page.locator('[name="dailyTask_kills"]').check();
        assert.match(await page.locator('.scoring-preview').textContent(),/Kills ×1 · Missed\+5m/);
      }
      assert.equal(await page.locator('#match-wingman .listing-rank img').getAttribute('alt'),'Wingman · Unranked');
      assert.equal(await page.locator('#match-unknown .listing-rank,#match-unknown .match-rank').count(),0,'Missing ranks are not invented');
      assert.equal(await page.locator('#settingsForm').count(),editable?1:0,`${role}, selfLock=${selfLock}`);
      assert.equal(await page.locator('#settingsForm [value="rush"]').count(),0);
      assert.equal(await page.locator('#notificationsForm').isVisible(),true,'Personal preferences remain available');
      assert.equal(await page.locator('.steam-level').textContent(),'13');
      assert.match(await page.locator('.bot-capacity').textContent(),/27 \/ 315/);
      assert.equal(await page.locator('.bot-setting .profile-avatar img').evaluate(img=>img.complete&&img.naturalWidth>0),true);
      assert.equal(await page.locator('#checkBot').count(),0);
      assert.doesNotMatch(await page.locator('.bot-setting').textContent(),/Steam level|Check|Add ↗/);
      assert.equal(await page.locator('.bot-setting .profile-link').getAttribute('href'),'https://steamcommunity.com/id/ChasterStrike/');
      assert.equal(await page.locator('.player-setting .profile-link strong').textContent(),role==='keyholder'?'Holder':'Wearer');
      assert.equal(await page.locator('.player-setting .settings-steam-profile').getAttribute('href'),fixture.identity.steamProfile.profileUrl);
      assert.equal(await page.locator('.player-setting .settings-steam-profile img').count(),1,'Steam avatar');
      assert.equal(await page.locator('.holder-setting').count(),role==='wearer'&&!selfLock?1:0);
      if(role==='wearer'&&!selfLock)assert.equal(await page.locator('.holder-setting .settings-steam-profile').getAttribute('href'),fixture.holderSteamProfile.profileUrl);
      assert.equal(await page.locator('#profileRelief').textContent(),'+10m');
      assert.equal(await page.locator('#profileRelief').getAttribute('class'),'time-added');
      assert.match(await page.locator('#profileRemaining').textContent(),/0[12]:[0-5][0-9]:[0-5][0-9]/);
      assert.equal(await page.locator('#matchSetup').count(),role==='wearer'?1:0,'Wearer retains Steam history controls');
      await page.locator('#closeSettings').click();
      await page.locator('#match-wingman > summary').click();
      await page.locator('#match-wingman .match-roster table').waitFor();
      assert.match(await page.locator('#match-wingman .match-roster').textContent(),/Player <One> \(You\)/);
      assert.equal(await page.locator('#match-wingman .roster-pills a').count(),2);
      assert.match(await page.locator('#match-wingman .roster-pills').first().textContent(),/Connected❄ 01:00:00/);
      assert.match(await page.locator('#match-wingman .match-roster').textContent(),/Null/);
      assert.match(await page.locator('#match-wingman .breakdown').textContent(),/7 Assists.*Win Reward.*1.20× Penalties/);
      await page.locator('#match-wingman [data-round]').click();
      assert.equal((await page.locator('#match-wingman .feed-filter').textContent()).trim(),'Relief');
      await page.locator('#match-wingman > summary').click();
      await page.locator('#refreshSession').click();
      await page.locator('#openSettings').click();
      assert.equal(await page.locator('#settingsForm').count(),editable?1:0,'Refresh preserves role visibility');
      await page.locator('#closeSettings').click();
      await page.locator('#openCommunity').click();
      await page.locator('.community-match').first().waitFor();
      assert.equal(await page.locator('.community-match').count(),5);
      assert.equal(await page.locator('[data-community-kind],#communityContent table').count(),0,'One feed, no ranking tabs or tables');
      assert.equal(await page.locator('.community-player').first().locator('a').textContent(),'Public <Player>');
      assert.equal(await page.locator('.community-player').first().locator('a').getAttribute('href'),'https://steamcommunity.com/profiles/76561198000000001');
      assert.equal(await page.locator('.community-player').first().locator('player').count(),0,'Player name is escaped');
      assert.equal(await page.locator('.community-player .rating-badge').count(),2);
      assert.equal(await page.locator('.community-player .official-rank').count(),2);
      assert.equal(await page.locator('.community-player').last().textContent(),'Anonymous');
      assert.match(await page.locator('.community-people').textContent(),/Holder/);
      assert.match(await page.locator('.community-result').first().textContent(),/WIN13 \/ 9/);
      assert.equal(await page.locator('.site-footer').isVisible(),true);
      await page.locator('#communityNext').click();
      await page.locator('[data-feed-id="community-5"]').waitFor();
      await page.locator('#closeCommunity').click();
    }
    Object.assign(fixture,{role:'wearer',selfLock:false});
    await page.goto('https://strike.test/?test=held#'+encodeURIComponent(JSON.stringify({mainToken:'fixture-token'})));
    // Standalone screenshots emulate the Chaster backdrop; iframe transparency has its own paint test.
    await page.addStyleTag({content:'html {background:linear-gradient(#353145,#272533)}'});
    for(const width of [1280,390]){
      await page.setViewportSize({width,height:850});
      await page.evaluate(()=>document.fonts.ready);
      const bounds=await page.locator('.footer-brands').evaluate(el=>{
        const [a,x,b]=[...el.children].map(node=>node.getBoundingClientRect());
        return {left:x.left+x.width/2-a.right,right:b.left-x.left-x.width/2,overflow:document.documentElement.scrollWidth>innerWidth};
      });
      assert.ok(Math.abs(bounds.left-bounds.right)<1,'Cross centered between logos');
      assert.equal(bounds.overflow,false);
      await page.screenshot({path:path.join(os.tmpdir(),`strike-layout-${width}.png`)});
      await page.locator('#openSettings').click();
      const layout=await page.locator('#notificationsForm').evaluate(form=>{
        const bot=form.querySelector('.settings-profiles').getBoundingClientRect(),cards=form.querySelector('[name="enabled"]').closest('label').getBoundingClientRect();
        const toggles=[...form.querySelectorAll('.notification-toggles label')].map(el=>el.getBoundingClientRect().width);
        return {above:bot.bottom<=cards.top,equal:Math.max(...toggles)-Math.min(...toggles)<1,overflow:form.scrollWidth>form.clientWidth};
      });
      assert.deepEqual(layout,{above:true,equal:true,overflow:false});
      const pair=await page.locator('.settings-profiles').evaluate(el=>{const [bot,player]=[...el.children].map(n=>n.getBoundingClientRect());return {equal:Math.abs(bot.width-player.width)<1,sideBySide:Math.abs(bot.top-player.top)<1};});
      assert.deepEqual(pair,{equal:true,sideBySide:width>700});
      const settingsScroll=await page.locator('#app').evaluate(app=>{
        const section=app.querySelector('#connectionSection');
        return {scrollable:app.scrollHeight>app.clientHeight,overflow:getComputedStyle(app).overflowY,contentFits:section.scrollHeight<=section.clientHeight+1,horizontalOverflow:app.scrollWidth>app.clientWidth};
      });
      assert.deepEqual(settingsScroll,{scrollable:true,overflow:'auto',contentFits:true,horizontalOverflow:false},'The full settings menu uses the keyboard-scrollable app surface without clipping its content');
      await page.locator('#app').press('PageDown');
      await page.waitForTimeout(100);
      assert.ok(await page.locator('#app').evaluate(app=>app.scrollTop>0),'Page Down scrolls the focused settings menu');
      assert.equal(await page.locator('#xReportsForm').count(),1,'Xwitter settings are part of the reachable menu');
      assert.equal(await page.locator('#xReportsForm a.button.secondary').getAttribute('href'),'https://omerta.chat/?settings=connections&provider=x','Xwitter link opens the exact Omerta Connections destination');
      await page.screenshot({path:path.join(os.tmpdir(),`strike-bot-settings-${width}.png`),animations:'disabled'});
      await page.locator('#closeSettings').click();
      await page.locator('#openCommunity').click();
      await page.locator('.community-match').first().waitFor();
      assert.equal(await page.locator('#communitySection').evaluate(el=>el.scrollWidth>el.clientWidth),false,'Feed fits on mobile');
      await page.screenshot({path:path.join(os.tmpdir(),`strike-community-${width}.png`),animations:'disabled'});
      await page.locator('#closeCommunity').click();
    }
    fixture.holderSteamProfile=null;
    await page.goto('https://strike.test/?test=unlinkedholder#'+encodeURIComponent(JSON.stringify({mainToken:'fixture-token'})));await page.locator('#openSettings').click();
    assert.equal(await page.locator('.holder-setting').count(),1);
    assert.equal(await page.locator('.holder-setting .settings-steam-profile').count(),0);
    fixture.lock.timer={state:'hidden',remainingSeconds:null};
    await page.goto('https://strike.test/?test=hidden#'+encodeURIComponent(JSON.stringify({mainToken:'fixture-token'})));await page.locator('#openSettings').click();
    assert.equal(await page.locator('#profileRemaining .timer-eye-off').count(),1);
    assert.equal(await page.locator('#profileRemaining').textContent(),'Hidden');
    fixture.lock.timer={state:'frozen',remainingSeconds:3600};
    await page.goto('https://strike.test/?test=frozen#'+encodeURIComponent(JSON.stringify({mainToken:'fixture-token'})));await page.locator('#openSettings').click();
    assert.equal(await page.locator('#profileRemaining .timer-frozen-visual').count(),1);
    fixture.auth.signedIn=false;
    await page.goto('https://strike.test/?test=signedout#'+encodeURIComponent(JSON.stringify({mainToken:'fixture-token'})));await page.locator('#openSettings').click();
    assert.equal(await page.locator('.player-setting').count(),0,'No connected profile when signed out');
    await page.locator('#closeSettings').click();
    await page.emulateMedia({reducedMotion:'no-preference'});
    assert.equal(await page.locator('.feed .match').first().evaluate(el=>getComputedStyle(el).animationName),'strike-enter');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await page.locator('.feed .match').first().evaluate(el=>getComputedStyle(el).animationName),'none');
    assert.equal(await page.locator('#openSettings').evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
    await page.goto('https://strike.test/config#'+encodeURIComponent(JSON.stringify({partnerConfigurationToken:'fixture-token'})));
    await page.locator('#configForm').waitFor();
    assert.match(await page.locator('.scoring-preview').textContent(),/Top Fragger/);
    await page.locator('[name="topFraggerEnabled"]').uncheck();
    await page.locator('[name="bottomFraggerEnabled"]').check();
    assert.doesNotMatch(await page.locator('.scoring-preview').textContent(),/Top Fragger/);
    assert.match(await page.locator('.scoring-preview').textContent(),/Bottom Fragger\+20m/);
    await page.locator('[name="bombEnabled"]').uncheck();
    assert.doesNotMatch(await page.locator('.scoring-preview').textContent(),/Bomb Plant|Bomb Defuse/);
    assert.equal(await page.locator('.footer-credit a').getAttribute('href'),'https://chaster.app/user/mobs2r');
    assert.deepEqual(errors,[]);
    console.log('Browser checks passed: role visibility, unclipped keyboard-scrollable settings, readable ranks, X Connections link, Rush removed, in-app leaderboard pagination, escaped names, centered footer and mobile layout.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
