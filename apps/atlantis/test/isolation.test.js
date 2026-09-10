'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
test('public bundle is standalone and contains no excluded feature vocabulary',()=>{
  const root=path.join(__dirname,'../public');
  assert.deepEqual(fs.readdirSync(root).sort(),['app.js','catalog.js','index.html','item-art.js','style.css']);
  for (const file of fs.readdirSync(root)) {
    const text=fs.readFileSync(path.join(root,file),'utf8');
    assert.doesNotMatch(text,/READEM|chaster|e621|nsfw|18\+|roulette|pachinko|\bcrash\b|early access|illicit\.page/i,file);
  }
  for (const file of ['server.js','store.js','economy.js']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),/require\(['"]\.\.\//,file);
});
test('entry page assets resolve next to the HTML for both file and server URLs',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
  for (const asset of ['style.css','catalog.js','app.js']) assert.ok(html.includes(`="./${asset}"`));
  assert.ok(html.indexOf('./catalog.js') < html.indexOf('./app.js'));
  assert.equal(require('../economy').CATALOG,require('../public/catalog'));
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(match=>match[1]);
  assert.equal(new Set(ids).size,ids.length,'HTML IDs must be unique');
});
