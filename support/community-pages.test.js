'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createLibrary, steamMetadata, mediaUrl } = require('./game-library');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const communityCss = fs.readFileSync(path.join(__dirname, '../community-pages.css'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
test('metadata is allowlisted, cached, coalesced, and uses official Steam IDs', async () => {
  let calls = 0;
  const library = createLibrary({ fetchImpl: async url => { calls++; assert.equal(url, 'https://store.steampowered.com/api/appdetails?appids=440&l=english'); return { ok: true, json: async () => ({ 440: { success: true, data: { short_description: '<b>A team game</b>' } } }) }; } });
  const [a,b] = await Promise.all([library.metadata('tf2'),library.metadata('tf2')]);
  assert.equal(calls,1); assert.equal(a,b); assert.equal(a.description,'A team game');
  await assert.rejects(library.metadata('__proto__'), /Game not found/);
  await assert.rejects(library.metadata('https://localhost'), /Game not found/);
  assert.equal(calls,1);
  assert.equal((await library.metadata('minecraft')).source,'Minecraft');
});
test('upstream failures cool down then retry; media does not accept attacker URLs or manifests', async () => {
  let time=0,calls=0;const library=createLibrary({now:()=>time,fetchImpl:async()=>{calls++;throw new Error('offline');}});
  await assert.rejects(library.metadata('tf2'));await assert.rejects(library.metadata('tf2'));assert.equal(calls,1);
  time=61000;await assert.rejects(library.metadata('tf2'));assert.equal(calls,2);
  for(const url of ['http://shared.steamstatic.com/a','https://steamstatic.com.evil.test/a','https://x:password@shared.steamstatic.com/a','javascript:alert(1)'])assert.equal(mediaUrl(url),'');
  assert.ok(mediaUrl('https://shared.steamstatic.com/a.jpg'));
  const data=steamMetadata({movies:[{dash_av1:'https://shared.steamstatic.com/a.mpd'}],screenshots:[{path_full:'https://evil.test/a'}]}, {name:'Test',steamId:'440'});
  assert.equal(data.movies.length,0);assert.equal(data.screenshots.length,0);
  const streaming = steamMetadata({ movies: [{ name:'Official trailer', hls_h264:'https://video.akamai.steamstatic.com/a.m3u8' }] }, {name:'Test',steamId:'440'});
  assert.equal(streaming.movies[0].format, 'hls');
  assert.match(streaming.movies[0].url, /\.m3u8$/);
});
test('library viewer uses edge-to-edge autoplay media and a seamless cover-free rail', () => {
  const detailMarkup = html.slice(html.indexOf('<div id="gameDetailContent"'), html.indexOf('<div class="music-dock"'));
  const hydrate = html.slice(html.indexOf('    async function hydrateLibraryDetail('), html.indexOf('    window.showGameDetail =', html.indexOf('    async function hydrateLibraryDetail(')));
  assert.ok(detailMarkup.indexOf('class="library-media-actions"') < detailMarkup.indexOf('<aside class="library-overview"'));
  assert.ok(detailMarkup.indexOf('id="quickLaunchBtn"') < detailMarkup.indexOf('<aside class="library-overview"'));
  assert.match(communityCss, /#libraryMediaStage :is\(img,iframe,video\)[^{]*\{[^}]*object-fit:cover/);
  assert.match(hydrate, /for \(let setIndex = 0; setIndex < 3; setIndex \+= 1\)/);
  assert.match(hydrate, /normalizeRail\(\)/);
  assert.match(hydrate, /video\.autoplay = true/);
  assert.match(hydrate, /autoplay=1&mute=1[^`]+enablejsapi=1/);
  assert.match(html, /function libraryMediaVolumeLevel\(\)[\s\S]*?Math\.min\(0\.15,[\s\S]*?currentVolume/);
  assert.doesNotMatch(hydrate, /addMedia\(\{ image: game\.headerImage[^\n]+['"]Cover['"]/);
  assert.doesNotMatch(hydrate, /createElement\(['"]span['"]\).*caption|caption\.textContent/);
});
test('timed boosters permit NULL uses and serialize activation before inventory consumption', async () => {
  const start=server.indexOf('  if (Number(item.boosterMultiplier) > 1) {',server.indexOf("app.post('/api/inventory/use'"));
  assert.ok(start>0);const block=server.slice(start,server.indexOf("  if (item.profileUtility !== true)",start));
  const events=[];let consumed=0;
  const context=vm.createContext({item:{boosterMultiplier:2},itemId:'booster',instanceId:'owned',req:{steamId:'test'},
    pool:{connect:async()=>({query:async sql=>{events.push(sql);return {rows:/SELECT multiplier/.test(sql)?[{multiplier:2}]:[]};},release(){events.push('release');}})},
    consumeInventoryItem:async()=>{consumed++;},clearPublicProfileCache(){},logEndpointError(){},
    res:{status(code){this.code=code;return this;},json(data){return data;}}});
  const result=await vm.runInContext(`(async()=>{${block}})()`,context);
  assert.match(result.error,/already active/);assert.equal(consumed,0);assert.equal(context.res.code,400);
  assert.match(events[1],/FROM players.*FOR UPDATE/);assert.equal(events.at(-2),'ROLLBACK');assert.equal(events.at(-1),'release');
  const sql=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20260912135601_timed_coin_boosters.sql'),'utf8');
  assert.match(sql,/ALTER COLUMN remaining_uses DROP NOT NULL/);
  assert.ok(block.indexOf('FOR UPDATE') < block.indexOf('consumeInventoryItem'));
});
test('profiles are a separate view and privacy guards remain on records, collection and live activity', () => {
  const directory=html.slice(html.indexOf('id="standardLeaderboardPanel"'),html.indexOf('id="b1CollectorsPanel"'));
  assert.match(directory,/<\/div>\s*<div id="publicProfilePanel" hidden/);
  for(const section of ['overview','stats','collection','connections','appearance']) assert.ok(html.includes(`data-profile-section="${section}"`));
  assert.ok(html.includes('privacy.publicActivity === false && !isSelf'));
  assert.ok(html.includes('privacy.publicInventory === false && !isSelf'));
  const activity=server.slice(server.indexOf("app.get('/api/library/:game/players'"),server.indexOf("app.get('/api/public/leaderboard'"));
  assert.match(activity,/requireUser/);assert.match(activity,/publicProfile/);assert.match(activity,/publicActivity/);assert.match(activity,/interval '5 minutes'/);
  assert.ok(html.includes('data-profile-tab'));assert.ok(html.includes('libraryDetailController?.abort()'));
});
test('library player cards preserve public identity styling and escape names and links', () => {
  const start=html.indexOf('    function libraryPlayerCardHtml(');
  const end=html.indexOf('    async function loadLibraryPlayers(',start);
  assert.ok(start > 0 && end > start);
  const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  let styled;
  const context=vm.createContext({escapeHtml,encodeURIComponent,String,currentUser:null,
    safePublicProfileIconUrl:value=>String(value).startsWith('https://') ? value : '',
    B1_COLLECTOR_AVATAR_FALLBACK:'/avatar.svg',
    styledProfileNameHtml:(name,player)=>{styled=player;return escapeHtml(name);}});
  vm.runInContext(html.slice(start,end),context);
  const player={steam_id:'account"<',uid:'12&34',username:'<img onerror=attack()>',avatar:'javascript:attack()',friend:true,profile_name_font:'Georgia'};
  const card=context.libraryPlayerCardHtml(player);
  assert.ok(card.includes('href="?id=12%2634"'));
  assert.ok(card.includes('src="/avatar.svg"'));
  assert.ok(card.includes('&lt;img onerror=attack()&gt;'));
  assert.ok(!card.includes('javascript:'));
  assert.ok(card.includes('library-friend-badge'));
  assert.equal(styled,player);
  assert.ok(card.includes('data-library-message="account&quot;&lt;"'));
  for (const viewer of [{steamId:player.steam_id}, {id:player.steam_id}]) {
    context.currentUser=viewer;
    const selfCard=context.libraryPlayerCardHtml(player);
    assert.ok(selfCard.includes('>You</span>'));
    assert.ok(!selfCard.includes('data-library-message'));
  }
});

test('library activity rejects responses from a previous account or closed game', async () => {
  const start=html.indexOf('    async function loadLibraryPlayers(');
  const end=html.indexOf('    async function hydrateLibraryDetail(',start);
  assert.ok(start > 0 && end > start);
  const makeNode=()=>({innerHTML:'',textContent:'',hidden:false,disabled:false,setAttribute(){},querySelectorAll(){return [];},querySelector(){return {};}});
  for(const stale of ['account','game']) {
    const nodes=Object.fromEntries(['libraryPlayers','libraryPeopleStatus','libraryPlayerCount','libraryPlayersRefresh'].map(id=>[id,makeNode()]));
    let resolveFetch,active=true;
    const context=vm.createContext({document:{getElementById:id=>nodes[id]},currentUser:{steamId:'first'},String,Array,API_BASE:'',getSessionAuthHeaders:()=>({}),
      fetch:()=>new Promise(resolve=>{resolveFetch=resolve;}),libraryPlayerCardHtml:()=>'<article>PRIVATE RESPONSE</article>'});
    vm.runInContext(html.slice(start,end),context);
    const request=context.loadLibraryPlayers('tf2',new AbortController(),()=>active);
    if(stale==='account') context.currentUser={steamId:'second'};else active=false;
    resolveFetch({ok:true,json:async()=>({players:[{steam_id:'player'}]})});
    await request;
    assert.ok(!nodes.libraryPlayers.innerHTML.includes('PRIVATE RESPONSE'));
  }
});

test('library activity gives signed-out and failed requests usable recovery controls', async () => {
  const start=html.indexOf('    async function loadLibraryPlayers(');
  const end=html.indexOf('    async function hydrateLibraryDetail(',start);
  const action={};
  const nodes=Object.fromEntries(['libraryPlayers','libraryPeopleStatus','libraryPlayerCount','libraryPlayersRefresh'].map(id=>[id,{innerHTML:'',textContent:'',setAttribute(){},querySelectorAll(){return [];},querySelector(){return action;}}]));
  let opened=0;
  const context=vm.createContext({document:{getElementById:id=>nodes[id]},currentUser:null,String,Array,API_BASE:'',openAccountSettings:()=>opened++,getSessionAuthHeaders:()=>({}),fetch:async()=>{throw new Error('offline');}});
  vm.runInContext(html.slice(start,end),context);
  await context.loadLibraryPlayers('tf2',new AbortController(),()=>true);
  assert.equal(nodes.libraryPlayersRefresh.hidden,true);
  assert.ok(nodes.libraryPlayers.innerHTML.includes('data-library-signin'));
  action.onclick(); assert.equal(opened,1);
  context.currentUser={steamId:'account'};
  await context.loadLibraryPlayers('tf2',new AbortController(),()=>true);
  assert.ok(nodes.libraryPlayers.innerHTML.includes('data-library-retry'));
  assert.equal(nodes.libraryPlayersRefresh.disabled,false);
});

test('directory restores every legacy total, including zero values, while honoring privacy', () => {
  const start=html.indexOf('    function directoryHighlightsHtml('),end=html.indexOf('    function publicPlayerRowHtml(',start);
  const context=vm.createContext({escapeHtml:String,formatCompactStat:v=>String(Number(v)||0),leaderboardItemCount:p=>p.public_inventory===false?null:Number(p.item_count)||0,
    seasonLeaderboardScore:()=>900,leaderboardMetricIcon:key=>'<i data-icon="'+key+'"></i>'});
  vm.runInContext(html.slice(start,end),context);
  const player={balance:12.345,item_count:42,season_score:1250,b1_count:24,sar_level:312,coin_bonus_percent:3.6};
  const visible=context.directoryHighlightsHtml(player,'uid');
  for(const value of ['12.345','42','1250','24','312','+3.6%'])assert.ok(visible.includes(value),value);
  for(const key of ['coins','items','season','b1','sar'])assert.ok(visible.includes('data-icon="'+key+'"'));
  const empty=context.directoryHighlightsHtml({},'uid');
  assert.ok(empty.includes('0.000'));assert.equal((empty.match(/data-directory-stat=/g)||[]).length,5);
  const zeroSeason=context.directoryHighlightsHtml({...player,season_score:0},'uid');
  assert.match(zeroSeason,/data-directory-stat="season"[^]*?<strong>0<\/strong>/);assert.ok(!zeroSeason.includes('>900<'));
  const hidden=context.directoryHighlightsHtml({...player,public_activity:false,public_inventory:false},'uid');
  assert.ok(!hidden.includes('>42<'));assert.ok(!hidden.includes('>1250<'));assert.equal((hidden.match(/Private/g)||[]).length,2);
  assert.ok(!context.directoryHighlightsHtml(player,'coins').includes('data-directory-stat="coins"'));
});

test('legacy game icons retain distinct pool losses, wagering, typing device and allowed connections', () => {
  const start=html.indexOf('    function leaderboardStatsHtml('),end=html.indexOf('    function leaderboardItemCount(',start);
  const context=vm.createContext({IS_ATLANTIS:false,canViewAdultContent:()=>true,formatCompactStat:String,
    SPINNER_RARES:[{id:'eightball'}],catalogItemOrRaw:id=>({id}),getCatalogItem:id=>({id:id==='eightball'?'clash':id}),inventoryPreviewState:s=>s,
    renderBallPreview:(item,state={})=>'<i data-ball="'+item.id+'" data-seed="'+(state.paintSeed||0)+'"></i>',
    leaderboardStatChip:(icon,label,value)=>icon+'<b>'+value+'</b>'+label,
    providerFaviconImg:provider=>'<i data-provider="'+provider+'"></i>'});
  vm.runInContext(html.slice(start,end),context);
  const player={equipped_ball_item_id:'custom-ball',equipped_ball_state:{paintSeed:123},bets_profit:-12.5,bets_wagered:450,
    pool_8_games:20,pool_8_wins:7,pool_9_games:12,pool_9_wins:8,typing_runs:9,typing_best_wpm:101,typing_input_device:'mobile',chaster_sessions:6,chaster_active_sessions:2};
  const shown=context.leaderboardStatsHtml(player);
  for(const value of ['custom-ball','data-seed="123"','-12.5 / 450','eightball','7 / 13','nineball','8 / 4','101 WPM','Mobile','2 / 6','chaster'])assert.ok(shown.includes(value),value);
  const hidden=context.leaderboardStatsHtml({...player,show_bets:false,show_8ball:false,show_9ball:false,public_inventory:false});
  for(const value of ['custom-ball','data-seed="123"','-12.5 / 450','7 / 13','8 / 4'])assert.ok(!hidden.includes(value),value);
  assert.equal((hidden.match(/Private/g)||[]).length,3);
  const privateActivity=context.leaderboardStatsHtml({...player,public_activity:false});
  for(const value of ['101','2 / 6','custom-ball','-12.5','7 / 13','8 / 4'])assert.ok(!privateActivity.includes(value));
  context.IS_ATLANTIS=true;
  const pg=context.leaderboardStatsHtml(player);assert.doesNotMatch(pg,/Wagered|chaster|Chaster/);assert.ok(pg.includes('7 / 13'));assert.ok(pg.includes('data-ball="eightball"'));
  context.IS_ATLANTIS=false;context.canViewAdultContent=()=>false;
  assert.doesNotMatch(context.leaderboardStatsHtml(player),/chaster|Chaster/);
});

test('directory search persists across sort changes and retains the original rank', () => {
  const start=html.indexOf('    function renderPlayerList('),end=html.indexOf('    function b1CollectorHasCount(',start);
  const list={innerHTML:''},summary={},search={value:'night'},rendered=[];
  const players=[{username:'Monstr',uid:7},{username:'Night',uid:4}];
  const context=vm.createContext({allPlayersData:players,leaderboardSortMode:'coins',
    document:{getElementById:id=>({allPlayersList:list,directoryResults:summary,playerSearch:search}[id]),querySelectorAll:()=>[]},
    sortedLeaderboardPlayers:values=>values,
    publicPlayerRowHtml:(p,i,options)=>{rendered.push({name:p.username,rank:options.rank});return p.username;},
    bindDirectoryRows(){}});
  vm.runInContext(html.slice(start,end),context);context.renderPlayerList(players);
  assert.equal(list.innerHTML,'Night');assert.equal(rendered.at(-1).rank,2);
  context.leaderboardSortMode='uid';context.renderPlayerList(players);
  assert.equal(list.innerHTML,'Night');assert.match(summary.textContent,/1 of 2/);
  search.value='7';context.renderPlayerList(players);assert.equal(list.innerHTML,'Monstr');
});

test('friend state ignores a response after account change and exposes accepted, incoming, and outgoing states', async () => {
  const start=html.indexOf('    async function syncProfileFriendButton('),end=html.indexOf('    function bindProfileSocialActions(',start);
  for(const state of ['friends','pendingIncoming','pendingOutgoing','changed']) {
    const button={innerHTML:'Add friend',disabled:false,isConnected:true,dataset:{addFriendPlayer:'target'}},panel={querySelector:()=>button};
    let complete;
    const context=vm.createContext({currentUser:{steamId:'viewer'},API_BASE:'',getSessionAuthHeaders:()=>({}),communityActionIcon:()=>'',fetch:()=>new Promise(resolve=>complete=resolve)});
    vm.runInContext(html.slice(start,end),context);
    const request=context.syncProfileFriendButton(panel,'target');
    if(state==='changed')context.currentUser={steamId:'different-viewer'};
    complete({ok:true,json:async()=>({[state==='changed'?'friends':state]:[{steam_id:'target'}]})});await request;
    const expected={friends:'Friends',pendingIncoming:'Accept request',pendingOutgoing:'Request sent',changed:'Add friend'};
    assert.equal(button.innerHTML,expected[state]);
    if(state!=='changed')assert.equal(button.disabled,state!=='pendingIncoming');
  }
});

test('both inventory and shop offer type sorting without replacing existing choices', () => {
  for(const id of ['inventorySort','shopSort']) {const start=html.indexOf(`id="${id}"`);assert.match(html.slice(start,html.indexOf('</select>',start)),/value="type"/);}
  assert.ok(html.includes("if (sortMode === 'type')") || html.includes("sort === 'type'"));
});

test('profile shares always use the canonical brand origin, preferring vanity then UID', () => {
  const start=html.indexOf('    function canonicalPublicOrigin('),end=html.indexOf('    function bindProfileSocialActions(',start);
  const context=vm.createContext({URL,window:{location:{origin:'https://staging.invalid',pathname:'/embed'}},String});
  vm.runInContext(html.slice(start,end),context);
  assert.equal(context.canonicalProfileUrl({uid:42,vanity_url:'mobs2r'}),'https://omerta.chat/?id=mobs2r');
  assert.equal(context.canonicalProfileUrl({uid:42,profile_username:'login-name'}),'https://omerta.chat/?id=42');
  assert.equal(context.canonicalProfileUrl({vanityUrl:'a&b'}),'https://omerta.chat/?id=a%26b');
  context.window.ATLANTIS_PROFILE={product:'atlantis'};
  assert.equal(context.canonicalProfileUrl({uid:42}),'https://ill.up.railway.app/?id=42');
  context.window.ATLANTIS_PROFILE.publicOrigin='https://atlantis.example/';
  assert.equal(context.canonicalProfileUrl({uid:42}),'https://atlantis.example/?id=42');
});

test('public view links use the brand domain and strip embed-only state', () => {
  const start=html.indexOf('    function canonicalPublicOrigin('),end=html.indexOf('    function bindProfileSocialActions(',start);
  const context=vm.createContext({URL,window:{location:{href:'https://illicit.up.railway.app/?stats&embed=neocities&preview=1#top'}}});
  vm.runInContext(html.slice(start,end),context);
  assert.equal(context.canonicalPublicViewUrl(),'https://omerta.chat/?stats=#top');
  context.window.ATLANTIS_PROFILE={product:'atlantis',publicOrigin:'https://mobs2r.tumblr.com/'};
  assert.equal(context.canonicalPublicViewUrl(),'https://mobs2r.tumblr.com/?stats=#top');
});

test('in-app route hyperlinks show the public domain while other links stay untouched', () => {
  const start=html.indexOf('    function canonicalPublicOrigin('),end=html.indexOf('    function bindProfileSocialActions(',start);
  const location={href:'https://illicit.up.railway.app/?stats&embed=neocities',origin:'https://illicit.up.railway.app'};
  const context=vm.createContext({URL,window:{location},String});
  vm.runInContext(html.slice(start,end),context);
  const route=href=>context.canonicalPublicRouteUrl(href,location);
  assert.equal(route('/?id=1'),'https://omerta.chat/?id=1');
  assert.equal(route('?arcade=crash'),'https://omerta.chat/?arcade=crash');
  assert.equal(route('https://illicit.up.railway.app/?id=mobs2r&embed=mmm#top'),'https://omerta.chat/?id=mobs2r#top');
  assert.equal(route('https://www.omerta.chat/?shop'),'https://omerta.chat/?shop');
  assert.equal(route('/?arcade&seed=4'),'https://omerta.chat/?arcade&seed=4');
  for(const href of ['#','#top','javascript:void(0)','/','/api/auth/steam?x=1','https://illicit.page/directory','https://store.steampowered.com/?id=1','mailto:a@b.c'])
    assert.equal(route(href),null,href);
  context.window.ATLANTIS_PROFILE={product:'atlantis'};
  assert.equal(route('/?id=1'),null);
  context.window.ATLANTIS_PROFILE.publicOrigin='https://atlantis.example/';
  assert.equal(route('/?id=1'),'https://atlantis.example/?id=1');
});

test('app route links are rewritten as they render and still navigate inside the app', () => {
  assert.match(html,/\(function installCanonicalRouteLinks\(\)/);
  assert.match(html,/link\.dataset\.publicRouteHref = publicHref/);
  assert.match(html,/new URL\(`\/\$\{next\.search\}\$\{next\.hash\}`, window\.location\.origin\)/);
});

test('expanded game catalog keeps all requested titles in client and metadata sources', () => {
  for (const id of ['gta_iii','gta_vice_city','gta_san_andreas','wardogs','osu','eve_online']) {
    assert.match(html, new RegExp(`\\b${id}: \\{`));
    assert.match(html, new RegExp(`'${id}'`));
    assert.ok(require('./game-library').GAMES[id]);
  }
  assert.match(html,/cdn\.mos\.cms\.futurecdn\.net\/etXuXYf3qsbitV5x5X9kWW\.jpg/);
});

test('public connection tiles show handles while retaining accessible provider names and privacy', () => {
  const extract=(name,next)=>html.slice(html.indexOf('    function '+name+'('),html.indexOf('    function '+next+'(',html.indexOf('    function '+name+'(')));
  const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const context=vm.createContext({URL,String,Map,Set,Array,decodeURIComponent,escapeHtml,userSettings:{},providerName:id=>({google:'Google',gunslol:'guns.lol',twitch:'Twitch'})[id]||id,
    providerProfileUrl:(_provider,_id,url)=>url,providerFaviconImg:()=>'<i></i>',isAdultAuthProvider:id=>id==='chaster',canViewAdultContent:()=>false});
  for(const [name,next] of [['identityDisplayName','sarLevelIconHtml'],['safePublicProfileIconUrl','publicIdentityLinksData'],['providerFaviconLink','getSessionToken'],['publicIdentityLinksData','publicIdentityLinks']])vm.runInContext(extract(name,next),context);
  assert.equal(context.identityDisplayName({provider:'google',username:'mobs2r@gmail.com'}),'mobs2r');
  assert.equal(context.identityDisplayName({provider:'gunslol',profileUrl:'https://guns.lol/mobs2r?ref=omerta'}),'mobs2r');
  const links=context.publicIdentityLinksData([{provider:'twitch',username:'<night>',profileUrl:'https://twitch.tv/night'},
    {provider:'google',username:'private@gmail.com'},{provider:'discord',username:'hidden',displayOnProfile:false},{provider:'chaster',username:'restricted'}],null,{guns:'https://guns.lol/mobs2r'}).join('');
  assert.match(links,/aria-label="Twitch: &lt;night&gt;" data-connection-name="&lt;night&gt;"/);
  assert.match(links,/data-connection-name="mobs2r"/);
  assert.doesNotMatch(links,/gmail|private|hidden|restricted/);
  assert.match(fs.readFileSync(path.join(__dirname,'../community-pages.css'),'utf8'),/content:attr\(data-connection-name\)/);
});

test('appearance is cosmetic only and the single inventory control preserves restrictive legacy privacy', () => {
  const start=html.indexOf('    function bindProfilePage('),end=html.indexOf('    function closePublicProfile(',start);
  const block=html.slice(start,end);
  assert.doesNotMatch(block,/name="layout"|profileLayout|profile_layout/);
  assert.match(block,/select\('overview'\)/);
  assert.match(block,/button\.dataset\.profileTab === 'appearance' \? openOwnProfileAppearance\(\)/);
  assert.match(html,/openProfileSettingsSection\('profileIdentitySettings', 'settingsTagline'\)/);
  assert.match(html,/data-settings-page="privacy"/);
  assert.doesNotMatch(html,/function profileAppearanceHtml\(/);
  assert.doesNotMatch(html,/id="showBackpack"/);
  assert.equal((html.match(/id="publicInventory"/g)||[]).length,1);
  const helper=html.slice(html.indexOf('    function inventoryVisibilitySetting('),html.indexOf('    function loadUserSettings('));
  const context=vm.createContext({});vm.runInContext(helper,context);
  for(const settings of [{publicInventory:false},{showBackpack:false},{publicInventory:true,showBackpack:false}])assert.equal(context.inventoryVisibilitySetting(settings),false);
  assert.equal(context.inventoryVisibilitySetting({publicInventory:true,showBackpack:true}),true);
  assert.match(html,/userSettings\.showBackpack = userSettings\.publicInventory/);
});
