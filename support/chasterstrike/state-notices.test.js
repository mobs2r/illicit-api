'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const ui=require('./experience-ui'),{publicMainSession}=require('./extension');
const source={role:'wearer',userId:'wearer',session:{sessionId:'session',lock:{user:{_id:'wearer'},keyholder:{_id:'holder'}}},lockForUser:{isAllowedToViewTime:true,isFrozen:true,frozenAt:'2026-10-01T12:00:00Z',endDate:'2026-10-02T12:00:00Z'}};
test('previously configured history never returns to onboarding when Steam rejects the connection',()=>{
  const data=publicMainSession(source,[],{auth:{signedIn:true},readiness:{matchHistoryConfigured:true,matchHistoryConnected:false,connectionError:'Steam rejected the code'}});
  assert.equal(data.readiness.matchHistoryConfigured,true);assert.equal(ui.needsFrontSetup(data),false);
  assert.match(ui.noticesMarkup(data),/Match history needs attention/);assert.doesNotMatch(ui.noticesMarkup(data),/Steam rejected the code/);
  data.readiness.matchHistoryConfigured=false;assert.equal(ui.needsFrontSetup(data),true);
  data.role='keyholder';assert.equal(ui.needsFrontSetup(data),false);
  data.role='wearer';data.auth.signedIn=false;assert.equal(ui.needsFrontSetup(data),false);
  assert.equal(ui.historyConfigured({readiness:{matchHistoryConnected:true}}),true);
});
test('severe loss comes only from a saved severe-loss judgement, not a new scoring calculation',()=>{
  const severe={name:'freeze',reason:'Severe loss: below 0.60 K/D with 16+ deaths'};
  for(const item of [{stats:{judgement:{actions:[severe]}}},{applied_actions:[severe]}])assert.equal(publicMainSession(source,[item]).analyses[0].severeLoss,true);
  for(const item of [{stats:{kills:0,deaths:90,kdRatio:0}},{applied_actions:[{name:'freeze',reason:'Lost match-point 1v3+ clutch'}]},{planned_actions:[severe]},{}])assert.equal(publicMainSession(source,[item]).analyses[0].severeLoss,false);
});
test('history, frozen and severe loss are three distinct compact notices; hidden is independent',()=>{
  const data={role:'wearer',lock:{isFrozen:true,timer:{state:'frozen',remainingSeconds:86400}},readiness:{matchHistoryConfigured:true},analyses:[{id:'match',severeLoss:true}]};
  let text=ui.noticesMarkup(data);assert.equal((text.match(/class="state-notice /g)||[]).length,3);assert.doesNotMatch(text,/Timer is hidden|86400/);
  data.lock.timer.state='hidden';text=ui.noticesMarkup(data);assert.equal((text.match(/class="state-notice /g)||[]).length,4);assert.match(text,/Timer is hidden/);
  assert.equal(ui.noticesMarkup({lock:{timer:{state:'active'}},readiness:{matchHistoryConnected:true},analyses:[]}), '');
  data.analyses.unshift({id:'new',severeLoss:false});assert.doesNotMatch(ui.noticesMarkup(data),/Severe loss recorded/);
});
test('review notice requires a pending review, not resolved disputes or ordinary pending processing',()=>{
  const data={role:'wearer',lock:{keyholder:{username:'Holder'}},analyses:[{id:'review',mapName:'<unsafe>',actionStatus:'review'}]};
  const text=ui.noticesMarkup(data);assert.match(text,/Match awaiting keyholder review/);assert.match(text,/data-notice-match="review"/);assert.doesNotMatch(text,/<unsafe>/);
  data.analyses[0].actionStatus='pending';assert.doesNotMatch(ui.noticesMarkup(data),/awaiting keyholder review/);
  data.session={config:{manualApproval:true}};assert.match(ui.noticesMarkup(data),/awaiting keyholder review/);
  data.session.config.manualApproval=false;data.disputes=[{status:'rejected',analysisId:'review'}];assert.doesNotMatch(ui.noticesMarkup(data),/awaiting keyholder review/);
  data.disputes[0].status='pending';assert.match(ui.noticesMarkup(data),/awaiting keyholder review/);
  data.role='keyholder';assert.match(ui.noticesMarkup(data,'<section>Existing controls</section>'),/Match awaiting your review/);
  data.lock.keyholder=null;assert.doesNotMatch(ui.noticesMarkup(data),/awaiting your review/);
});
test('frozen time is still calculated from frozenAt and never disclosed when Chaster hides it',()=>{
  assert.deepEqual(publicMainSession(source).lock.timer,{state:'frozen',remainingSeconds:86400});
  assert.deepEqual(publicMainSession({...source,lockForUser:{...source.lockForUser,isAllowedToViewTime:false}}).lock.timer,{state:'hidden',remainingSeconds:null});
});
test('notice order and punctuation are consistent, with a single shared snowflake',()=>{
  const text=ui.noticesMarkup({lock:{isFrozen:true},readiness:{matchHistoryConfigured:true},analyses:[{id:'match',severeLoss:true}]});
  assert.ok(text.indexOf('notice-frozen')<text.indexOf('notice-loss'));
  assert.ok(text.indexOf('notice-loss')<text.indexOf('notice-history'));
  for(const label of ['Timer is frozen.','Severe loss recorded!','Match history needs attention.'])assert.ok(text.includes(label));
  assert.ok(text.includes(ui.snowflakeIcon()));assert.match(ui.pumpkinIcon(),/viewBox="0 0 576 512"/);
});
