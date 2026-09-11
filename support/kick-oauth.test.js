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
test('SoundCloud is a full PKCE sign-in and Tumblr uses configured OAuth 2 credentials',()=>{
  const direct=source.indexOf('const DIRECT_OAUTH_PROVIDERS');
  const soundcloud=source.slice(source.indexOf('  soundcloud: {',direct),source.indexOf('  tumblr: {',direct));
  const tumblr=source.slice(source.indexOf('  tumblr: {',direct),source.indexOf('  yandex:',direct));
  assert.match(soundcloud,/authorizationUrl: 'https:\/\/secure\.soundcloud\.com\/authorize'/);
  assert.match(soundcloud,/pkce: true/);
  assert.doesNotMatch(soundcloud,/linkOnly: true/);
  assert.match(tumblr,/clientId: TUMBLR_CLIENT_ID/);
  assert.match(tumblr,/authorizationUrl: 'https:\/\/www\.tumblr\.com\/oauth2\/authorize'/);
  assert.match(tumblr,/tokenUrl: 'https:\/\/api\.tumblr\.com\/v2\/oauth2\/token'/);
  assert.match(tumblr,/userInfoUrl: 'https:\/\/api\.tumblr\.com\/v2\/user\/info'/);
  assert.match(source,/app\.get\('\/auth\/tumblr\/callback'/);
});
