'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

test('Cod.City preview frames are allowed by both browser security policies', () => {
  const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  for (const source of [policy, server]) {
    assert.match(source, /frame-src 'self' https:\/\/cod\.city https:\/\/www\.cod\.city /);
  }
  assert.match(policy, /object-src 'none'/);
});

test('shop navigation uses the original cart glyph in the tab and active title', () => {
  assert.match(html, /id="tabMarket"[^>]*>🛒<\/button>/);
  assert.match(html, /market: '🛒'/);
  assert.doesNotMatch(html, /shop-tab-icon/);
});

test('Railway accepts the Omerta custom domain without widening Atlantis or tenant trust', () => {
  assert.match(server, /'https:\/\/omerta\.chat'/);
  assert.match(server, /'https:\/\/www\.omerta\.chat'/);
  assert.match(server, /const allowedOrigins = new Set\([\s\S]*https:\/\/omerta\.chat/);
  assert.match(server, /const embedFrameAncestors = Array\.from\(new Set\([\s\S]*https:\/\/omerta\.chat/);
  assert.doesNotMatch(server, /host\.endsWith\('\.omerta\.chat'\)/);
});

test('welcome branding shares the footer silhouette and respects light mode and reduced motion', () => {
  assert.match(html, /id="welcomeZap"[^>]*><span class="zap-logo" aria-hidden="true">⚡<\/span>/);
  assert.doesNotMatch(html, /<div class="omerta-home-head">/);
  assert.match(html, /mask-image:radial-gradient\(ellipse at center/);
  assert.match(html, /--mark-color:#39ff14/);
  assert.match(html, /@media\(prefers-reduced-motion:reduce\)[^\n]*animation:none/);
  assert.doesNotMatch(html, /\.zap-logo::before[^\n]*clip-path:polygon/);
  assert.match(html, /font:64px\/1 'Segoe UI Emoji'/);
});

test('home game scenes use equipped pool equipment and distinct game geometry', () => {
  const preview=helper('homeGamePreview',{homeTrailPreview:()=>'<img data-trail="equipped">',poolCueSkin:()=> 'linear-gradient(#123456,#fff)',safePreviewColor:x=>x,getEquippedFeltColor:()=> '#123456',getCatalogItem:id=>({id}),renderBallPreview:item=>`<img data-item="${item.id}">`,getEquippedCueBallId:()=> 'cueball',getEquippedCueId:()=> 'cue',getEquippedBallId:()=> 'ball'});
  const pool=preview('pool');assert.match(pool,/#123456/);assert.match(pool,/data-item="cueball"/);assert.match(pool,/data-item="cue"/);
  const scenes=['typing','pool','pachinko','roulette','crash'].map(preview);
  assert.equal(new Set(scenes).size,5);assert.match(preview('pachinko'),/data-item="ball"/);
  for(const game of ['pachinko','crash']) assert.match(preview(game),/data-trail="equipped"/);
  assert.match(preview('typing'),/brown fox/);assert.match(preview('typing'),/data-item="ball"/);
  assert.match(preview('typing'),/home-typing-target">f<span class="home-typing-ball"/);
  assert.equal((preview('typing').match(/class="is-active"/g)||[]).length,1);
  assert.match(preview('typing'),/<i class="is-active">F<\/i>/);
});

test('guest zap is cosmetic only, including its 15 percent spin animation', async () => {
  for(const [roll,bonus] of [[.149,true],[.15,false]]){
    const status={},animations=[];
    const button={disabled:false,dataset:{},closest:()=>({querySelector:()=>status})};
    const context={currentUser:null,Math:{random:()=>roll},animateWelcomeZap:(_button,value)=>animations.push(value),playSound(){},fetch(){throw new Error('Guest must not call reward API');},setPachinkoBalance(){throw new Error('Guest must not change balance');}};
    const ping=helper('pingWelcomeZap',context);
    await ping(button);await ping(button);
    assert.deepEqual(animations,[bonus,bonus]);
    assert.deepEqual(button.dataset,{});
    assert.match(status.textContent,/Just for fun/);
  }
});

test('navigation profile opens the existing public profile and preserves modified clicks', () => {
  const calls=[],link={dataset:{homeProfile:'true'}};
  const context={currentUser:{steamId:'fixture',uid:42,username:'Player'},switchTab:tab=>calls.push(tab),openPublicProfile:player=>calls.push(player.steam_id)};
  const navigate=helper('handleHomeNavigation',context);
  const event={target:{closest:()=>link},button:0,preventDefault(){}};
  navigate({...event,ctrlKey:true});assert.deepEqual(calls,[]);
  navigate(event);assert.deepEqual(calls,['profiles','fixture']);
});

test('home removes adult integration before reevaluating the verified gate', () => {
  let removed=0,appended=0;
  const rail={dataset:{adult:'true'},querySelectorAll:selector=>selector==='[data-home-adult]'?[{remove:()=>removed++},{remove:()=>removed++}]:[],append:()=>appended++};
  helper('refreshHomeGamePreviews',{document:{querySelector:()=>rail},canViewAdultContent:()=>false,refreshHomeServices(){}})();
  assert.equal(removed,2);assert.equal(appended,0);
  assert.equal(rail.dataset.adult,'false');
  assert.match(html,/One coin, many worlds\./);
});

test('guest services require validated enabled OAuth; signed-in services are linked and static', () => {
  const container={classList:{toggle(){}},hidden:false};
  const rail={dataset:{},innerHTML:'',setAttribute(){},closest:()=>container,_homeScroller:{rebuild(){}}};
  const context={currentUser:null,authConfigValidated:false,authConfig:{providers:{steam:{enabled:true}}},linkedAccountEntries:()=>[{provider:'kick'},{provider:'kick'}],document:{querySelector:()=>rail},AUTH_PROVIDER_META:{local:{},steam:{},kick:{},soundcloud:{},chaster:{}},canViewAdultContent:()=>false,isAdultAuthProvider:id=>id==='chaster',authProviderEnabled:id=>id==='steam',escapeHtml:value=>value,providerName:id=>id,providerFaviconImg:id=>`<img alt="" src="${id}">`};
  const render=helper('refreshHomeServices',context);
  render();assert.equal(rail.innerHTML,'');
  context.authConfigValidated=true;render();
  assert.match(rail.innerHTML,/data-home-service="steam"/);
  assert.doesNotMatch(rail.innerHTML,/kick|soundcloud|chaster|data-home-service="local"/);
  assert.equal(rail.dataset.static,'false');
  context.currentUser={};render();
  assert.match(rail.innerHTML,/Connected: kick/);assert.doesNotMatch(rail.innerHTML,/steam/);
  assert.equal(rail.dataset.static,'true');
  assert.equal((rail.innerHTML.match(/data-home-service=/g)||[]).length,1);
  context.currentUser=null;render();assert.equal(rail.dataset.static,'false');
});

test('home profile safely renders the active balance and clears details on logout', () => {
  const element=tag=>({tag,dataset:{},children:[],listeners:{},append(...nodes){this.children.push(...nodes);},replaceChildren(){this.children=[];},setAttribute(){},addEventListener(name,fn){this.listeners[name]=fn;}});
  const root=element('div'),calls=[];
  const user={id:'test',username:'<img onerror=bad()>',balance:123.456,b1Count:7};
  const context={COIN_ICON_URL:'/coin.png',currentUser:user,userSettings:{},profileNameStyle:()=>'',getAvatarUrl:()=>'/avatar.png',document:{getElementById:()=>root,createElement:element},openAccountSettings:()=>calls.push('settings'),switchTab:()=>{},openPublicProfile:()=>{}};
  const renderTile=helper('renderProfileTile',context),render=()=>renderTile(root);render();
  assert.equal(root.children[0].children[1].textContent,user.username);
  assert.equal(root.children[1].children[0].children[1].textContent,'123.456');
  user.balance=124.456;render();assert.equal(root.children[1].children[0].children[1].textContent,'124.456');
  context.currentUser=null;render();
  assert.equal(root.children[0].children[1].textContent,'Welcome, guest');
  assert.equal(root.children[1].textContent,'Sign In');root.children[1].listeners.click();assert.deepEqual(calls,['settings']);
});

test('navigation shares profile appearance, keeps safe links and clears personal content on logout', async () => {
  const element = tag => ({
    tag, dataset: {}, children: [], listeners: {}, attributes: {}, style: { setProperty() {} }, classList: { toggle() {} },
    append(...nodes) { this.children.push(...nodes); }, replaceChildren() { this.children = []; },
    setAttribute(name, value) { this.attributes[name] = value; }, insertAdjacentHTML() {},
    addEventListener(name, fn) { this.listeners[name] = fn; }
  });
  const root = element('div'), calls = [];
  const appearanceTab = { click: () => calls.push('appearance'), focus() {} };
  const context = {
    currentUser: { uid: 42, steamId: 'fixture', username: '<img onerror=bad()>', balance: 123 },
    getAvatarUrl: () => '/avatar.png', userSettings: { profileCover: 'grid', profileTagline: '<b>My place</b>', avatarShape: 'square' },
    profileNameStyle: () => 'color:#123456', normalizeProfileNameColor: () => '#123456',
    publicIdentityLinks: () => '<span class="social-link-row">public connections</span>',
    document: { getElementById: id => id === 'navigationGreeting' ? root : null, createElement: element, querySelector: () => appearanceTab },
    openAccountSettings: () => calls.push('settings'), switchTab: tab => calls.push(tab),
    openProfileSettingsSection: (section, focus) => calls.push([section, focus]),
    openPublicProfile: async player => calls.push(player.steam_id)
  };
  const render = helper('renderNavigationGreeting', context);
  const nodes = () => { const visit = node => [node, ...node.children.flatMap(visit)]; return visit(root); };
  const find = name => nodes().find(node => node.className?.split(' ').includes(name));
  render();
  assert.equal(find('navigation-profile-card').dataset.cover, 'grid');
  assert.equal(nodes().find(node => node.tag === 'h1').textContent, 'Welcome to Omerta Chat!');
  assert.equal(find('navigation-username').textContent, context.currentUser.username);
  assert.equal(find('navigation-username').attributes.style, 'color:#123456');
  assert.equal(find('navigation-profile-tagline').textContent, '<b>My place</b>');
  assert.equal(find('navigation-profile-link').href, '/?id=42');
  assert.equal(find('navigation-avatar-edit').children[0].src, '/avatar.png');
  assert.match(find('navigation-avatar-edit').className, /square/);
  assert.ok(find('navigation-profile-socials').innerHTML.includes('public connections'));
  assert.ok(nodes().every(node => !/123|Rewards|balance/i.test(node.textContent || '')));
  const card = find('navigation-profile-card');
  context.currentUser.balance = 124; render(); assert.equal(find('navigation-profile-card'), card);
  context.userSettings.profileTagline = 'Updated profile'; render();
  assert.equal(find('navigation-profile-tagline').textContent, 'Updated profile');
  find('navigation-avatar-edit').listeners.click();
  assert.equal(find('navigation-profile-edit'), undefined);
  assert.deepEqual(calls, [['profileIdentitySettings', 'avatarSource']]);
  context.currentUser = null; render();
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0].textContent, 'Welcome to Omerta Chat!');
  assert.equal(find('navigation-profile-card'), undefined);
});

test('home layout retains static branding and puts the full directory before the About biography', () => {
  const home=html.slice(html.indexOf('<div id="navigationView">'),html.indexOf('<!-- Music View -->'));
  assert.match(home, /class="welcome-mark-name">OMERTA<\/small>/);
  assert.doesNotMatch(home, /WELCOME TO THE FAMILY|omerta-welcome-copy|Explore the Collection/);
  assert.match(home, /id="welcomeZapStatus" class="sr-only"/);
  assert.doesNotMatch(home, /title=|omerta-home-quick|nav-discovery/);
  assert.doesNotMatch(home, /homeProfileSummary|omerta-home-side|omertaHomeCollection|omertaHomeCommunity/);
  assert.ok(home.indexOf('home-services')<home.indexOf('home-third-party'));
  assert.match(home, /id="navigationGreeting"/);
  assert.ok(html.indexOf('data-legal-panel="integrations"')<html.indexOf('data-legal-panel="mobs2r"'));
  assert.match(html, /:is\(#welcomeZap,#rewardsZap\):hover::before[^}]+opacity:\.28/);
});

test('home ribbons provide compact status context and fast wheel travel', () => {
  assert.match(html, /class="navigation-status-strip"[^>]*aria-label="Server timing and reset status"/);
  assert.match(html, /class="navigation-status-icon-stack"/);
  assert.match(html, /data-home-sky-icon/);
  assert.match(html, /data-home-shop-link/);
  assert.match(html, /navigation-status-icon-stack[\s\S]*?M4 5h2l1\.4 9\.3/);
  assert.match(html, /navigation-status-strip \{[^}]*align-self:center[^}]*min-height:130px/);
  assert.match(html, /navigation-status-strip \{[^}]*grid-row:1;/);
  assert.match(html, /navigation-home \.navigation-welcome-content \{[^}]*top:clamp\(0px,3cqh,22px\)/);
  assert.match(html, /data-home-clock/);
  assert.match(html, /data-home-reset/);
  assert.doesNotMatch(html, /<strong>Shop reset<\/strong>/);
  assert.match(html, /data-home-reset>--h --m --s/);
  assert.match(html, /shopRotation\(now\)[\s\S]*featuredEnd/);
  assert.match(html, /rail\.addEventListener\('wheel',[\s\S]*event\.preventDefault\(\)[\s\S]*rail\.scrollLeft \+= delta \* scale/);
  assert.match(html, /while \(rail\.scrollWidth <= rail\.clientWidth \+ 2 && repeats\+\+ < 1\)/);
  assert.match(html, /grid-template-columns:minmax\(0,600px\) minmax\(230px,1fr\)/);
  assert.match(html, /data-chaster-mode-setting/);
  assert.match(html, /id="chasterModeSetting"/);
  assert.match(html, /id="statusChasterTimer"/);
  assert.match(html, /function refreshHomeChasterStatus\(\)/);
  assert.match(html, /\/api\/chaster\/locks/);
  assert.doesNotMatch(html, /chasterArcadeContext|chaster-mode-context|Read-only lock context/);
});

test('Crash effects cannot start outside the active Crash panel', () => {
  let attempts=0;
  const sound=helper('playSound', {audioEnabled:true,currentVolume:.5,document:{getElementById:()=>({classList:{contains:()=>false}})},ensureAudio:()=>{attempts++;return true;}});
  sound('crashTick');sound('crashImpact');
  assert.equal(attempts,0);
});

test('sound controls apply volume once and mute the master output', () => {
  const gain={gain:{value:1}};
  const source=html.slice(html.indexOf('    function syncAudioControls()'),html.indexOf('    window.toggleAudioMenu ='));
  const controls=context=>vm.runInNewContext(`${source}; syncAudioControls`,context);
  const sync=controls({currentVolume:.25,audioEnabled:true,masterGain:gain,document:{getElementById:()=>null}});
  sync();assert.equal(gain.gain.value,.25);
  controls({currentVolume:.25,audioEnabled:false,masterGain:gain,document:{getElementById:()=>null}})();
  assert.equal(gain.gain.value,0);
  assert.doesNotMatch(html,/const level = .*currentVolume/);
  assert.match(html,/onclick="toggleAudioMenu\(\)"/);
  assert.match(html, /id="audioVolumeMenu" class="audio-volume-menu" role="group"[^>]*><input id="quickVolume" type="range"[^>]*aria-orientation="vertical"><\/div>/);
  assert.match(html, /\.audio-volume-menu input\[type="range"\] \{[^}]*writing-mode:vertical-lr;[^}]*height:150px/);
  assert.match(html, /const navBottom = document\.getElementById\('tabBar'\)\?\.getBoundingClientRect\(\)\.bottom/);
  assert.doesNotMatch(html, /id="quickMute"|id="quickVolumeValue"|Effects Volume <output/);
});

test('Omerta home shortcuts use existing gated navigation and preserve modified clicks', () => {
  const calls=[];
  let link={dataset:{homePanel:'typingPanel'}},blocked=false;
  const navigate=helper('handleHomeNavigation',{currentUser:null,beginAuthProvider:id=>calls.push(id),blockArcadeNavigation:()=>blocked,switchTab:tab=>calls.push(tab),activateArcadePanel:panel=>calls.push(panel),openAccountSettings:()=>calls.push('settings'),showGameDetail:id=>calls.push(id)});
  const event={target:{closest:()=>link},button:0,preventDefault(){calls.push('prevented');}};
  navigate(event);assert.deepEqual(calls,['prevented','games','typingPanel']);calls.length=0;
  blocked=true;navigate(event);assert.deepEqual(calls,['prevented']);calls.length=0;
  link={dataset:{homeTab:'inventory'}};
  navigate({...event,ctrlKey:true});assert.deepEqual(calls,[]);
  navigate(event);assert.deepEqual(calls,['prevented','inventory']);calls.length=0;
  link={dataset:{homeService:'kick'}};navigate(event);assert.deepEqual(calls,['prevented','kick']);calls.length=0;
  link={dataset:{homeGame:'webfishing'}};navigate(event);assert.deepEqual(calls,['prevented','webfishing']);
  assert.match(html,/safeStartupStep\('home shortcuts', setupOmertaHome\)/);
  const home=html.slice(html.indexOf('<div id="navigationView">'),html.indexOf('<!-- Music View -->'));
  assert.doesNotMatch(home,/class="section(?:\s|")|item-status|data-nav-status/);
  assert.match(home,/id="welcomeZap"/);
});
test('SoundCloud library strips private data and unsafe links', () => {
  const { publicTrack } = require('./soundcloud-library');
  const track = {sharing:'public',title:'Track',user:{username:'Artist'},permalink_url:'https://soundcloud.com/artist/track?secret_token=private',secret_token:'private'};
  assert.deepEqual(publicTrack(track), {title:'Track',artist:'Artist',url:'https://soundcloud.com/artist/track'});
  assert.equal(publicTrack({...track,sharing:'private'}), null);
  assert.equal(publicTrack({...track,explicit:true}), null);
  assert.equal(publicTrack({...track,permalink_url:'https://evil.example/track'}), null);
});
test('SoundCloud library sends OAuth auth and gives safe rate-limit errors', async () => {
  const { loadTracks } = require('./soundcloud-library');
  await assert.rejects(loadTracks('secret', async (url, options) => {
    assert.equal(new URL(url).pathname, '/me/tracks');
    assert.equal(options.headers.Authorization, 'OAuth secret');
    assert.equal(options.redirect, 'error');
    return {ok:false,status:429};
  }), error => error.status === 429 && !error.message.includes('secret'));
});
test('reaction choices are compact and toasts remain above dialogs without catching input', () => {
  assert.match(html, /reactionPickerEmotes\(\)[\s\S]*?slice\(0, 48\)/);
  assert.match(html, /\.chat-reaction-palette \{[\s\S]*?max-height: 112px/);
  assert.match(html, /\.toast-container \{[\s\S]*?z-index: 2147483646;[\s\S]*?pointer-events: none/);
});
test('adult OAuth stays unavailable without both mode and verified configuration', () => {
  const enabled = helper('authProviderEnabled', {AUTH_PROVIDER_META:{chaster:{adult:true}},canViewAdultContent:()=>false,adultAuthConfig:{providers:{chaster:{enabled:true}}},authConfig:{providers:{roblox:{enabled:true}}}});
  assert.equal(enabled('chaster'), false);
  assert.equal(enabled('roblox'), true);
  const gated = helper('authProviderEnabled', {AUTH_PROVIDER_META:{chaster:{adult:true}},canViewAdultContent:()=>true,adultAuthConfig:null});
  assert.equal(gated('chaster'), false);
});

test('Chaster UI is session-only, buried in 18+ settings, and connections use one mixed grid', () => {
  const utilityStart = html.indexOf('<div class="settings-section-title">🧰 Utility</div>');
  const adultSection = html.indexOf('id="adultConnectionsSection"', utilityStart);
  const utilityMarkup = html.slice(utilityStart, adultSection);
  assert.doesNotMatch(utilityMarkup, /Chaster|chaster/);
  assert.match(html, /function settingsForPersistence\(\)[\s\S]*?adultMode: false, chasterMode: false/);
  assert.match(html, /function clearRestrictedSessionState\(\)[\s\S]*?userSettings\.adultMode = false;[\s\S]*?userSettings\.chasterMode = false;[\s\S]*?CHASTER_MODE_SESSION_KEY/);
  assert.match(html, /function requestAdultAccess\([\s\S]*?userSettings\.chasterMode = userSettings\.adultMode/);
  const linksStart = html.indexOf('    function linkButtonsHtml(');
  const linksEnd = html.indexOf('    function rememberTwoFactorChallenge(', linksStart);
  const linksSource = html.slice(linksStart, linksEnd);
  assert.match(linksSource, /\.\.\.\(canViewAdultContent\(\) \? ADULT_OAUTH_CONNECTION_PROVIDERS : \[\]\)/);
  assert.match(linksSource, /connection-button-cloud/);
  assert.doesNotMatch(linksSource, /connection-tabs|data-connection-panel/);
  assert.doesNotMatch(html, /chasterArcadeContext|chaster-mode-context|Read-only lock context/);
});
test('international display names normalize accents and reject control characters without relaxing login IDs', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const source = server.slice(server.indexOf('function cleanPublicUsername('), server.indexOf('function cleanSteamPersonaName('));
  const clean = vm.runInNewContext(source + ';cleanPublicUsername');
  for (const name of ['Élodie', 'François', '山田太郎', '小明', 'Мария', 'Müller', 'José']) assert.equal(clean(name), name);
  assert.equal(clean('E\u0301lodie'), 'Élodie');
  for (const name of ['A\u202EB', 'A\nB', '<script>', '界'.repeat(81), '---']) assert.equal(clean(name), null);
});

test('interface language selection supports regional defaults and safe fallbacks', () => {
  const source = fs.readFileSync(path.join(__dirname, 'interface-languages.js'), 'utf8');
  const window = { dispatchEvent() {} };
  const document = { readyState: 'loading', documentElement: {}, body: {}, addEventListener() {}, querySelectorAll: () => [], getElementById: () => null };
  vm.runInNewContext(source, { window, navigator: { language: 'fr-FR' }, localStorage: { getItem: () => null, setItem() {} }, document, CustomEvent: class {} });
  assert.equal(window.OmertaI18n.getLocale(), 'fr-CA');
  assert.equal(window.OmertaI18n.t('Inventory'), 'Inventaire');
  assert.equal(window.OmertaI18n.t('Untranslated Community Name'), 'Untranslated Community Name');
  assert.equal(Object.keys(window.OmertaI18n.languages).length, 9);
  window.OmertaI18n.setLanguage('uk-UA');
  assert.equal(window.OmertaI18n.getLocale(), 'uk');
  assert.equal(window.OmertaI18n.t('Inventory'), 'Інвентар');
  window.OmertaI18n.setLanguage('ko-KR');
  assert.equal(window.OmertaI18n.getLocale(), 'ko');
  assert.equal(window.OmertaI18n.t('Donations'), '후원');
});
test('donations are corporate-only; legacy routes redirect without an Omerta tab or quote flow', () => {
  assert.doesNotMatch(html, /id="(?:tabDonations|donationsView|cryptoDonate|cryptoDonationClaimPanel)"/);
  assert.doesNotMatch(html, /function (?:initializeDonationCosts|loadCryptoDonationConfig|createCryptoDonationQuote|claimCryptoDonation)/);
  assert.doesNotMatch(html, /fetch\([^\n]+crypto-donations/);
  assert.match(html, /if \(tabName === 'donations'\) \{ window\.location\.assign\('https:\/\/illicit\.page\/#donate'\); return false; \}/);
  assert.match(html, /cryptoDonationOnly: true/);
});
test('legacy donation navigation redirects before account or DOM requirements', () => {
  const start = html.indexOf('    function switchTab(');
  const end = html.indexOf('      window.communityQol?.beforeNavigate', start);
  const redirects = [];
  const switchTab = vm.runInNewContext(html.slice(start, end) + '\n}; switchTab', {
    blockArcadeNavigation: () => false,
    window: { location: { assign: url => redirects.push(url) } }
  });
  assert.equal(switchTab('donations'), false);
  assert.deepEqual(redirects, ['https://illicit.page/#donate']);
});
function helper(name, context = {}) {
  const start = Math.max(html.indexOf('    function ' + name + '('), html.indexOf('    async function ' + name + '('));
  assert.ok(start >= 0);
  const end = html.indexOf('\n    function ', start + 1);
  return vm.runInNewContext(html.slice(start, end) + ';' + name, context);
}
test('account settings deep links open the requested page and identify the requested provider', () => {
  const context={URL,window:{location:{href:'https://omerta.chat/?settings=connections&provider=x'}},AUTH_PROVIDER_META:{x:{}}};
  assert.equal(helper('requestedSettingsPage',context)(),'connections');
  assert.equal(helper('requestedSettingsProvider',context)(),'x');
  context.window.location.href='https://omerta.chat/?settings=not-a-page&provider=unknown';
  assert.equal(helper('requestedSettingsPage',context)(),undefined);
  assert.equal(helper('requestedSettingsProvider',context)(),'');
  assert.match(html,/openAccountSettings\(requestedSettingsPage\(\)\)/);
  assert.match(html,/providerButton\.scrollIntoView\(\{ block: 'center' \}\)/);
});
test('configured identity tags never consolidate even when the utility is stackable', () => {
  const isSetIdentityTag = helper('isSetIdentityTag');
  const consolidate = helper('consolidateCachedInventoryStacks', { isSetIdentityTag, isStackableBrowserInventoryItem: () => true });
  const rows = [
    { id: 'displayNameChange', qty: 1, traits: { claimValue: 'First' } },
    { id: 'displayNameChange', qty: 1, traits: { claimValue: 'Second' } },
    { id: 'vanityUrlChange', qty: 1, traits: { claimValue: 'profile' } },
    { id: 'repairKit', qty: 2 }, { id: 'repairKit', qty: 3 }
  ];
  const result = consolidate(rows);
  assert.equal(result.length, 4);
  assert.equal(result[3].qty, 5);
  assert.equal(result[0].traits.claimValue, 'First');
});
test('public inventory preview preserves quantity, identity, and claim traits', () => {
  const state = helper('inventoryPreviewState')({ item_id: 'repairKit', instance_id: 'instance', quantity: 7, traits: { claimValue: 'Unique' } });
  assert.equal(state.qty, 7);
  assert.equal(state.id, 'repairKit');
  assert.equal(state.instanceId, 'instance');
  assert.equal(state.traits.claimValue, 'Unique');
});
test('account and public profile avatars respect their own preferences and grids share geometry', () => {
  const publicProfile = html.slice(html.indexOf('async function openPublicProfile('), html.indexOf('async function openPublicProfileByUsername('));
  assert.doesNotMatch(publicProfile, /const avatarShape = userSettings.avatarShape/);
  assert.ok(html.includes("const avatarShape = profilePlayer.avatar_shape === 'square' ? 'square' : 'circle'"));
  assert.ok(html.includes(':is(#inventoryGrid, .public-inventory-grid)'));
  assert.ok(html.includes('item-grid public-inventory-grid'));
  assert.ok(html.includes("furry: 'furry'"));
});

test('market history handles empty and single-day series without invalid geometry', () => {
  const chart = helper('marketHistoryChartHtml', { escapeHtml: value => String(value) });
  assert.match(chart([]), /No completed trades/);
  const markup = chart([{ day: '2026-09-08', average: '12', low: '10', high: '14', volume: 2 }]);
  assert.match(markup, /2 Completed Trades/);
  assert.match(markup, /View Trade Data/);
  assert.doesNotMatch(markup, /NaN|Infinity/);
  assert.match(markup, /cx="320"/);
});

test('market filters combine search terms and sort non-wearing items last', () => {
  const filter = helper('filteredAuctionRecords', {
    getCatalogItem: id => ({ id, name: 'Ruby Ball', type: 'ball', rarity: 'Rare' }),
    itemConditionLabel: () => 'Factory New',
    qualityParts: quality => ({ base: quality, haunted: false })
  });
  const rows = [
    { itemId: 'ruby', price: 5, wearClass: 'none', wearFloat: 0, quality: 'vintage' },
    { itemId: 'ruby', price: 30, wearClass: 'wear', wearFloat: .8, quality: 'standard' },
    { itemId: 'ruby', price: 10, wearClass: 'wear', wearFloat: .1, quality: 'standard' }
  ];
  const defaults = { search: '', type: 'all', rarity: 'all', quality: 'all', condition: 'all', minFloat: null, maxFloat: null };
  assert.deepEqual(Array.from(filter(rows, 'listing', { ...defaults, sort: 'float-low' }), row => row.price), [10, 30, 5]);
  assert.deepEqual(Array.from(filter(rows, 'listing', { ...defaults, sort: 'float-high' }), row => row.price), [30, 10, 5]);
  assert.equal(filter(rows, 'listing', { ...defaults, search: 'ruby vintage' }).length, 1);
  assert.equal(filter(rows, 'listing', { ...defaults, minFloat: .2 }).length, 1);
  assert.equal(filter(rows, 'order', { ...defaults, quality: 'vintage' }).length, 0);
});

test('artist discovery suppresses unavailable, gated and unsafe links without losing credits', () => {
  const socials = JSON.parse(html.match(/const ARTIST_SOCIALS = (\{[^\n]+\});/)[1]);
  const flags = JSON.parse(html.match(/const ARTIST_LINK_FLAGS = (\{[^\n]+\});/)[1]);
  const start = html.indexOf('            function artistSocialLinks(');
  const end = html.indexOf('\n            function ', start + 1);
  let adult = false;
  const links = vm.runInNewContext(html.slice(start, end) + ';artistSocialLinks', {
    ARTIST_SOCIALS: socials, ARTIST_LINK_FLAGS: flags, URL,
    canShowSensitiveContent: () => adult
  });
  assert.equal(links({ artist: 'cycringz', artistUrl: 'https://x.com/cycringz' }).length, 0);
  assert.equal(links({ artist: 'wolfspell', artistUrl: 'https://bsky.app/profile/wolfspell.bsky.social' }).length, 0);
  adult = true;
  assert.equal(links({ artist: 'wolfspell', artistUrl: 'https://bsky.app/profile/wolfspell.bsky.social' }).length, 1);
  assert.equal(links({ artist: 'unknown', artistUrl: 'javascript:alert(1)' }).length, 0);
  assert.equal(links({ artist: 'unknown', artistUrl: 'https://name:secret@example.com' }).length, 0);
  const duplicate = links({ artist: 'NiixARTs', artistUrl: 'https://bsky.app/profile/niixarts.bsky.social' });
  assert.equal(duplicate.filter(link => link.url.includes('bsky.app')).length, 1);
  assert.ok(html.includes('const artistLink = artistSocialLinks(commission)[0]?.url'));
  assert.ok(html.includes("galleryArtist.removeAttribute('href')"));
});

test('art layout budgets a row for discovery and contains expanded content', () => {
  assert.doesNotMatch(html, /The Artists Behind Illicit|Original characters\. Unmistakable style/);
  assert.match(html, /art-gallery-main \{ grid-template-rows: auto auto auto minmax\(0, 1fr\); \}/);
  assert.match(html, /artist-discovery \{[^}]*max-height:[^}]*overflow: auto/);
  assert.match(html, /artist-social-links a \{[^}]*height: 28px/);
});

test('B1 collector names link to the correct profile and only claimed names receive profile styling', () => {
  const styledCalls = [];
  const nameLink = helper('b1CollectorNameLinkHtml', {
    queryRouteAbsolute: (key, value) => `https://illicit.page/?${key}=${encodeURIComponent(value)}`,
    escapeHtml: value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;'),
    styledProfileNameHtml: (name, collector) => {
      styledCalls.push({ name, collector });
      return `<span data-profile-color="${collector.profile_name_color}" data-profile-font="${collector.profile_name_font}">${name}</span>`;
    }
  });

  const claimed = nameLink({
    claimed: true,
    uid: 42,
    illicit_username: 'Crab Queen',
    steam_username: 'Steam Queen',
    profile_name_color: '#AA00FF',
    profile_name_font: 'Pixelify Sans'
  });
  assert.match(claimed, /href="https:\/\/illicit\.page\/\?id=42"/);
  assert.doesNotMatch(claimed, /target="_blank"/);
  assert.match(claimed, /data-profile-color=&quot;#AA00FF&quot;|data-profile-color="#AA00FF"/);
  assert.match(claimed, />Crab Queen<\/span>/);
  assert.equal(styledCalls.length, 1);
  assert.equal(styledCalls[0].collector.profile_name_font, 'Pixelify Sans');

  const unclaimed = nameLink({
    claimed: false,
    steam_username: 'Steam Collector',
    steam_profile_url: 'https://steamcommunity.com/profiles/76561198000000002',
    profile_name_color: '#FF0000',
    profile_name_font: 'Pixelify Sans'
  });
  assert.match(unclaimed, /href="https:\/\/steamcommunity\.com\/profiles\/76561198000000002"/);
  assert.match(unclaimed, /target="_blank" rel="noopener noreferrer"/);
  assert.match(unclaimed, />Steam Collector<\/a>/);
  assert.doesNotMatch(unclaimed, /data-profile-(?:color|font)/);
  assert.equal(styledCalls.length, 1);
});

test('B1 rows retain Steam avatars while limiting visible badges and metadata to claim state', () => {
  const container = { innerHTML: '' };
  const rows = [
    {
      steam_id: '76561198000000001', claimed: true, steam_username: 'Steam One', illicit_username: 'Illicit One',
      steam_profile_url: 'https://steamcommunity.com/profiles/76561198000000001', avatar: 'https://steam.example/one.jpg',
      illicit_avatar: 'https://illicit.example/one.jpg', b1_count: 12, b1_sync_status: 'success'
    },
    {
      steam_id: '76561198000000002', claimed: false, steam_username: 'Steam Two',
      steam_profile_url: 'https://steamcommunity.com/profiles/76561198000000002', avatar: 'https://steam.example/two.jpg',
      b1_count: null, b1_sync_status: 'pending'
    }
  ];
  const context = {
    document: { getElementById: id => id === 'b1CollectorsList' ? container : null },
    updateB1CollectorSummary() {},
    b1CollectorFilteredRows: () => rows,
    b1CollectorHasCount: collector => Number.isFinite(Number(collector.b1_count)) && collector.b1_count !== null,
    b1CollectorNameLinkHtml: collector => `<a class="b1-collector-name">${collector.claimed ? collector.illicit_username : collector.steam_username}</a>`,
    b1CollectorFooterHtml: () => '',
    b1CollectorBindFooter() {},
    escapeHtml: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('"', '&quot;'),
    B1_COLLECTOR_AVATAR_FALLBACK: 'fallback.jpg'
  };
  helper('renderB1Collectors', context)();

  assert.equal((container.innerHTML.match(/class="b1-claim-pill/g) || []).length, 2);
  assert.match(container.innerHTML, />Claimed<\/span>/);
  assert.match(container.innerHTML, />Unclaimed<\/span>/);
  assert.match(container.innerHTML, /src="https:\/\/steam\.example\/one\.jpg"/);
  assert.doesNotMatch(container.innerHTML, /illicit\.example\/one\.jpg/);
  assert.doesNotMatch(container.innerHTML, /b1-profile-pill|Steam parsed|Registry fallback|Illicit profile|Illicit:|Synced just now|inventories counted|refreshing missing/i);

  const renderSource = String(helper('renderB1Collectors'));
  assert.doesNotMatch(renderSource, /b1CollectorDateLabel|b1CollectorsStatus|persona_label|game_name|b1-steam-id" role="button/);
});

test('Alyx is a click-only conversation panel that never occupies the chat bar layer', () => {
  assert.match(html, /<div class="chat-dock-head">\s*<button[^>]*id="assistantToggle"[\s\S]*?<div class="chat-header"[\s\S]*?<aside class="omerta-assistant"[\s\S]*?<\/aside>\s*<\/div>\s*<div class="chat-panel"/);
  assert.match(html, /\.directory-widget \.chat-dock-head > #assistantToggle \{[^}]*bottom:100%/);
  assert.match(html, /id="assistantPanel" role="dialog"[^>]*aria-hidden="true"/);
  assert.match(html, /id="assistantTranscript" role="log" aria-live="polite"/);
  assert.match(html, /id="assistantSearch" class="assistant-input" type="text" maxlength="240"/);
  assert.match(html, /id="assistantTopics" class="assistant-suggestions"/);
  assert.match(html, /<select class="assistant-topic-select" id="assistantTopicSelect"/);
  assert.doesNotMatch(html, /class="assistant-topic" data-assistant-topic=/);
  assert.match(html, /safeOn\(window, 'omerta-language-change', \(\) => \{/);
  assert.doesNotMatch(html, /Site guide ·|Hi — I’m Alyx|I Need a Little More Detail/);
  assert.doesNotMatch(html, /assistant-teaser|assistant-bubble-btn|\.omerta-assistant:hover|\.omerta-assistant:focus-within/);
  assert.match(html, /\.directory-widget \.chat-dock-head \{[^}]*isolation: isolate;[^}]*position: relative;[^}]*\}/);
  assert.match(html, /\.directory-widget \.chat-dock-head > \.chat-header,\s*\.directory-widget #communityChatPanel \{ position: relative; z-index: 3; \}/);
  assert.match(html, /\.directory-widget \.chat-dock-head > #omertaAssistant,\s*\.directory-widget \.chat-dock-head > #omertaAssistant\.open \{[\s\S]*?bottom: calc\(100% \+ 8px\);[\s\S]*?z-index: 2;[\s\S]*?\}/);
  assert.match(html, /\.assistant-transcript \{[^}]*min-height: 0;[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;/);
  assert.match(html, /function submitAssistantPrompt\([\s\S]*?assistantConversation\.push\([\s\S]*?renderAssistantConversation\(\);/);
});

test('Quick Find owns a bounded results scrollport and resets it for new result sets', () => {
  assert.match(html, /\.command-palette-panel \{[^}]*grid-template-rows: auto auto minmax\(0, 1fr\) auto;[^}]*height: min\(72dvh, 620px\);/);
  assert.match(html, /\.command-results \{[^}]*min-height: 0;[^}]*overflow-y: auto;[^}]*scrollbar-gutter: stable;/);
  assert.match(html, /if \(meta\) meta\.textContent[^\n]+\n\s*results\.scrollTop = 0;/);
});

test('section tools live with the HUD controls and the title bar keeps only window controls', () => {
  const titlebar = html.slice(html.indexOf('<div class="win-titlebar">'), html.indexOf('<div class="tab-bar"'));
  const tabbar = html.slice(html.indexOf('<div class="tab-bar"'), html.indexOf('<aside class="mobile-experience-notice"'));
  assert.doesNotMatch(titlebar, /commandPaletteBtn|refreshMarketBtn|refreshInventoryBtn/);
  assert.match(titlebar, /<div class="win-controls">[\s\S]*?externalAppBtn[\s\S]*?fullscreenWindowBtn[\s\S]*?closeWindowBtn/);
  assert.match(tabbar, /<div class="hud-controls"[\s\S]*?<div class="win-view-actions hud-action-cluster"[\s\S]*?commandPaletteBtn[\s\S]*?refreshMarketBtn[\s\S]*?refreshInventoryBtn/);
  assert.match(html, /\.directory-widget :is\(\.theme-toggle, \.audio-toggle, \.settings-toggle, \.notifications-toggle, \.hud-tool-btn\) \{[^}]*border-radius: 9px;[^}]*height: 32px;[^}]*width: 32px;/);
});

test('plain-HTTP browsers are sent to HTTPS and a security.txt is published', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /const page = req\.method === 'GET' \|\| req\.method === 'HEAD';/);
  assert.match(server, /proto === 'http' && page && HTTPS_REDIRECT_HOSTS\.has\(host\)/);
  assert.match(server, /res\.redirect\(301, `https:\/\/\$\{host\}\$\{req\.originalUrl\}`\)/);
  assert.match(server, /app\.get\(\['\/\.well-known\/security\.txt', '\/security\.txt'\]/);
  assert.ok(server.indexOf('HTTPS_REDIRECT_HOSTS') < server.indexOf("res.setHeader('X-Content-Type-Options', 'nosniff');"), 'the redirect runs before anything else is served');
});

test('a configured Tor mirror is advertised to clearnet HTTPS pages only', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /\/\^https\?:\\\/\\\/\[a-z2-7\]\{56\}\\\.onion\$\/\.test\(raw\)/, 'ONION_URL must be a v3 onion origin');
  assert.match(server, /ONION_ORIGIN && proto === 'https' && page && !host\.endsWith\('\.onion'\)/);
  assert.match(server, /res\.setHeader\('Onion-Location', `\$\{ONION_ORIGIN\}\$\{req\.originalUrl\}`\)/);
  const gateway = fs.readFileSync(path.join(__dirname, '..', 'services', 'tor-onion', 'entrypoint.sh'), 'utf8');
  assert.match(gateway, /bind 127\.0\.0\.1/, 'the gateway proxy is reachable only through Tor');
  assert.match(gateway, /header_up X-Forwarded-Proto https/);
});
