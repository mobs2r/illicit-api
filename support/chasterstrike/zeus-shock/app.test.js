'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const test = require('node:test');
const { keychainCommand, createKeychain } = require('./keychain');
const { trayMenu, wireTrayMenu } = require('./app/menu');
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

test('the tray menu exposes status, open, beep, calibrate, test mode, and quit', () => {
  const clicks = [];
  const wired = wireTrayMenu(trayMenu({ status: 'Test mode', dryRun: true }), {
    open: () => clicks.push('open'),
    beep: () => clicks.push('beep'),
    calibrate: () => clicks.push('calibrate'),
    testMode: () => clicks.push('testMode'),
    quit: () => clicks.push('quit')
  });
  assert.deepEqual(wired.map(item => item.label).filter(Boolean), ['Test mode', 'Open', 'Test beep', 'Calibrate', 'Test mode', 'Quit']);
  const testMode = wired.find(item => item.id === 'testMode');
  assert.equal(testMode.checked, true);
  testMode.click();
  wired.find(item => item.id === 'quit').click();
  assert.deepEqual(clicks, ['testMode', 'quit']);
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
