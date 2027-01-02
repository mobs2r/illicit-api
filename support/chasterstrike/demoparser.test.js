'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { PATCHED, canUsePatched, loadDemoparser } = require('./demoparser.cjs');

const WORKER = path.join(__dirname, 'parse-demo-worker.cjs');
const CACHED_TEST_DEMO = path.join(__dirname, '..', '..', '.cache', 'demoparser', 'src', 'src', 'parser', 'test_demo.dem');

test('loadDemoparser exposes required CS2 parser entrypoints', () => {
  const parser = loadDemoparser();
  for (const fn of ['parseHeader', 'parsePlayerInfo', 'parseEvents', 'parseTicks']) {
    assert.equal(typeof parser[fn], 'function', `missing ${fn}`);
  }
  const isLinuxX64Glibc = process.platform === 'linux' && process.arch === 'x64' && Boolean(process.report?.getReport?.()?.header?.glibcVersionRuntime);
  if (isLinuxX64Glibc && fs.existsSync(PATCHED)) {
    assert.equal(canUsePatched(process), true);
  }
});

test('parse-demo-worker surfaces CHASTERSTRIKE_ERROR cleanly on malformed demo input', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-worker-test-'));
  const badDemo = path.join(dir, 'corrupt.dem');
  try {
    fs.writeFileSync(badDemo, Buffer.concat([Buffer.from('PBDEMS2\0', 'binary'), Buffer.alloc(1024, 0xff)]));
    let stderr = '';
    assert.throws(() => {
      try {
        execFileSync(process.execPath, [WORKER, badDemo, Buffer.from('76561197960265729').toString('base64url')], {
          encoding: 'utf8',
          timeout: 30000
        });
      } catch (err) {
        stderr = String(err.stderr || '');
        throw err;
      }
    });
    assert.match(stderr, /CHASTERSTRIKE_ERROR:/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parse-demo-worker parses a real CS2 demo when available in local build cache', { skip: !fs.existsSync(CACHED_TEST_DEMO) }, () => {
  const parser = loadDemoparser();
  const players = parser.parsePlayerInfo(CACHED_TEST_DEMO);
  assert.ok(Array.isArray(players) && players.length > 0);
  const steamId = String(players[0].steamid || players[0].steam_id);
  const stdout = execFileSync(process.execPath, [WORKER, CACHED_TEST_DEMO, Buffer.from(steamId).toString('base64url')], {
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024
  });
  const stats = JSON.parse(stdout);
  assert.equal(stats.playerSteamId, steamId);
  assert.ok(typeof stats.mapName === 'string' && stats.mapName.length > 0);
  assert.ok(Number.isFinite(stats.kills) && Number.isFinite(stats.deaths));
});
