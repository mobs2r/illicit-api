'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');

test('Chaster-Strike markup and data are unavailable outside adult mode', async () => {
  const panel = html.slice(html.indexOf('    function chasterStrikePanelHtml()'), html.indexOf('    function lockedLaunchPanelHtml('));
  const context = vm.createContext({ canViewAdultContent: () => false });
  vm.runInContext(panel, context);
  assert.equal(context.chasterStrikePanelHtml(), '');
  const loader = html.slice(html.indexOf('    window.loadChasterStrikeDashboard ='), html.indexOf('    window.queueChasterStrikeShareCode ='));
  let calls = 0;
  const sfw = vm.createContext({ window: {}, restrictedGameContext: () => null, fetch: () => { calls++; } });
  vm.runInContext(loader, sfw);
  await sfw.window.loadChasterStrikeDashboard();
  assert.equal(calls, 0);
  assert.doesNotMatch(html, /id="strikeOpenSettings"/);
  const routes = server.matchAll(/app\.(?:get|post|put|delete)\('(\/api\/chasterstrike\/[^']+)'([^\n]+)/g);
  for (const [, route, middleware] of routes) {
    if (!route.includes('/extension/')) assert.match(middleware, /requireUser, requireAdultAccess/, route);
  }
});

test('late Chaster responses cannot restore a console after adult access is lost', async () => {
  const loader = html.slice(html.indexOf('    window.loadChasterStrikeDashboard ='), html.indexOf('    window.queueChasterStrikeShareCode ='));
  let valid = true, finish, renders = 0;
  const root = { innerHTML: '' };
  const context = vm.createContext({ window: {}, restrictedGameContext: () => () => valid,
    document: { getElementById: () => root }, currentUser: { steamId: 'user' }, getSessionToken: () => 'token',
    API_BASE: '', getSessionAuthHeaders: () => ({}), chasterStrikeDashboard: null,
    fetch: () => new Promise(resolve => { finish = resolve; }), renderChasterStrikeDashboard: () => renders++, escapeHtml: String });
  vm.runInContext(loader, context);
  const pending = context.window.loadChasterStrikeDashboard();
  valid = false;
  finish({ ok: true, json: async () => ({ contract: { preset: 'strict' }, private: 'lock-data' }) });
  await pending;
  assert.equal(renders, 0);
  assert.equal(context.chasterStrikeDashboard, null);
  assert.equal(root.innerHTML, '');
});

test('leaving adult mode clears mounted game integrations, timers, cached results and pending request epochs', () => {
  const state = html.slice(html.indexOf('    let lockedLaunchActiveSession ='), html.indexOf('    window.openGarrysLockSupportFile ='));
  const removed = [], timers = [];
  const section = { style: { display: '' } }, title = { textContent: 'Chaster-Strike' };
  let adult = true;
  const context = vm.createContext({ window: {}, currentUser: { steamId: 'user' }, canViewAdultContent: () => adult,
    getSessionToken: () => 'token', sessionStorage: { getItem: () => Date.now() + 60000 }, ADULT_SESSION_EXPIRY_KEY: 'expires',
    clearTimeout: id => timers.push(id), clearInterval: id => timers.push(id), setTimeout: () => 7,
    document: { querySelectorAll: () => [{ remove: () => removed.push(true) }], getElementById: id => id === 'serverSection' ? section : title } });
  vm.runInContext(state, context);
  const current = context.restrictedGameContext();
  assert.equal(current(), true);
  context.window.clearRestrictedGameUI();
  assert.equal(current(), false);
  assert.equal(section.style.display, 'none');
  assert.equal(title.textContent, '');
  assert.equal(removed.length, 1);
  assert.ok(timers.includes(7));
  adult = false;
  assert.equal(context.restrictedGameContext(), null);
  for (const name of ['chasterStrikeAnalysis', 'chasterStrikePlan', 'chasterStrikeDashboard', 'lockedLaunchActiveSession']) assert.equal(vm.runInContext(name, context), null);
});

test('optional profile links accept only token-free HTTPS on the exact provider domains', () => {
  const start = server.indexOf('function parseAdultProfileLink(');
  const end = server.indexOf("app.post('/api/me/e621-link'", start);
  const context = vm.createContext({ URL });
  vm.runInContext(server.slice(start, end), context);
  assert.equal(context.parseAdultProfileLink('lovense', 'https://www.lovense.com/profile/mobs2r').username, 'mobs2r');
  assert.equal(context.parseAdultProfileLink('lovense', 'mobs2r').profileUrl, 'https://www.lovense.com/');
  for (const url of ['http://lovense.com/user', 'https://user:secret@lovense.com/user', 'https://evil.lovense.com/user', 'https://lovense.com:8443/user', 'https://lovense.com/user?token=secret', 'https://lovense.com/user#pairing', 'https://lovense.com.evil.test/user']) {
    assert.throws(() => context.parseAdultProfileLink('lovense', url), /Invalid/);
  }
});

