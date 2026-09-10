'use strict';
// Repository audit only. The independently deployable Atlantis app never reads Omerta.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
test('Atlantis snapshot preserves reviewed Omerta arcade IDs, prices, types and colors',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const match=html.match(/const BALL_CATALOG = (\[[\s\S]*?\n    \]);\s*\n\s*const SPINNER_RARES/);
  assert.ok(match,'Catalog boundary changed; review the source before updating the snapshot');
  const source=vm.runInNewContext('('+match[1]+')',Object.create(null),{timeout:100});
  const catalog=require('../apps/atlantis/public/catalog');
  const imported=catalog.filter(i=>i.source==='arcade');assert.equal(imported.length,80);
  for(const actual of imported){
    const expected=source.find(i=>i.id===actual.id);assert.ok(expected,actual.id);
    assert.ok(expected.price>0&&!expected.storeHidden&&!expected.nightOnly,actual.id);
    for(const key of ['price','color','rarity','trail','pool','pearlescent']) assert.equal(actual[key],expected[key],`${actual.id}.${key}`);
    assert.equal(actual.slot,expected.type,actual.id);
    assert.equal(actual.name,({ivoryCueBall:'Ivory Trident Ball',zapTrail:'Trident Trail'})[actual.id]||expected.name,actual.id);
  }
});
