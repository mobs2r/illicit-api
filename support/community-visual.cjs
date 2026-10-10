// Optional browser QA: NODE_PATH must include Playwright; local server on PORT.
const { chromium }=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' })});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('http://127.0.0.1:32177/',async r=>{
      const response=await r.fetch();let body=await response.text();
      body=body.replace('    function switchTab(tabName, options = {}) {',`    window.__communityQa = {switchTab,renderPlayerList,openPublicProfile,closePublicProfile,activateArcadePanel,setPlayers(p){allPlayersData=p;},setUser(p){currentUser=p;}};
    function switchTab(tabName, options = {}) {`);
      await r.fulfill({response,body});
    });
    const player={steam_id:'qa-player',uid:42,username:'Night Reader',avatar:'https://avatars.steamstatic.com/fe/fef49e7fa7e1997310d705b2a6158ff8dc1cdfeb_full.jpg',balance:426.5,b1_count:24,sar_level:12,coin_bonus_percent:3.6,profile_name_color:'#ec9279',profile_name_font:'default',profile_tagline:'One coin, many worlds.',joined_at:'2026-08-01',profile_bio:'Building small worlds, one pixel at a time.',profile_cover:'aurora'};
    await page.route('**/api/public/profile/**',r=>r.fulfill({json:{player,stats:{typing_runs:12,typing_best_wpm:96,typing_average_accuracy:98.4,chess_games:6,chess_wins:3,chess_draws:1,place_pixels:124},privacy:{publicActivity:true,publicInventory:false},identities:[],inventory:[],loadout:{},presence:{}}}));
    await page.route('**/api/public/leaderboard*',r=>r.fulfill({json:[player,{...player,steam_id:'qa-2',uid:43,username:'SomeKindOfMonstr',balance:690}]}));
    await page.route('**/api/library/*/metadata',r=>r.fulfill({json:{description:'Build, explore, and survive in a block-built world.',developer:'Mojang Studios',genres:['Sandbox','Survival'],source:'Minecraft',sourceUrl:'https://www.minecraft.net/',videos:[{youtube:'MmB9b5njVbA'}],screenshots:[]}}));
    await page.goto(process.env.QA_URL||'http://127.0.0.1:32177/',{waitUntil:'domcontentloaded'});
    await page.waitForTimeout(1200);
    console.log('startup errors',errors);
    await page.evaluate(()=>{
      document.querySelectorAll('.modal,.intro-overlay,.age-gate-overlay').forEach(el=>el.style.display='none');
      if(typeof hasSeenWelcome!=='undefined')hasSeenWelcome=true;
    });
    await page.evaluate(p=>{__communityQa.setPlayers([p,{...p,steam_id:'qa-2',uid:43,username:'SomeKindOfMonstr',balance:690}]);__communityQa.switchTab('profiles');__communityQa.renderPlayerList();},player);
    await page.waitForTimeout(300);
    await page.waitForFunction(()=>document.querySelectorAll('#allPlayersList [data-player-index]').length===2);
    await page.screenshot({path:path.resolve('qa-profiles.png')});
    await page.evaluate(p=>__communityQa.openPublicProfile(p),player);
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#standardLeaderboardPanel').isVisible(),false);
    assert.equal(await page.locator('.public-profile-page').isVisible(),true);
    await page.screenshot({path:path.resolve('qa-profile.png')});
    await page.locator('[data-profile-tab=stats]').click({force:true});
    assert.equal(await page.locator('.profile-records h3').count(),3);
    await page.route('**/api/settings',r=>r.request().method()==='POST'?r.fulfill({json:{success:true}}):r.continue());
    await page.evaluate(p=>{localStorage.setItem('crabcoin_token','local-qa-only');__communityQa.setUser({steamId:p.steam_id,username:p.username,uid:p.uid});return __communityQa.openPublicProfile(p);},player);
    await page.locator('[data-profile-tab=appearance]').click({force:true});
    await page.locator('#profileAppearanceForm [name=tagline]').fill('A fresh chapter.');
    await page.locator('#profileAppearanceForm [name=cover]').selectOption('grid');
    await page.locator('#profileAppearanceForm [type=submit]').click({force:true});
    await page.waitForFunction(()=>document.querySelector('#profileAppearanceStatus').textContent==='Saved.');
    assert.equal(await page.locator('.public-profile-page').getAttribute('data-cover'),'grid');
    await page.evaluate(()=>{__communityQa.setUser(null);localStorage.removeItem('crabcoin_token');});
    await page.evaluate(()=>{__communityQa.closePublicProfile();__communityQa.switchTab('games');__communityQa.activateArcadePanel('libraryPanel');});
    await page.waitForTimeout(300);
    assert.ok(await page.locator('#libraryPanel [data-game-tile]').count()>=21);
    await page.screenshot({path:path.resolve('qa-library.png')});
    await page.evaluate(()=>showGameDetail('minecraft'));
    await page.waitForTimeout(200);
    assert.ok(await page.locator('.library-media-choice').count()>=3);
    assert.equal(await page.locator('.library-media-choice span').count(),0,'Media thumbnails have no visible captions');
    assert.equal(await page.locator('#libraryMediaStage iframe').count(),1,'Trailer is embedded automatically');
    assert.ok((await page.locator('#libraryMediaRail').boundingBox()).height < 110);
    await page.screenshot({path:path.resolve('qa-library-detail.png')});
    await page.locator('.library-media-choice[data-media-kind=video]').first().click({force:true});
    assert.equal(await page.locator('#libraryMediaStage iframe').count(),1);
    await page.evaluate(()=>__communityQa.switchTab('profiles'));
    assert.equal(await page.locator('#libraryMediaStage iframe').count(),0);
    for(const [width,height] of [[900,700],[390,844]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>{__communityQa.switchTab('games');__communityQa.activateArcadePanel('libraryPanel');});
      await page.waitForTimeout(100);
      const dims=await page.locator('#libraryPanel').evaluate(e=>({scroll:e.scrollWidth,width:e.clientWidth}));
      assert.ok(dims.scroll<=dims.width+2,JSON.stringify(dims));
      await page.screenshot({path:path.resolve(`qa-library-${width}.png`)});
    }
    console.log('runtime errors',errors);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
