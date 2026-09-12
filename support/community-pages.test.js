'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createLibrary, steamMetadata, mediaUrl } = require('./game-library');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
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
test('both inventory and shop offer type sorting without replacing existing choices', () => {
  for(const id of ['inventorySort','shopSort']) {const start=html.indexOf(`id="${id}"`);assert.match(html.slice(start,html.indexOf('</select>',start)),/value="type"/);}
  assert.ok(html.includes("if (sortMode === 'type')") || html.includes("sort === 'type'"));
});
