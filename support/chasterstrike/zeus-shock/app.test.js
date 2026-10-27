'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const test = require('node:test');
const { keychainCommand, createKeychain } = require('./keychain');
const fs = require('fs');
const path = require('path');
const { trayMenu, wireTrayMenu } = require('./app/menu');
const { CHASTER_SIGN_IN, accountsRemovedOnSignOut, companionView, parseChasterSession, parsePiShock } = require('./app/session');
const { signInWithChaster } = require('./chaster-auth');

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
  assert.deepEqual(signedOut.tray.map(item => item.label), ['Open', 'Sign in with Chaster', 'Quit']);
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
  assert.deepEqual(accountsRemovedOnSignOut(), ['chaster']);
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
  assert.equal(parseChasterSession('{"accessToken":"abc"}'), true);
  assert.equal(parseChasterSession('{}'), false);
  assert.equal(parsePiShock('{"username":"a","apiKey":"b","code":"c"}').apiKey, 'b');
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
