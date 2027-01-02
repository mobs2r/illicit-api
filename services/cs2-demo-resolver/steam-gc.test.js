'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {SteamGcResolver}=require('./steam-gc');
function fixture(extra={}){
  const timers=new Set(),calls=[];
  class Steam extends EventEmitter {
    constructor(options){super();this.options=options;this._connecting=false;this.steamID=null;}
    static EPersonaState={Online:1};static EResult={LoggedInElsewhere:6,LogonSessionReplaced:34,InvalidPassword:5,NoConnection:3};
    logOn(value){
      if(this._connecting||this.steamID){
        const error=new Error('Already attempting to log on, cannot log on again');
        process.nextTick(()=>Promise.reject(error));
        return;
      }
      this._connecting=true;
      calls.push(value);
    }
    setPersona(){}
    gamesPlayed(...args){calls.push({games:args});}
    logOff(){calls.push('off');this._connecting=false;this.steamID=null;}
    emit(event,...args){
      if(event==='loggedOn'){this._connecting=false;this.steamID='76561198000000000';}
      if(event==='error'||event==='disconnected'){this._connecting=false;this.steamID=null;}
      return super.emit(event,...args);
    }
  }
  const resolver=new SteamGcResolver({refreshToken:'fixture-token',...extra,SteamUser:Steam,GlobalOffensive:EventEmitter,
    setTimeout:(fn,ms)=>{const t={fn,ms,unref(){}};timers.add(t);return t;},clearTimeout:t=>timers.delete(t)});
  const fire=ms=>{const t=[...timers].find(t=>t.ms===ms);assert.ok(t);timers.delete(t);t.fn();};
  resolver.start();return {resolver,timers,calls,fire};
}
test('Steam fatal session conflicts recover on the same client with a delayed current-token login',()=>{
  const f=fixture(),client=f.resolver.steam;client.emit('loggedOn');client.emit('refreshToken','rotated-token');
  client.emit('error',Object.assign(Error('LoggedInElsewhere'),{eresult:6}));
  assert.equal(f.resolver.ready,false);assert.equal(f.resolver.steamOnline,false);assert.equal(f.calls.length,3);
  client.emit('error',Object.assign(Error('LoggedInElsewhere'),{eresult:6}));assert.equal(f.resolver.retryAttempts,1);
  f.fire(30000);assert.deepEqual(f.calls.at(-1),{refreshToken:'rotated-token'});assert.equal(f.resolver.steam,client);
  client.emit('loggedOn');f.resolver.gc.emit('connectedToGC');assert.equal(f.resolver.ready,true);assert.equal(f.resolver.retryAttempts,1);
  f.fire(120000);assert.equal(f.resolver.retryAttempts,0);assert.ok(f.calls.filter(c=>c.games).every(c=>c.games.length===1));
});
test('transient connection loss keeps backing off after three tries',()=>{
  const f=fixture();
  for(const ms of [30000,90000,180000]){f.resolver.steam.emit('error',Error('NoConnection'));f.fire(ms);}
  f.resolver.steam.emit('error',Error('NoConnection'));
  assert.equal(f.resolver.retryAttempts,4);
  assert.equal([...f.timers].some(timer=>timer.ms===180000),true);
  f.fire(180000);
  assert.equal(f.calls.filter(call=>call&&call.refreshToken).length,5);
  f.resolver.close();
});
test('persistent conflicts stop after three retries; invalid credentials do not retry, while silent disconnects recover',()=>{
  const f=fixture();
  for(const ms of [30000,90000,180000]){f.resolver.steam.emit('error',Error('LoggedInElsewhere'));f.fire(ms);}
  f.resolver.steam.emit('error',Error('LoggedInElsewhere'));assert.equal(f.timers.size,0);assert.equal(f.calls.length,4);
  const x=fixture();x.resolver.steam.emit('error',Object.assign(Error('InvalidPassword'),{eresult:5}));assert.equal(x.timers.size,0);
  x.resolver.steam.emit('disconnected');assert.equal(x.resolver.logOnInFlight,false);assert.equal(x.calls.filter(call=>call&&call.refreshToken).length,1);
  x.fire(x.resolver.loginTimeoutMs);x.fire(30000);assert.deepEqual(x.calls.at(-1),{refreshToken:'fixture-token'});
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
  assert.equal(f.calls.filter(call=>call&&call.refreshToken).length,4);
  f.fire(f.resolver.loginTimeoutMs);
  assert.ok(f.resolver.retryTimer);
  assert.equal(f.resolver.steamOnline,false);
  assert.match(f.resolver.lastError,/retrying/);
  assert.equal([...f.timers].some(timer=>timer.ms===180000),true);
  f.fire(180000);
  assert.equal(f.calls.filter(call=>call&&call.refreshToken).length,5);
  f.fire(f.resolver.loginTimeoutMs);
  assert.ok(f.resolver.retryTimer);
  assert.equal([...f.timers].filter(timer=>timer.ms===180000).length,1);
  f.resolver.steam.emit('loggedOn');
  f.resolver.gc.emit('connectedToGC');
  assert.equal(f.resolver.ready,true);
  assert.equal(f.resolver.steamOnline,true);
  assert.equal(f.resolver.retryTimer,null);
  assert.equal(f.resolver.lastError,null);
  const recovered=fixture();
  recovered.resolver.steam.emit('loggedOn');
  assert.equal([...recovered.timers].some(timer=>timer.ms===recovered.resolver.loginTimeoutMs),false);
  assert.equal(recovered.resolver.retryTimer,null);
  f.resolver.close();recovered.resolver.close();
});
test('a second logOn while Steam is still connecting is ignored',()=>{
  const f=fixture();
  const logons=()=>f.calls.filter(call=>call&&call.refreshToken).length;
  assert.equal(logons(),1);
  f.resolver.attemptLogOn();
  assert.equal(logons(),1);
  f.resolver.logOnInFlight=false;
  f.resolver.steam._connecting=true;
  f.resolver.attemptLogOn();
  assert.equal(logons(),1);
  assert.equal([...f.timers].some(timer=>timer.ms===f.resolver.loginTimeoutMs),true);
  f.resolver.steam._connecting=false;
  f.resolver.steam.steamID=null;
  f.resolver.logOnInFlight=false;
  f.resolver.attemptLogOn();
  assert.equal(logons(),2);
  f.resolver.close();
});
test('loggedOn starts CS2 and relaunches until the Game Coordinator connects',()=>{
  const f=fixture();
  f.resolver.steam.emit('loggedOn');
  const played=()=>f.calls.filter(call=>call.games);
  assert.deepEqual(played()[0],{games:[[]]});
  assert.deepEqual(played()[1],{games:[730]});
  assert.equal(f.resolver.ready,false);
  assert.equal(f.resolver.lastError,null);
  f.fire(f.resolver.gcConnectTimeoutMs);
  assert.match(f.resolver.lastError,/has not connected/);
  assert.equal(played().length,4);
  assert.deepEqual(played().at(-1),{games:[730]});
  f.resolver.gc.emit('connectedToGC');
  assert.equal(f.resolver.ready,true);
  assert.equal(f.resolver.lastError,null);
  assert.equal([...f.timers].some(timer=>timer.ms===f.resolver.gcConnectTimeoutMs),false);
  f.resolver.gc.emit('disconnectedFromGC');
  assert.equal(f.resolver.ready,false);
  assert.match(f.resolver.lastError,/disconnected/);
  assert.equal(played().at(-1).games[0],730);
  f.resolver.steam.emit('playingState',true,730);
  assert.equal(f.resolver.playingBlocked,true);
  assert.deepEqual(played().at(-1),{games:[730,true]});
  f.resolver.steam.emit('playingState',true,730);
  assert.equal(played().filter(call=>call.games[1]===true).length,1);
  f.resolver.close();
});
test('generateSteamGuardTotp produces deterministic 5-character Steam Guard codes',()=>{
  const {generateSteamGuardTotp}=require('./steam-gc');
  const secret=Buffer.from('12345678901234567890').toString('base64');
  const code1=generateSteamGuardTotp(secret,1700000010);
  const code2=generateSteamGuardTotp(secret,1700000025);
  const code3=generateSteamGuardTotp(secret,1700000040);
  assert.match(code1,/^[23456789BCDFGHJKMNPQRTVWXY]{5}$/);
  assert.equal(code1,code2);
  assert.notEqual(code1,code3);
  assert.equal(generateSteamGuardTotp(''), '');
});
test('a revoked token file automatically falls back to a newer STEAM_REFRESH_TOKEN and overwrites the file on login',()=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cs2-steam-fallback-'));
  const file=path.join(dir,'token');
  fs.writeFileSync(file,'revoked-file-token\n');
  try {
    const f=fixture({refreshToken:'fresh-env-token',refreshTokenFile:file});
    assert.deepEqual(f.calls[0],{refreshToken:'revoked-file-token'});
    f.resolver.steam.emit('error',Object.assign(Error('InvalidPassword'),{eresult:5}));
    assert.deepEqual(f.calls.at(-1),{refreshToken:'fresh-env-token'});
    f.resolver.steam.emit('loggedOn');
    assert.equal(fs.readFileSync(file,'utf8'),'fresh-env-token\n');
    f.resolver.close();
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
test('credential env vars mint a SteamClient refresh token on boot and recover after revocation without leaking secrets',async()=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cs2-steam-creds-'));
  const file=path.join(dir,'token');
  const logins=[];
  let mintCount=0;
  class FakeLoginSession extends EventEmitter {
    constructor(platform){super();this.platform=platform;this.refreshToken=null;}
    async startWithCredentials(opts){
      logins.push({platform:this.platform,...opts});
      mintCount+=1;
      if(opts.accountName==='guard-only')return {actionRequired:true};
      this.refreshToken=`minted-token-${mintCount}`;
      queueMicrotask(()=>this.emit('authenticated'));
      return {actionRequired:false};
    }
    cancelLoginAttempt(){}
  }
  try {
    const secret=Buffer.from('shared-secret-bytes!').toString('base64');
    const f=fixture({
      refreshToken:'',refreshTokenFile:file,
      accountName:'chaster_strike_bot',password:'super-secret-password',sharedSecret:secret,
      LoginSession:FakeLoginSession,EAuthTokenPlatformType:{SteamClient:1}
    });
    await new Promise(r=>setTimeout(r,20));
    assert.equal(logins.length,1);
    assert.equal(logins[0].platform,1);
    assert.equal(logins[0].accountName,'chaster_strike_bot');
    assert.match(logins[0].steamGuardCode,/^[23456789BCDFGHJKMNPQRTVWXY]{5}$/);
    assert.deepEqual(f.calls.at(-1),{refreshToken:'minted-token-1'});
    assert.equal(fs.readFileSync(file,'utf8'),'minted-token-1\n');
    f.resolver.steam.emit('error',Object.assign(Error('InvalidPassword'),{eresult:5}));
    await new Promise(r=>setTimeout(r,20));
    assert.equal(logins.length,2);
    assert.deepEqual(f.calls.at(-1),{refreshToken:'minted-token-2'});
    assert.equal(fs.readFileSync(file,'utf8'),'minted-token-2\n');
    f.resolver.close();

    const g=fixture({
      refreshToken:'',accountName:'guard-only',password:'super-secret-password',
      LoginSession:FakeLoginSession,EAuthTokenPlatformType:{SteamClient:1}
    });
    await new Promise(r=>setTimeout(r,20));
    assert.match(g.resolver.lastError,/Steam Guard confirmation required/);
    assert.equal(g.resolver.lastError.includes('super-secret-password'),false);
    g.resolver.close();
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

