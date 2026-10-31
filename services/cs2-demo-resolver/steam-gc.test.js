'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {SteamGcResolver}=require('./steam-gc');
function fixture(extra={}){
  const timers=new Set(),calls=[];
  class Steam extends EventEmitter {
    constructor(options){super();this.options=options;}
    static EPersonaState={Online:1};static EResult={LoggedInElsewhere:6,LogonSessionReplaced:34,InvalidPassword:5};
    logOn(value){calls.push(value);}setPersona(){}gamesPlayed(...args){calls.push({games:args});}logOff(){calls.push('off');}
  }
  const resolver=new SteamGcResolver({refreshToken:'fixture-token',...extra,SteamUser:Steam,GlobalOffensive:EventEmitter,
    setTimeout:(fn,ms)=>{const t={fn,ms,unref(){}};timers.add(t);return t;},clearTimeout:t=>timers.delete(t)});
  const fire=ms=>{const t=[...timers].find(t=>t.ms===ms);assert.ok(t);timers.delete(t);t.fn();};
  resolver.start();return {resolver,timers,calls,fire};
}
test('Steam fatal session conflicts recover on the same client with a delayed current-token login',()=>{
  const f=fixture(),client=f.resolver.steam;client.emit('loggedOn');client.emit('refreshToken','rotated-token');
  client.emit('error',Object.assign(Error('LoggedInElsewhere'),{eresult:6}));
  assert.equal(f.resolver.ready,false);assert.equal(f.resolver.steamOnline,false);assert.equal(f.calls.length,2);
  client.emit('error',Object.assign(Error('LoggedInElsewhere'),{eresult:6}));assert.equal(f.resolver.retryAttempts,1);
  f.fire(30000);assert.deepEqual(f.calls.at(-1),{refreshToken:'rotated-token'});assert.equal(f.resolver.steam,client);
  client.emit('loggedOn');f.resolver.gc.emit('connectedToGC');assert.equal(f.resolver.ready,true);assert.equal(f.resolver.retryAttempts,1);
  f.fire(120000);assert.equal(f.resolver.retryAttempts,0);assert.ok(f.calls.filter(c=>c.games).every(c=>c.games.length===1));
});
test('persistent conflicts stop after three retries; invalid credentials do not retry, while silent disconnects recover',()=>{
  const f=fixture();
  for(const ms of [30000,90000,180000]){f.resolver.steam.emit('error',Error('LoggedInElsewhere'));f.fire(ms);}
  f.resolver.steam.emit('error',Error('LoggedInElsewhere'));assert.equal(f.timers.size,0);assert.equal(f.calls.length,4);
  const x=fixture();x.resolver.steam.emit('error',Object.assign(Error('InvalidPassword'),{eresult:5}));assert.equal(x.timers.size,0);
  x.resolver.steam.emit('disconnected');assert.equal(x.timers.size,1);x.fire(30000);assert.deepEqual(x.calls.at(-1),{refreshToken:'fixture-token'});
});
test('shutdown cancels recovery, and a stale callback cannot bring a stopped process online',()=>{
  const f=fixture();f.resolver.steam.emit('error',Error('LogonSessionReplaced'));const callback=[...f.timers][0].fn;
  f.resolver.close();assert.equal(f.timers.size,0);const count=f.calls.length;callback();assert.equal(f.calls.length,count);
});
test('a missing or empty token file falls back to the env token and a successful login saves it',()=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cs2-steam-token-'));
  try {
    for (const name of ['missing','empty']) {
      const file=path.join(dir,name);
      if (name==='empty') fs.writeFileSync(file,'\n');
      const f=fixture({refreshToken:'env-token',refreshTokenFile:file,warn(){throw new Error('unexpected renewal warning');}});
      assert.deepEqual(f.calls[0],{refreshToken:'env-token'});
      assert.equal(f.resolver.steam.options.renewRefreshTokens,true);
      const before=name==='empty'?fs.statSync(file).ino:null;
      f.resolver.steam.emit('loggedOn');
      assert.equal(fs.readFileSync(file,'utf8'),'env-token\n');
      const stat=fs.statSync(file);
      assert.equal(stat.mode&0o777,0o600);
      if (before!==null) assert.notEqual(stat.ino,before);
      assert.equal(fs.readdirSync(dir).some(entry=>entry.endsWith('.tmp')),false);
      f.resolver.close();
    }
    const blocker=path.join(dir,'not-a-directory');
    fs.writeFileSync(blocker,'x');
    assert.throws(()=>fixture({refreshToken:'env-token',refreshTokenFile:path.join(blocker,'token')}));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
test('a renewed token is stored atomically before it is used, and a failed write keeps the previous token',()=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cs2-steam-renew-'));
  const file=path.join(dir,'token');
  fs.writeFileSync(file,'file-token\n');
  try {
    const f=fixture({refreshToken:'env-token',refreshTokenFile:file});
    assert.deepEqual(f.calls[0],{refreshToken:'file-token'});
    const seen=[];
    const persist=f.resolver.persistToken.bind(f.resolver);
    f.resolver.persistToken=value=>{seen.push(f.resolver.refreshToken);persist(value);seen.push(fs.readFileSync(file,'utf8').trim());};
    const before=fs.statSync(file).ino;
    f.resolver.steam.emit('refreshToken','renewed-token');
    assert.deepEqual(seen,['file-token','renewed-token']);
    assert.equal(f.resolver.refreshToken,'renewed-token');
    const stat=fs.statSync(file);
    assert.equal(stat.mode&0o777,0o600);
    assert.notEqual(stat.ino,before);
    assert.equal(fs.readdirSync(dir).some(entry=>entry.endsWith('.tmp')),false);
    f.resolver.persistToken=()=>{throw new Error('disk full');};
    f.resolver.steam.emit('refreshToken','should-not-stick');
    assert.equal(f.resolver.refreshToken,'renewed-token');
    assert.equal(fs.readFileSync(file,'utf8'),'renewed-token\n');
    assert.match(f.resolver.lastError,/Could not persist refreshed Steam token: disk full/);
    assert.equal(f.resolver.lastError.includes('should-not-stick'),false);
    f.resolver.gc.emit('connectedToGC');
    assert.equal(f.resolver.ready,true);
    assert.match(f.resolver.lastError,/Could not persist refreshed Steam token: disk full/);
    f.resolver.steam.emit('error',Error('NoConnection'));
    f.fire(30000);
    assert.deepEqual(f.calls.at(-1),{refreshToken:'renewed-token'});
    f.resolver.close();
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
test('without a token file, renewal stays off and a warning says it cannot be kept',()=>{
  const lines=[];
  const f=fixture({warn:message=>lines.push(message)});
  assert.deepEqual(f.resolver.steam.options,{enablePicsCache:false,changelistUpdateInterval:0});
  f.resolver.steam.emit('refreshToken','rotated-token');
  assert.equal(f.resolver.refreshToken,'rotated-token');
  assert.match(lines.join('\n'),/STEAM_REFRESH_TOKEN_FILE/);
  assert.equal(lines.join('\n').includes('fixture-token'),false);
  assert.equal(lines.join('\n').includes('rotated-token'),false);
  f.resolver.close();
});
test('a hung Steam login retries with backoff instead of staying offline',()=>{
  const f=fixture();
  assert.equal(f.resolver.steamOnline,false);
  assert.equal(f.resolver.retryTimer,null);
  assert.equal(f.resolver.lastError,null);
  f.fire(f.resolver.loginTimeoutMs);
  assert.equal(f.resolver.steamOnline,false);
  assert.ok(f.resolver.retryTimer);
  assert.match(f.resolver.lastError,/timed out/);
  assert.equal(f.calls.at(-1),'off');
  f.fire(30000);
  assert.deepEqual(f.calls.at(-1),{refreshToken:'fixture-token'});
  assert.equal(f.calls.filter(call=>call&&call.refreshToken).length,2);
  f.fire(f.resolver.loginTimeoutMs);
  f.fire(90000);
  assert.equal(f.calls.filter(call=>call&&call.refreshToken).length,3);
  f.fire(f.resolver.loginTimeoutMs);
  f.fire(180000);
  f.fire(f.resolver.loginTimeoutMs);
  assert.equal(f.resolver.retryTimer,null);
  assert.equal(f.resolver.steamOnline,false);
  assert.equal(f.resolver.lastError,'Steam login timed out.');
  const recovered=fixture();
  recovered.resolver.steam.emit('loggedOn');
  assert.equal([...recovered.timers].some(timer=>timer.ms===recovered.resolver.loginTimeoutMs),false);
  assert.equal(recovered.resolver.retryTimer,null);
  f.resolver.close();recovered.resolver.close();
});
