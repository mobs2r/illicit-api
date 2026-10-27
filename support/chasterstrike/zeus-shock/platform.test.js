'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveInstall, steamRoots } = require('./platform');
const { linuxCaptureSpec, startLinuxCapture, startPlaybackCapture } = require('./capture');

test('linux install paths prefer the native Steam library and skip Proton prefixes', () => {
  const home = '/home/wearer';
  const roots = steamRoots({ platform: 'linux', home, env: {} });
  assert.ok(roots.includes('/home/wearer/.steam/steam'));
  assert.ok(roots.includes('/home/wearer/.local/share/Steam'));
  assert.equal(roots.some(root => root.includes('compatdata')), false);
  const vdf = '"libraryfolders" { "1" { "path" "/mnt/games" } }';
  const vpk = '/mnt/games/steamapps/common/Counter-Strike Global Offensive/game/csgo/pak01_dir.vpk';
  const files = new Set([`${home}/.steam/steam/steamapps/libraryfolders.vdf`, vpk]);
  const install = resolveInstall({
    platform: 'linux',
    home,
    env: {},
    existsSync: file => files.has(file),
    readFileSync: () => vdf
  });
  assert.equal(install.platform, 'linux');
  assert.equal(install.cs2Dir, '/mnt/games/steamapps/common/Counter-Strike Global Offensive');
  assert.equal(install.consoleLogPath, '/mnt/games/steamapps/common/Counter-Strike Global Offensive/game/csgo/console.log');
  assert.equal(install.gsiCfgPath, '/mnt/games/steamapps/common/Counter-Strike Global Offensive/game/csgo/cfg/gamestate_integration_chasterstrike.cfg');
  assert.equal(install.vpkPath, vpk);
});

test('an explicit cs2Dir overrides discovery on Windows and Linux', () => {
  const linux = resolveInstall({
    platform: 'linux',
    home: '/home/wearer',
    cs2Dir: '/opt/cs2',
    existsSync: file => file === '/opt/cs2'
  });
  assert.equal(linux.consoleLogPath, '/opt/cs2/game/csgo/console.log');
  const windows = resolveInstall({
    platform: 'win32',
    env: {},
    cs2Dir: 'D:/Steam/steamapps/common/Counter-Strike Global Offensive',
    existsSync: () => true
  });
  assert.equal(windows.platform, 'windows');
  assert.equal(windows.gsiCfgDir, 'D:\\Steam\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg');
});

test('linux capture prefers pw-record, then parec, and names both when neither exists', () => {
  const pipewire = linuxCaptureSpec('auto', name => (name === 'pw-record' ? '/usr/bin/pw-record' : ''));
  assert.equal(pipewire.command, '/usr/bin/pw-record');
  assert.deepEqual(pipewire.args.slice(0, 2), ['--target', '@DEFAULT_MONITOR@']);
  const pulse = linuxCaptureSpec('auto', name => (name === 'parec' ? '/usr/bin/parec' : ''));
  assert.equal(pulse.command, '/usr/bin/parec');
  assert.equal(pulse.args[0], '--device=@DEFAULT_MONITOR@');
  assert.throws(() => linuxCaptureSpec('auto', () => ''), /pw-record/);
  assert.throws(() => linuxCaptureSpec('auto', () => ''), /parec/);
  assert.throws(() => linuxCaptureSpec('pipewire', () => ''), /pw-record is not on PATH/);
});

test('linux capture forwards monitor audio and windows stays on WASAPI', async () => {
  const { EventEmitter } = require('events');
  const chunks = [];
  const started = startLinuxCapture({
    backend: 'pulse',
    which: name => (name === 'parec' ? '/usr/bin/parec' : ''),
    onChunk: chunk => chunks.push(chunk),
    spawnImpl(command, args) {
      assert.equal(command, '/usr/bin/parec');
      assert.ok(args.includes('--device=@DEFAULT_MONITOR@'));
      const stdout = new EventEmitter();
      const child = new EventEmitter();
      child.stdout = stdout;
      child.stderr = new EventEmitter();
      child.stdin = new EventEmitter();
      child.kill = () => {};
      process.nextTick(() => stdout.emit('data', Buffer.from([1, 2, 3, 4])));
      return child;
    }
  });
  started.stop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(chunks.length, 1);
  const wasapi = startPlaybackCapture({
    platform: 'win32',
    backend: 'auto',
    onChunk() {},
    loader: () => ({
      LoopbackCapture: class {
        startSystemAudio(cb) { cb(Buffer.from([9])); }
        stop() {}
      }
    })
  });
  assert.match(wasapi.label, /WASAPI/);
});