test('e621 credential verification rejects redirects and mismatched identities and never persists the API key', async () => {
  const start = server.indexOf("app.post('/api/me/e621-link'");
  const end = server.indexOf("app.delete('/api/me/e621-link'", start);
  for (const verifiedName of ['mobs2r', 'another-player']) {
    let handler, options, writes = [], response;
    const context = vm.createContext({ app: { post: (route, ...handlers) => { handler = handlers.at(-1); } }, requireUser(){}, requireAdultAccess(){},
      setNoStore(){}, rateLimit:()=>true, clearPublicProfileCache(){}, Buffer, AbortController, setTimeout, clearTimeout,
      fetch: async (url, opts) => { assert.equal(url, 'https://e621.net/users/me.json'); options = opts; return { ok:true, json:async()=>({id:123,name:verifiedName}) }; },
      pool:{query:async(sql,params)=>{writes.push({sql,params});}},
    });
    vm.runInContext(server.slice(start,end), context);
    const res = { status(code){this.code=code;return this;}, json(data){response=data;return this;} };
    await handler({steamId:'account',body:{username:'mobs2r',apiKey:'private-key-not-for-storage'}},res);
    assert.equal(options.redirect,'error');
    if (verifiedName === 'mobs2r') { assert.equal(response.success,true); assert.equal(writes.length,1); }
    else { assert.equal(res.code,400); assert.equal(writes.length,0); }
    assert.ok(!JSON.stringify(writes).includes('private-key-not-for-storage'));
    assert.ok(!JSON.stringify(response).includes('private-key-not-for-storage'));
  }
});

test('link completion cannot leak an adult identity into another account and always clears the secret field', async () => {
  const start=html.indexOf('    async function linkAdultProfileConnection('), end=html.indexOf('    async function unlinkAdultProfileConnection(',start);
  for(const mode of ['success','failure','switched']) {
    let finish, token='first', toasts=[];
    const key={value:'private-key-not-for-storage'}, name={value:'mobs2r'}, button={disabled:false,isConnected:true};
    const context=vm.createContext({ ADULT_CONNECTION_UI:[{provider:'e621',inputId:'name',keyId:'key'}], currentUser:{steamId:'first'},
      document:{getElementById:id=>({name,key,profilesView:{style:{display:'none'}}}[id]),querySelector:()=>button},
      getSessionToken:()=>token,canViewAdultContent:()=>true,providerName:String,getSessionAuthHeaders:()=>({Authorization:'Bearer '+token}),
      API_BASE:'',fetch:()=>new Promise(resolve=>{finish=resolve;}),renderAdultConnections(){},loadLeaderboard(){},showToast:message=>toasts.push(message) });
    vm.runInContext(html.slice(start,end),context);
    const pending=context.linkAdultProfileConnection('e621');
    assert.equal(button.disabled,true);
    if(mode==='switched'){context.currentUser={steamId:'second'};token='second';}
    finish({ok:mode!=='failure',json:async()=>({e621:{username:'mobs2r'},error:'Could not verify'})});
    await pending;
    assert.equal(key.value,'');assert.equal(button.disabled,false);
    if(mode==='success')assert.equal(context.currentUser.e621.username,'mobs2r');
    else assert.equal(context.currentUser.e621,undefined);
    if(mode==='switched')assert.equal(toasts.length,0);
  }
});

test('admin is not proof of age, Chaster disconnect keeps remote state intact, and credential inputs stay masked', () => {
  const access=server.slice(server.indexOf('async function accountHasAdultAccess('),server.indexOf('function sanitizeProfileNameColor('));
  assert.doesNotMatch(access,/is_admin|isAdmin|chat_moderators/);
  assert.match(access,/age_verifications/);assert.match(access,/adultSessionProofIsValid/);
  const disconnect=server.slice(server.indexOf("app.delete('/api/chaster/disconnect'"),server.indexOf("app.get('/api/locked-launch/status'"));
  assert.match(disconnect,/requireUser/);assert.match(disconnect,/DELETE FROM oauth_tokens/);
  assert.match(disconnect,/remoteLockChanged: false/);assert.doesNotMatch(disconnect,/chasterApiJson|fetch\(/);
  assert.match(html,/type="password" id="\$\{config.keyId\}"/);
});

test('Layer 0 manual age assurance is staff-gated, bounded, audited, and separate from Illicit ID trust', () => {
  const start = server.indexOf("app.post('/api/admin/adult-verification/manual'");
  const end = server.indexOf("app.get('/api/adult-verification/status'", start);
  const route = server.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(route, /requireUser, requireStaffOperator/);
  assert.match(route, /issuerType.*trusted_partner/);
  assert.match(route, /MANUAL_ADULT_VERIFICATION_PARTNERS/);
  assert.match(route, /durationDays/);
  assert.match(route, /manual_staff_attestation/);
  assert.match(route, /manual_trusted_partner_attestation/);
  assert.match(route, /metadata/);
  assert.match(route, /layer: 'zero'/);
  assert.match(route, /trustScoreImpact: 'none'/);
  assert.match(route, /manual\/revoke/);
  assert.doesNotMatch(route, /adultMode\s*=\s*true/);
  assert.match(server.slice(server.indexOf('async function requireStaffOperator'), server.indexOf('async function requireAdultAccess')), /is_admin/);
  const bootstrap = fs.readFileSync(path.join(__dirname, 'schema-bootstrap.js'), 'utf8');
  assert.match(bootstrap, /ALTER TABLE age_verifications ENABLE ROW LEVEL SECURITY/);
  assert.match(bootstrap, /REVOKE ALL ON TABLE age_verifications FROM anon/);
  assert.match(bootstrap, /REVOKE ALL ON TABLE age_verifications FROM authenticated/);
});

test('frontend labels manual assurance as Layer 0 without treating it as a trust score', () => {
  assert.match(html, /adultVerification: data\.adultVerification/);
  assert.match(html, /Manual in-person attestation; does not change Illicit ID trust/);
  assert.match(html, /adultAssurance/);
});
