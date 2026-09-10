'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../public/catalog');
const art = require('../public/item-art');
const { exactOrigin, embedOrigins, releaseMode } = require('../config');
const { render } = require('../support/render-neocities');
test('reviewed catalog has 80 arcade items and preserves original Atlantis ownership IDs', () => {
  assert.equal(catalog.length,85); assert.equal(new Set(catalog.map(i=>i.id)).size,85);
  assert.equal(catalog.filter(i=>i.source==='arcade').length,80);
  assert.ok(Object.isFrozen(catalog));
  for (const i of catalog) {
    assert.ok(Object.isFrozen(i)); assert.ok(Number.isSafeInteger(i.price)&&i.price>0);
    assert.ok(['ball','cue_ball','cue','felt','trail','badge'].includes(i.slot));
    assert.match(i.color,/^#[a-f\d]{6}$/i);
    const svg=decodeURIComponent(art(i).split(',')[1]);
    assert.match(svg,/<svg /); assert.doesNotMatch(svg,/<script|<foreignObject|href=/i);
  }
  assert.deepEqual(catalog.filter(i=>i.slot==='badge').map(i=>i.id),['navigator','trident']);
  for(const id of ['pearl','tidal','sunbeam','navigator','trident']) assert.ok(catalog.some(i=>i.id===id));
  assert.equal(catalog.find(i=>i.id==='nonbinaryTrail').name,'Non-Binary Pride Trail');
  assert.deepEqual(catalog.filter(i=>i.slot==='ball' && /^pool\d$/.test(i.id)).map(i=>i.price),[35,35,35,35,35,35,35]);
});
test('iframe origins are exact HTTPS origins, never CSP fragments or prefix matches', () => {
  const origin='https://mobs2r.neocities.org';
  assert.deepEqual(embedOrigins(origin+','+origin),[origin]); assert.deepEqual(embedOrigins(),[]);
  for (const value of ['https://*.neocities.org','http://neocities.org','https://host.test/path','https://host.test/','https://name:password@host.test','https://host.test?x','https://host.test#x',"https://host.test; script-src *"]) assert.throws(()=>exactOrigin(value));
});
test('missing password never accidentally makes a deployment public', () => {
  for(const flag of [undefined,'false','TRUE','1']) assert.throws(()=>releaseMode({ATLANTIS_PUBLIC_RELEASE:flag}));
  assert.doesNotThrow(()=>releaseMode({ATLANTIS_PUBLIC_RELEASE:'true'}));
  assert.doesNotThrow(()=>releaseMode({ATLANTIS_PRIVATE_PASSWORD:'password'}));
});
test('Neocities artifact pins the backend and validates the actual frame sender', () => {
  for(const origin of ['https://illicit.page','https://illicit.up.railway.app','https://omerta.test','https://your-atlantis-host.example']) assert.throws(()=>render(origin));
  const html=render('https://atlantis.test');
  assert.doesNotMatch(html,/__ATLANTIS_ORIGIN__|allow-forms|allow-top-navigation|allow-camera|allow-microphone/);
  assert.match(html,/event.origin !== origin/); assert.match(html,/event.source !== frame.contentWindow/);
  assert.match(html,/routes.has\(location.hash.slice\(1\)\)/); assert.match(html,/allow-popups-to-escape-sandbox/);
});
