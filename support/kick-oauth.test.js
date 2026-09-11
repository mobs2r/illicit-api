'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8');

test('Kick authorization uses the official OAuth host, minimal scope and PKCE',()=>{
  const block=source.slice(source.indexOf('  kick: {',source.indexOf('const DIRECT_OAUTH_PROVIDERS')),source.indexOf('  xbox:',source.indexOf('const DIRECT_OAUTH_PROVIDERS')));
  assert.match(block,/authorizationUrl: 'https:\/\/id\.kick\.com\/oauth\/authorize'/);
  assert.match(block,/tokenUrl: 'https:\/\/id\.kick\.com\/oauth\/token'/);
  assert.match(block,/scope: 'user:read'/);
  assert.match(block,/pkce: true/);
  assert.match(source,/setupHint: `Register this exact redirect URI in Kick:/);
});
