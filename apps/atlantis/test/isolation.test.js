'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
test('public bundle is standalone and contains no excluded feature vocabulary',()=>{
  const root=path.join(__dirname,'../public');
  assert.deepEqual(fs.readdirSync(root).sort(),['app.js','index.html','style.css']);
  for (const file of fs.readdirSync(root)) {
    const text=fs.readFileSync(path.join(root,file),'utf8');
    assert.doesNotMatch(text,/READEM|chaster|e621|nsfw|18\+|roulette|pachinko|\bcrash\b|early access|illicit\.page/i,file);
  }
  for (const file of ['server.js','store.js','economy.js']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),/require\(['"]\.\.\//,file);
});
