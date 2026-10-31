'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const test = require('node:test');
const { keychainCommand, createKeychain } = require('./keychain');
const fs = require('fs');
const path = require('path');
const { trayMenu, wireTrayMenu } = require('./app/menu');
const { CHASTER_SIGN_IN, accountsRemovedOnSignOut, companionView, parseChasterSession, parseOmertaSession, parsePiShock, parseSteamSession } = require('./app/session');
const { GAMES } = require('./app/games');
const { signInWithChaster } = require('./chaster-auth');
const { signInWithOmerta, signInWithSteam } = require('./desktop-auth');

test('linux keychain uses secret-tool and windows uses Credential Manager without the secret in argv', () => {
  const linux = keychainCommand('linux', 'save', { account: 'chaster' });
  assert.equal(linux.file, 'secret-tool');
  assert.equal(linux.stdin, true);
  assert.equal(linux.args.includes('super-secret-token'), false);
  const windows = keychainCommand('win32', 'save', { account: 'chaster' });
  assert.equal(windows.file, 'powershell.exe');
  assert.match(windows.script, /CredWrite/);
  assert.equal(windows.args.join(' ').includes('super-secret-token'), false);
  assert.throws(() => keychainCommand('darwin', 'save', { account: 'chaster' }), /Windows Credential Manager and Linux libsecret/);
});

test('the keychain store writes the secret on stdin', async () => {
  let seen = '';
  const store = createKeychain({
    platform: 'linux',
    spawnImpl(file, args) {
      assert.equal(file, 'secret-tool');
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = { write(value) { seen += value; }, end() { process.nextTick(() => child.emit('close', 0)); } };
      return child;
    }
  });
  await store.save('chaster', 'super-secret-token');
  assert.match(seen, /super-secret-token/);
});

test('the tray stays at Open, Sign in with Chaster, and Quit until the wearer is signed in', () => {
  const signedOut = companionView({ signedIn: false });
  assert.equal(signedOut.showPiShock, false);
  assert.equal(signedOut.showSignIn, true);
  assert.equal(signedOut.status, 'Signed out');
  assert.deepEqual(signedOut.tray.map(item => item.label), ['Open', 'Sign in with Steam', 'Sign in with Chaster', 'Sign in with Omerta', 'Quit']);
  const clicks = [];
  const wired = wireTrayMenu(signedOut.tray, {
    open: () => clicks.push('open'),
    signIn: () => clicks.push('signIn'),
    quit: () => clicks.push('quit')
  });
  wired.find(item => item.id === 'signIn').click();
  assert.deepEqual(clicks, ['signIn']);
  const signedIn = companionView({ signedIn: true, dryRun: true });
  assert.equal(signedIn.showPiShock, true);
  assert.deepEqual(signedIn.tray.map(item => item.label).filter(Boolean), ['Test mode', 'Open', 'Test beep', 'Calibrate', 'Test mode', 'Sign out', 'Quit']);
  assert.equal(signedIn.tray.find(item => item.id === 'testMode').checked, true);
  assert.equal(accountsRemovedOnSignOut().includes('pishock'), false);
  assert.deepEqual(accountsRemovedOnSignOut(), ['chaster', 'steam', 'omerta']);
});

test('the sign-in button matches Chaster’s login control and the shock form starts hidden', () => {
  const html = fs.readFileSync(path.join(__dirname, 'app', 'index.html'), 'utf8');
  const button = html.slice(html.indexOf('id="signIn"'), html.indexOf('</button>', html.indexOf('id="signIn"')));
  assert.match(button, new RegExp(CHASTER_SIGN_IN.label));
  assert.match(html, new RegExp(`background: ${CHASTER_SIGN_IN.background}`));
  assert.match(html, new RegExp(`border-radius: ${CHASTER_SIGN_IN.radius}`));
  assert.match(html, /font-family: Nunito, system-ui, sans-serif/);
  assert.match(html, /font-weight: 600/);
  assert.match(html, /font-size: 16px/);
  assert.match(html, /padding: 8px 16px/);
  assert.match(button, /chaster-sign-in-mark/);
  assert.equal(button.includes('ghost'), false);
  assert.match(html, /data-signed-in="no"/);
  assert.match(html, /body\[data-signed-in="yes"\] form \{ display: grid; \}/);
  assert.match(html, /<h1>LockLink<\/h1>/);
  assert.equal(html.includes('Chaster companion'), false);
  assert.equal(html.includes('18+'), false);
  assert.match(html, /font-family: Questrial/);
  assert.match(html, /questrial-regular\.ttf/);
  assert.match(html, /prefers-reduced-motion:\s*reduce/);
  assert.match(html, /id="signInSteam"/);
  assert.match(html, /Sign in with Steam/);
  assert.match(html, /id="signInOmerta"/);
  assert.match(html, /Sign in with Omerta/);
  assert.match(html, /id="gameGrid"/);
  assert.match(html, /src="games\.js"/);
  assert.equal(parseChasterSession('{"accessToken":"abc"}'), true);
  assert.equal(parseChasterSession('{}'), false);
  assert.equal(parsePiShock('{"username":"a","apiKey":"b","code":"c"}').apiKey, 'b');
  assert.equal(parseSteamSession('{"provider":"steam","companionOnly":true,"steamId":"76561198000000000","sessionToken":"sealed"}'), true);
  assert.equal(parseSteamSession('{"provider":"steam","companionOnly":false,"steamId":"76561198000000000","sessionToken":"sealed"}'), false);
  assert.equal(parseOmertaSession('{"provider":"omerta","companionOnly":false,"deviceToken":"device"}'), true);
  assert.equal(parseOmertaSession('{"provider":"omerta","companionOnly":true,"deviceToken":"device"}'), false);
});

