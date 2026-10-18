'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
const start = server.indexOf('function omertaChatStyle(');
const end = server.indexOf('async function loadOmertaChatStyle(', start);
const { omertaChatStyle, codcitySharedChat } = new Function(`${server.slice(start, end)}; return { omertaChatStyle, codcitySharedChat };`)();
const fonts = ['Arial', 'Press Start 2P', 'Roboto Mono'];

test('chat style keeps a #rrggbb colour and an allowlisted font', () => {
  assert.deepEqual(omertaChatStyle({
    profileNameColor: '#A1B2C3',
    profileNameFont: 'press start 2p'
  }, fonts), { color: '#a1b2c3', font: 'Press Start 2P' });
});

test('unset, short, and raw CSS colour or font values become null', () => {
  const rejected = [
    {},
    null,
    { profileNameColor: 'red', profileNameFont: 'Comic Sans MS' },
    { profileNameColor: 'aabbcc', profileNameFont: 'Arial; color: red' },
    { profileNameColor: '#fff', profileNameFont: 'expression(alert(1))' },
    { profileNameColor: '#aabbccdd', profileNameFont: '<style>' },
    { profileNameColor: '#aabbcc;background:url(x)', profileNameFont: 'Arial\nRoboto Mono' },
    { profileNameColor: ' #gg0000 ', profileNameFont: '' }
  ];
  for (const settings of rejected) {
    const chat = omertaChatStyle(settings, fonts);
    assert.equal(chat.color, null, JSON.stringify(settings));
    assert.equal(chat.font, null, JSON.stringify(settings));
  }
  assert.deepEqual(omertaChatStyle({ profileNameColor: '#00ff00', profileNameFont: 'nope' }, fonts), {
    color: '#00ff00',
    font: null
  });
});

test('Cod.City loadout and ticket redeem return the validated chat object', () => {
  const loadout = server.slice(
    server.indexOf("app.get('/api/integrations/codcity/loadout/:linkId'"),
    server.indexOf("app.get('/api/codcity/status'")
  );
  assert.match(loadout, /loadOmertaChatStyle\(link\.accountId\)/);
  assert.match(loadout, /res\.json\(\{ success: true, \.\.\.locker, chat \}\)/);
  const redeem = server.slice(
    server.indexOf("app.post('/api/integrations/codcity/ticket/redeem'"),
    server.indexOf("app.put('/api/integrations/codcity/profile'")
  );
  assert.match(redeem, /LEFT JOIN user_settings us ON us\.steam_id = p\.steam_id/);
  assert.match(redeem, /RETURNING t\.account_id, p\.username, p\.avatar, us\.settings/);
  assert.match(redeem, /const chat = codcitySharedChat\(player\.settings, privacy\.shareIdentity\)/);
  assert.match(redeem, /identity\.chat = chat/);
  assert.match(redeem, /locker: \{ \.\.\.locker, chat \}/);
  assert.doesNotMatch(redeem, /ALTER TABLE|ADD COLUMN/);
  assert.match(server.slice(start, end), /\^#\[0-9a-fA-F\]\{6\}\$/);
});

test('hidden identity sends chat null so colour and font cannot identify Player xxxxxx', () => {
  const settings = { profileNameColor: '#A1B2C3', profileNameFont: 'Press Start 2P' };
  assert.equal(codcitySharedChat(settings, false, fonts), null);
  assert.equal(codcitySharedChat(settings, undefined, fonts), null);
  assert.deepEqual(codcitySharedChat(settings, true, fonts), { color: '#a1b2c3', font: 'Press Start 2P' });
  const redeem = server.slice(
    server.indexOf("app.post('/api/integrations/codcity/ticket/redeem'"),
    server.indexOf("app.put('/api/integrations/codcity/profile'")
  );
  assert.match(redeem, /: \{ name: `Player \$\{String\(linkId\)\.slice\(0, 6\)\}`, avatar: null \}/);
  assert.match(redeem, /identity\.chat = chat/);
  assert.match(redeem, /locker: \{ \.\.\.locker, chat \}/);
  const loadout = server.slice(
    server.indexOf("app.get('/api/integrations/codcity/loadout/:linkId'"),
    server.indexOf("app.get('/api/codcity/status'")
  );
  assert.match(loadout, /link\.privacy\.shareIdentity \? loadOmertaChatStyle\(link\.accountId\) : null/);
  assert.match(loadout, /res\.json\(\{ success: true, \.\.\.locker, chat \}\)/);
});
