'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const session = require('express-session');
const { createApp, start } = require('../server');
const env = { ATLANTIS_ORIGIN:'http://localhost', ATLANTIS_SESSION_SECRET:'test-only-not-a-production-secret-1234', ATLANTIS_PRIVATE_PASSWORD:'private-test' };
const authorization = 'Basic '+Buffer.from('atlantis:private-test').toString('base64');
test('private HTTP boundary, CSRF, route allowlist and safe errors', async t => {
  const store = { ready:async()=>{} };
  const app = createApp({store,sessionStore:new session.MemoryStore(),env});
  const server = app.listen(0,'127.0.0.1'); await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (url,headers={})=>fetch(base+url,{headers});
  assert.equal((await get('/')).status,401);
  assert.equal((await get('/',{authorization:'Basic '+Buffer.from('private-test').toString('base64')})).status,401);
  assert.equal((await get('/health')).status,200);
  const home = await get('/',{authorization}); assert.equal(home.status,200);
  assert.equal((await get('/index.html',{authorization})).status,200);
  assert.equal((await get('/catalog.js',{authorization})).status,200);
  assert.ok(home.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  for (const path of ['/READEM.md','/server.js','/.env','/auth/kick','/auth/chaster','/api/roulette','/api/crash']) assert.equal((await get(path,{authorization})).status,404,path);
  const response = await get('/api/session',{authorization}); const body = await response.json();
  assert.equal(body.account,null); assert.deepEqual(body.providers,[]);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const post = headers=>fetch(base+'/api/daily',{method:'POST',headers:{authorization,cookie,...headers}});
  assert.equal((await post({})).status,403);
  assert.equal((await post({origin:'https://other.example','x-atlantis-csrf':body.csrf})).status,403);
  assert.equal((await post({origin:env.ATLANTIS_ORIGIN,'x-atlantis-csrf':body.csrf})).status,401);
  store.ready = async()=>{throw new Error('secret database connection string');};
  const failed = await get('/health'); assert.equal(failed.status,503); assert.ok(!(await failed.text()).includes('secret'));
});
test('production startup never falls back to Omerta environment variables', async()=>{
  await assert.rejects(start({DATABASE_URL:'not-used',SESSION_SECRET:'not-used'}),/ATLANTIS_DATABASE_URL is required/);
  await assert.rejects(start({...env,ATLANTIS_DATABASE_URL:'not-used',NODE_ENV:'production'}),/HTTPS/);
});
test('configured providers do not expose credentials; missing callback state fails closed',async t=>{
  const app=createApp({store:{ready:async()=>{}},sessionStore:new session.MemoryStore(),env:{...env,ATLANTIS_STEAM_API_KEY:'test-steam-secret',ATLANTIS_TWITCH_CLIENT_ID:'test-id',ATLANTIS_TWITCH_CLIENT_SECRET:'test-twitch-secret'}});
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  const result=await fetch(base+'/api/session',{headers:{authorization}});
  const text=await result.text();assert.deepEqual(JSON.parse(text).providers,['steam','twitch']);assert.ok(!text.includes('secret'));
  for(const provider of ['steam','twitch']){
    const callback=await fetch(`${base}/auth/${provider}/callback?state=forged&code=forged`,{headers:{authorization},redirect:'manual'});
    assert.equal(callback.status,302);assert.equal(callback.headers.get('location'),'/?signIn=failed');
  }
});

test('public iframe boundary is cookie-free for guests and blocks framed OAuth',async t=>{
  const app=createApp({store:{ready:async()=>{}},sessionStore:new session.MemoryStore(),env:{...env,ATLANTIS_PRIVATE_PASSWORD:'',ATLANTIS_PUBLIC_RELEASE:'true',ATLANTIS_EMBED_ALLOWED_ORIGINS:'https://mobs2r.neocities.org'}});
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  const config=await fetch(base+'/api/config');assert.equal(config.status,200);assert.equal(config.headers.get('set-cookie'),null);
  assert.deepEqual(await config.json(),{product:'atlantis',origin:'http://localhost',embedOrigins:['https://mobs2r.neocities.org']});
  const page=await fetch(base+'/');assert.match(page.headers.get('content-security-policy'),/frame-ancestors https:\/\/mobs2r\.neocities\.org;/);
  assert.equal((await fetch(base+'/auth/steam',{headers:{'Sec-Fetch-Dest':'iframe'}})).status,409);
  for(const path of ['/api/shop','/api/equip','/api/daily']) assert.equal((await fetch(base+path,{method:'POST'})).status,403);
  assert.equal((await fetch(base+'/item-art.js')).status,200);
});
