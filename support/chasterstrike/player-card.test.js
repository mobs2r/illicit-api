'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {cardData,cardSvg,renderCard}=require('./player-card');
const log={id:'analysis',map_name:'de_mirage',action_status:'applied',analyzed_at:'2026-09-28T12:30:00Z',applied_actions:[{name:'add_time',seconds:855}],planned_actions:[{name:'remove_time',seconds:99999}],stats:{kills:24,deaths:12,assists:7,result:'win',rank:{source:'demo',mode:'premier',map:'de_mirage',value:18452}}};
const lock={user:{_id:'wearer',username:'mobs2r'},keyholder:{_id:'holder',username:'Keyholder'},isTestLock:true,displayRemainingTime:true,hideTimeLogs:false};
const prefs={discreet:false,performance:true};

test('Premier badge uses verified Valve artwork and outlined Stratum digits across cards and the extension',()=>{
  const {premierBadge}=require('./premier-badge');
  const art=require('./premier-art');
  assert.equal(require('node:crypto').createHash('sha256').update(art.svg).digest('hex'),art.source.artSha256);
  assert.equal(art.source.artSha256,'f02e5e44753e2094382bac6a8f1241fa20583fe3fe3501a7921242de7dd88523');
  assert.match(art.source.font,/steamstatic\.com\/apps\/csgo\/fonts\/Stratum2WebBlackItalic\.woff$/);
  for(const [value,color] of [[4999,'#b0c3d9'],[5000,'#8cc6ff'],[10000,'#6a7dff'],[15000,'#c166ff'],[20000,'#f03cff'],[25000,'#eb4b4b'],[30000,'#ffd700'],[50000,'#ffd700']])assert.ok(premierBadge(value).includes(color));
  for(const value of [0,-1,NaN,50001,'18000','<script>'])assert.equal(premierBadge(value),'');
  assert.match(premierBadge(18452),/data:image\/svg\+xml;base64,/);
  assert.ok(premierBadge(18452).includes(art.glyphs['8'].path));
  assert.match(premierBadge(18452),/scale\(0\.027692 -0\.027692\)/);
  assert.match(premierBadge(18452),/scale\(0\.021538 -0\.021538\)/);
  assert.doesNotMatch(premierBadge(999),/scale\(0\.021538/);
  assert.doesNotMatch(premierBadge(18452),/<text|font-family|M13 3H99/);
  assert.match(cardSvg(cardData(log,prefs,lock)),/aria-label="Premier rating 18452"/);
  assert.doesNotMatch(cardSvg(cardData(log,{discreet:true},lock)),/Premier rating/);
});
test('cards show confirmed signed time, Chaster identities, demo rank and self/test pills',()=>{
  const data=cardData(log,prefs,lock);
  assert.equal(data.time,'+14.3m');assert.equal(data.tone,'added');assert.equal(data.wearer,'mobs2r');assert.equal(data.holder,'Keyholder');assert.equal(data.testLock,true);assert.equal(data.selfLock,false);assert.match(data.rank,/18,452/);
  assert.equal(cardData({...log,applied_actions:[{name:'remove_time',seconds:600}]},prefs,lock).time,'−10m');
  assert.equal(cardData(log,prefs,{...lock,keyholder:null}).selfLock,true);
  for(const action_status of ['pending','failed','processing'])assert.doesNotMatch(cardData({...log,action_status},prefs,lock).time,/14|999/);
  assert.equal(cardData({...log,action_status:'partial'},prefs,lock).timeLabel,'RELIEF');
  assert.equal(cardData({...log,action_status:'pending'},prefs,lock).time,'Pending');
});
test('playercards show colored results with icon-only ranks',()=>{
  const data=cardData({...log,stats:{...log.stats,result:'win',roundsWon:13,roundsLost:9,rank:{source:'demo',mode:'competitive',map:'de_mirage',value:0}}},prefs,lock);
  const svg=cardSvg(data,null,null,Buffer.from('rank-icon'));
  assert.equal(data.timeLabel,'RELIEF');
  assert.equal(data.outcome,'WIN');assert.equal(data.outcomeScore,'13 / 9');
  assert.match(svg,/>RESULT<.*>WIN<.*>13 \/ 9</s);
  assert.doesNotMatch(svg,/>COMPETITIVE<|>Unranked<|>RANK</);
  assert.match(svg,/data:image\/png;base64,cmFuay1pY29u/);
});
test('private cards omit identifying information and hidden time never leaks',()=>{
  const privateCard=cardData(log,{...prefs,discreet:true},lock),text=cardSvg(privateCard);
  assert.doesNotMatch(text,/mobs2r|Keyholder|Mirage|18,452|14.3|Test Lock/);
  assert.equal(privateCard.time,'Private');
  for(const patch of [{hideTimeLogs:true},{hideTimeLogs:undefined}])assert.equal(cardData(log,prefs,{...lock,...patch}).time,'Hidden');
  assert.equal(cardData(log,prefs,{...lock,displayRemainingTime:false}).time,'+14.3m');
  const escaped=cardSvg(cardData(log,prefs,{...lock,user:{username:'<script>&"'}}));
  assert.doesNotMatch(escaped,/<script>/);assert.match(escaped,/&lt;script&gt;/);
});

test('identity-only privacy hides both names and rank but keeps the match and permitted time',()=>{
  for(const flag of [{identityOnly:true},{identity_only:true}]){
    const data=cardData(log,{...prefs,discreet:true,...flag},lock),svg=cardSvg(data);
    assert.equal(data.private,false);assert.equal(data.hideIdentity,true);
    assert.equal(data.map,'de_mirage');assert.equal(data.time,'+14.3m');assert.match(data.stats,/24 K/);
    assert.equal(data.wearer,'');assert.equal(data.holder,'');assert.equal(data.rank,'');assert.equal(data.rankInfo,null);
    assert.doesNotMatch(svg,/mobs2r|Keyholder|18,452|Premier rating|>PLAYER<|>RANK</);
    assert.match(svg,/Mirage/);
    const injected=cardSvg({...data,rankInfo:log.stats.rank,rank:'18,452'},null,null,Buffer.from('private-rank-icon'));
    assert.doesNotMatch(injected,/18,452|Premier rating|cHJpdmF0ZS1yYW5rLWljb24=/);
    assert.equal(cardData(log,{...prefs,discreet:true,...flag},{...lock,hideTimeLogs:true}).time,'Hidden');
  }
  assert.equal(cardData(log,{...prefs,discreet:true,identity_only:false},lock).private,true);
});
test('unknown ranks and backgrounds are never invented or fetched from user URLs',()=>{
  const data=cardData({...log,map_name:'https://internal.test',stats:{rank:{source:'demo',mode:'premier',value:999999}}},prefs,lock);
  assert.equal(data.map,null);assert.equal(data.rank,'Rank not recorded');
});
test('code-only render produces a fixed-size PNG',async()=>{
  const png=await renderCard({...cardData(log,prefs,lock),map:null});
  assert.equal(png.subarray(1,4).toString(),'PNG');const info=await require('sharp')(png).metadata();assert.equal(info.width,1200);assert.equal(info.height,630);
});

test('cards reuse the map badge and footer logo styling without exposing private media',()=>{
  const icon=Buffer.from('fixture-icon'),image=Buffer.from('fixture-background');
  const normal=cardSvg(cardData(log,prefs,lock),image,icon);
  assert.match(normal,/aria-label="Illicit Corporation"/);assert.match(normal,/aria-label="Chaster"/);
  assert.match(normal,/font-family="Nunito/);assert.match(normal,/font-family="Inter/);
  assert.ok(normal.includes(icon.toString('base64')));
  const privateSvg=cardSvg(cardData(log,{discreet:true},lock),image,icon);
  assert.doesNotMatch(privateSvg,/<image|mobs2r|Keyholder|Mirage|18,452|14.3/);
  const long=cardSvg(cardData(log,prefs,{...lock,user:{username:'W'.repeat(30)},keyholder:{_id:'holder',username:'W'.repeat(30)}}));
  assert.equal((long.match(/W{12}…/g)||[]).length,2);
  assert.match(long,/clip-path="url\(#wearer\)"/);assert.match(long,/clip-path="url\(#holder\)"/);
  assert.match(normal,/aria-label="Wearer"/);assert.match(normal,/aria-label="Keyholder"/);
  assert.match(normal,/>mobs2r<.*>Keyholder</s);
  assert.match(normal,/id="holder"><rect x="84" y="362" width="384"/);
  const self=cardSvg(cardData(log,prefs,{...lock,keyholder:null}));
  assert.match(self,/>mobs2r</);assert.doesNotMatch(self,/aria-label="Keyholder"/);
});
if(require.main===module && process.argv.includes('--preview')){
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const previews={
    'playercard':cardData(log,prefs,lock),
    'self-lock':cardData({...log,map_name:'de_inferno',stats:{kills:14,deaths:18,assists:7}},prefs,{...lock,keyholder:null}),
    'private':cardData(log,{discreet:true},lock),
    'competitive':cardData({...log,stats:{...log.stats,rank:{source:'demo',mode:'competitive',map:'de_mirage',value:9}}},prefs,lock),
    'wingman':cardData({...log,stats:{...log.stats,rank:{source:'demo',mode:'wingman',map:'de_mirage',value:18}}},prefs,lock),
    'long-names':cardData({...log,map_name:'de_cbble'},prefs,{...lock,user:{username:'W'.repeat(30)},keyholder:{_id:'holder',username:'W'.repeat(30)}})
  };
  Promise.all(Object.entries(previews).map(async([name,data])=>{const buffer=await renderCard(data),file=path.join(os.tmpdir(),'chaster-strike-'+name+'.png');fs.writeFileSync(file,buffer);console.log(file);}));
}
module.exports={log,lock,prefs};
