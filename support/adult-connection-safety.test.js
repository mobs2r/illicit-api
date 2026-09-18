'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');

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
  assert.match(server, /ALTER TABLE public\.age_verifications ENABLE ROW LEVEL SECURITY/);
  assert.match(server, /REVOKE ALL ON TABLE public\.age_verifications FROM anon/);
  assert.match(server, /REVOKE ALL ON TABLE public\.age_verifications FROM authenticated/);
});

test('frontend labels manual assurance as Layer 0 without treating it as a trust score', () => {
  assert.match(html, /adultVerification: data\.adultVerification/);
  assert.match(html, /Manual in-person attestation; does not change Illicit ID trust/);
  assert.match(html, /adultAssurance/);
});
