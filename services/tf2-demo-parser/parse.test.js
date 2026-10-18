'use strict';

process.env.TF2_PARSER_SHARED_TOKEN = 'parser-test-token';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { parseDemoBytes, privateAddress, runParser, safeDemoUrl, summarizeFile } = require('./parse');
const { createServer } = require('./server');

const STEAM = '76561198024494988';

function fakeSpawn(code, stdout) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      if (stdout) child.stdout.emit('data', Buffer.from(stdout));
      child.emit('close', code);
    });
    return child;
  };
}

async function request(port, method, pathname, body, token) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method, path: pathname,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    }, res => {
      const parts = [];
      res.on('data', chunk => parts.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(parts).toString('utf8');
        resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : {} });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('demo URLs stay on public demos.tf hosts', async () => {
  assert.equal(privateAddress('10.1.1.1'), true);
  assert.equal(privateAddress('1.1.1.1'), false);
  assert.equal(privateAddress('::1'), true);
  let lookups = 0;
  await assert.rejects(
    () => safeDemoUrl('https://evil.example/match.dem', async () => { lookups += 1; return [{ address: '1.1.1.1' }]; }),
    /demos\.tf/
  );
  assert.equal(lookups, 0);
  const allowed = await safeDemoUrl('https://freezer.demos.tf/aa/match.dem', async () => [{ address: '1.1.1.1', family: 4 }]);
  assert.equal(allowed.hostname, 'freezer.demos.tf');
  await assert.rejects(
    () => safeDemoUrl('https://static.demos.tf/aa/match.dem', async () => [{ address: '127.0.0.1', family: 4 }]),
    /public address/
  );
});

test('the parser binary result is normalized and a missing player is rejected', async () => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'peen-fortress-test-'));
  const filePath = path.join(directory, 'match.dem');
  await fs.promises.writeFile(filePath, Buffer.concat([Buffer.from('HL2DEMO\0'), Buffer.alloc(8)]));
  try {
    await assert.rejects(
      () => summarizeFile(filePath, STEAM, { spawn: fakeSpawn(3) }),
      error => error.statusCode === 422
    );
    const report = JSON.stringify({
      parser: 'peen-fortress-parse',
      header: { map: 'cp_process', duration: 30 },
      players: [{ steamId: STEAM, name: 'Wearer', kills: 2, deaths: 1, classes: [{ class: 'scout', seconds: 30, spawns: 1 }], weapons: [{ weapon: 'scattergun', kills: 2, deaths: 1 }] }],
      deaths: [{ tick: 4, seconds: 1, weapon: 'scattergun', role: 'killer', killerClass: 'scout', victimClass: 'spy' }],
      chat: [{ text: 'gg' }]
    });
    const summary = await summarizeFile(filePath, STEAM, { spawn: fakeSpawn(0, report) });
    assert.equal(summary.stats.classes.scout.seconds, 30);
    assert.equal(summary.stats.weaponKills.scattergun.kills, 2);
    assert.equal(summary.stats.deathTimeline[0].role, 'killer');
    assert.match(summary.sha256, /^[a-f0-9]{64}$/);
    await assert.rejects(() => runParser('missing-bin', [filePath], 1000, () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      process.nextTick(() => child.emit('error', new Error('spawn')));
      return child;
    }), error => error.statusCode === 503);
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true });
  }
  await assert.rejects(() => parseDemoBytes(Buffer.from('not-a-demo'), STEAM, { spawn: fakeSpawn(0, '{}') }), error => error.statusCode === 422);
});

test('the http service authenticates, stays single-flight, and hides internals', async () => {
  let release;
  let markStarted;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { markStarted = resolve; });
  const server = createServer({
    parseDemoUrl: async () => {
      markStarted();
      await gate;
      return { sha256: 'abc', map: 'cp_process', durationSeconds: 12, scoreboardMerged: true, stats: { source: 'demos_tf', kills: 1, chat: ['hi'] } };
    },
    parseDemoBytes: async () => ({ sha256: 'def', map: 'pl_upward', stats: { source: 'upload', kills: 0 } })
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    assert.equal((await request(port, 'GET', '/health')).body.parser, 'peen-fortress-parse');
    assert.equal((await request(port, 'POST', '/parse', { demoUrl: 'https://freezer.demos.tf/a.dem' })).status, 401);
    const first = request(port, 'POST', '/parse', { demoUrl: 'https://freezer.demos.tf/a.dem', steamId: STEAM }, 'parser-test-token');
    await started;
    assert.equal((await request(port, 'POST', '/parse', { demoUrl: 'https://freezer.demos.tf/a.dem' }, 'parser-test-token')).status, 503);
    release();
    const ok = await first;
    assert.equal(ok.status, 200);
    assert.equal(ok.body.stats.chat[0], 'hi');
    assert.equal(ok.body.map, 'cp_process');
  } finally {
    release();
    await new Promise(resolve => server.close(resolve));
  }
});

function upload(port, body, { token = 'parser-test-token', finish = true } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/parse/upload',
      headers: {
        'Content-Type': 'application/octet-stream',
        Authorization: `Bearer ${token}`,
        ...(finish && body ? { 'Content-Length': body.length } : {})
      }
    }, res => {
      const parts = [];
      res.on('data', chunk => parts.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(parts).toString('utf8');
        resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : {} });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    if (finish) req.end();
  });
}

test('an upload is streamed to the parser with a size limit and a request timeout', async () => {
  const streamed = createServer({
    parseDemoStream: async (stream) => {
      assert.equal(Buffer.isBuffer(stream), false);
      const parts = [];
      for await (const chunk of stream) parts.push(chunk);
      assert.equal(Buffer.concat(parts).toString(), 'HL2DEMO');
      return { sha256: 'abc', map: 'cp_process', stats: { source: 'upload', kills: 1 } };
    }
  });
  await new Promise(resolve => streamed.listen(0, '127.0.0.1', resolve));
  try {
    const ok = await upload(streamed.address().port, Buffer.from('HL2DEMO'));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.map, 'cp_process');
    assert.equal(ok.body.stats.kills, 1);
  } finally {
    await new Promise(resolve => streamed.close(resolve));
  }

  const limited = createServer({ maxBytes: 8, timeoutMs: 2000 });
  await new Promise(resolve => limited.listen(0, '127.0.0.1', resolve));
  try {
    const tooBig = await upload(limited.address().port, Buffer.alloc(20, 1));
    assert.equal(tooBig.status, 413);
  } finally {
    await new Promise(resolve => limited.close(resolve));
  }

  const slow = createServer({ timeoutMs: 50 });
  await new Promise(resolve => slow.listen(0, '127.0.0.1', resolve));
  try {
    const timed = await upload(slow.address().port, Buffer.from('HL2DEMO'), { finish: false });
    assert.equal(timed.status, 408);
  } finally {
    await new Promise(resolve => slow.close(resolve));
  }
});