test('sign-in opens our API and redeems the loopback code', async () => {
  const opened = [];
  const tokens = await signInWithChaster({
    apiBase: 'https://omerta.example',
    open: async url => opened.push(url),
    listen(ready) {
      const done = ready(4312, () => {});
      done('handoff-code', '');
    },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://omerta.example/chasterstrike/companion/oauth/redeem');
      assert.equal(JSON.parse(options.body).code, 'handoff-code');
      return { ok: true, json: async () => ({ accessToken: 'access-1', refreshToken: 'refresh-1' }) };
    }
  });
  assert.equal(opened[0], 'https://omerta.example/chasterstrike/companion/oauth/start?loopback=http%3A%2F%2F127.0.0.1%3A4312%2Fcallback');
  assert.equal(tokens.accessToken, 'access-1');
  assert.equal(Object.hasOwn(tokens, 'client_secret'), false);
});

test('Steam and Omerta sign-in stay on the server and the app stores no secret', async () => {
  const opened = [];
  const steam = await signInWithSteam({
    apiBase: 'https://omerta.example',
    open: async url => opened.push(url),
    listen(ready) {
      const done = ready(4312, () => {});
      done(new URL('http://127.0.0.1:4312/callback?code=steam-code'));
    },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://omerta.example/chasterstrike/companion/oauth/steam/redeem');
      assert.equal(JSON.parse(options.body).code, 'steam-code');
      return { ok: true, json: async () => ({ provider: 'steam', steamId: '76561198000000000', sessionToken: 'sealed', companionOnly: true }) };
    }
  });
  assert.equal(opened[0], 'https://omerta.example/chasterstrike/companion/oauth/steam/start?loopback=http%3A%2F%2F127.0.0.1%3A4312%2Fcallback');
  assert.equal(steam.companionOnly, true);
  assert.equal(Object.hasOwn(steam, 'client_secret'), false);
  const omertaOpened = [];
  const omerta = await signInWithOmerta({
    apiBase: 'https://omerta.example',
    randomBytes: () => Buffer.alloc(32, 1),
    open: async url => omertaOpened.push(url),
    listen(ready) {
      const done = ready(4313, () => {});
      const back = new URL('http://127.0.0.1:4313/oauth/callback?grant=grant-1');
      back.searchParams.set('state', '01'.repeat(32));
      done(back);
    },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://omerta.example/api/locklink/oauth/claim');
      assert.equal(JSON.parse(options.body).deviceName, 'LockLink');
      return { ok: true, json: async () => ({ deviceToken: 'device-1', hud: { lockTitle: 'Lock' } }) };
    }
  });
  const start = new URL(omertaOpened[0]);
  assert.equal(start.pathname, '/api/locklink/oauth/start');
  assert.equal(start.searchParams.get('returnTo'), 'http://127.0.0.1:4313/oauth/callback');
  assert.equal(start.searchParams.get('desktopState'), '01'.repeat(32));
  assert.equal(omerta.provider, 'omerta');
  assert.equal(omerta.companionOnly, false);
  assert.equal(omerta.deviceToken, 'device-1');
});

test('the game list shows real integration status and no official logos', () => {
  const byId = Object.fromEntries(GAMES.map(game => [game.id, game]));
  assert.equal(byId.cs2.status, 'working');
  assert.equal(byId.gmod.status, 'beta');
  assert.match(byId.gmod.note, /20261018052000_garrys_lock_rules\.sql/);
  assert.equal(byId.webfishing.status, 'beta');
  assert.match(byId.webfishing.note, /GDWeave/);
  assert.equal(byId.tf2.status, 'beta');
  assert.equal(byId.css.status, 'beta');
  assert.equal(byId.cs16.status, 'beta');
  assert.equal(byId.destiny2.status, 'coming-soon');
  assert.match(byId.destiny2.note, /Bungie\.net/);
  assert.equal(byId.marathon.status, 'coming-soon');
  assert.match(byId.marathon.note, /Destiny 2/);
  assert.match(byId.marathon.note, /has not published a Marathon API/);
  assert.equal(byId.minecraft.status, 'coming-soon');
  assert.equal(GAMES.every(game => game.officialLogo === false), true);
  const source = fs.readFileSync(path.join(__dirname, 'app', 'games.js'), 'utf8');
  assert.equal(/https?:\/\/[^\s'"]+\.(?:png|svg|ico)|steamcdn|steampowered/i.test(source), false);
  const appFiles = ['app/index.html', 'app/renderer.js', 'app/games.js', 'app/preload.js', 'desktop-auth.js', 'chaster-auth.js'];
  for (const file of appFiles) {
    const text = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.equal(/CHASTER_CLIENT_SECRET|BUNGIE_CLIENT|STEAM_API_KEY/.test(text), false, file);
  }
});
