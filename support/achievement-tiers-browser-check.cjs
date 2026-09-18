// Isolated presentation QA using the real reward renderer and styles. No network,
// real account, or economy writes. Run optionally with PLAYWRIGHT_MODULE set.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {dailyCatalog,achievements}=require('./rewards');
const source=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const styles=[...source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(match=>match[1]).join('\n');
const renderer=source.slice(source.indexOf("    let rewardsSection = 'daily';"),source.indexOf('    function renderDailyBoardState('));
const handler=source.slice(source.indexOf('    function handleDailyBoardAction('),source.indexOf('    function arcadePanelRouteValue('));
const period='2026-09-13';
const state={period,reset_at:new Date(Date.now()+3600000).toISOString(),quests:dailyCatalog('fixture',period).map(row=>({...row,kind:'daily',period,progress:row.id==='v1.checkin'?1:0,completed:row.id==='v1.checkin',claimed:false})),achievements:achievements.map(row=>({...row,kind:'achievement',period:'lifetime',progress:['v1.reaction','v1.hello'].includes(row.id)?row.target:0,completed:['v1.reaction','v1.hello'].includes(row.id),claimed:row.id==='v1.hello'}))};
const scaffold=`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}</style></head><body style="display:block;box-sizing:border-box;margin:0;padding:20px 12px;background:#100f0e;overflow:auto;height:auto;min-height:100vh"><main class="omerta-rewards" id="dailyBoardContent"></main><script>
let dailyBoardData=null,claims=[];
const escapeHtml=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const formatDailyBoardCoins=value=>String(Number(value)||0),dailyBoardCountdown=()=>'01:00:00';
function renderHomeProfile(){} function startDailyBoardCountdown(){}
function claimDailyQuest(id,button){claims.push({id,kind:button.dataset.rewardKind,period:button.dataset.period});const data=JSON.parse(JSON.stringify(dailyBoardData));data.achievements.find(row=>row.id===id).claimed=true;renderDailyBoard(data);}
${renderer}\n${handler}
document.getElementById('dailyBoardContent').addEventListener('click',handleDailyBoardAction);
renderDailyBoard(${JSON.stringify(state)});
</script></body></html>`;
(async()=>{
 const browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>route.abort());
  await page.setContent(scaffold);
  assert.equal(await page.locator('.reward-row').count(),state.quests.length);
  assert.equal(await page.locator('.achievement-tiers').count(),0);
  await page.locator('[data-section="achievement"]').click();
  assert.equal(await page.locator('.reward-row').count(),state.achievements.length);
  assert.equal(await page.locator('.achievement-group').count(),6);
  assert.equal(await page.locator('.achievement-tiers button').count(),7);
  const widths=[1440,900,390];
  for(const width of widths){
   await page.setViewportSize({width,height:1000});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`page overflow at ${width}`);
   const clipped=await page.locator('.achievement-tiers button').evaluateAll(elements=>elements.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.textContent));
   assert.deepEqual(clipped,[],`clipped tier labels at ${width}`);
   if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,`achievements-${width}.png`)});
  }
  const diamond=page.locator('.achievement-tiers [data-achievement-tier="diamond"]');
  await diamond.focus();await page.keyboard.press('Enter');
  assert.equal(await page.locator('.reward-row').count(),2);
  assert.equal(await diamond.getAttribute('aria-pressed'),'true');
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.achievementTier),'diamond');
  await page.locator('[data-section="daily"]').click();assert.equal(await page.locator('.reward-row').count(),state.quests.length);
  await page.locator('[data-section="achievement"]').click();assert.equal(await page.locator('.reward-row').count(),2);
  await page.locator('.achievement-tiers [data-achievement-tier="iron"]').click();
  const claim=page.locator('[data-quest-id="v1.reaction"]');
  await claim.focus();await page.keyboard.press('Enter');
  assert.equal(await claim.textContent(),'Claimed');assert.ok(await claim.isDisabled());
  assert.deepEqual(await page.evaluate(()=>claims),[{id:'v1.reaction',kind:'achievement',period:'lifetime'}]);
  assert.equal(await page.evaluate(()=>document.activeElement.className),'reward-row');
  await page.locator('.achievement-tiers [data-achievement-tier="all"]').click();
  await page.evaluate(()=>{document.body.classList.add('omerta-light-mode');document.body.style.background='';});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS,'achievements-390-light.png')});
  assert.deepEqual(errors,[]);
  console.log(`PASS: six difficulty tiers, all ${state.achievements.length} eligible records, 1440/900/390 layouts, keyboard filter/claim focus, unchanged daily rows, isolated claim contract, light theme, no page errors`);
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
