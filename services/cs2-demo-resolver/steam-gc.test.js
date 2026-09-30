'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {SteamGcResolver}=require('./steam-gc');
function fixture(){
  const timers=new Set(),calls=[];
  class Steam extends EventEmitter {
    static EPersonaState={Online:1};static EResult={LoggedInElsewhere:6,LogonSessionReplaced:34,InvalidPassword:5};
    logOn(value){calls.push(value);}setPersona(){}gamesPlayed(...args){calls.push({games:args});}logOff(){calls.push('off');}
  }
  const resolver=new SteamGcResolver({refreshToken:'fixture-token',SteamUser:Steam,GlobalOffensive:EventEmitter,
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
