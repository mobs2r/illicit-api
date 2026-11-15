'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { DEFAULT_DEMO_BYTES, compressedByteCap, demoByteCap } = require('../../services/cs2-demo-resolver/resolver');

const root = path.join(__dirname, '..', '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const resolverServer = fs.readFileSync(path.join(root, 'services/cs2-demo-resolver/server.js'), 'utf8');
const rootEnv = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
const resolverEnv = fs.readFileSync(path.join(root, 'services/cs2-demo-resolver/.env.example'), 'utf8');

test('Omerta and the resolver share one 512 MiB demo cap', () => {
  assert.equal(DEFAULT_DEMO_BYTES, 512 * 1024 * 1024);
  assert.match(server, /Number\(MAX_CS2_DEMO_BYTES\) \|\| 512 \* 1024 \* 1024/);
  assert.doesNotMatch(server, /160 \* 1024 \* 1024/);
  assert.match(resolverServer, /demoByteCap\(process\.env\.MAX_DECOMPRESSED_DEMO_BYTES \|\| process\.env\.MAX_CS2_DEMO_BYTES, DEFAULT_DEMO_BYTES\)/);
  assert.match(resolverServer, /compressedByteCap\(process\.env\.MAX_COMPRESSED_DEMO_BYTES, MAX_DECOMPRESSED_BYTES\)/);
  assert.doesNotMatch(resolverServer, /Math\.min\(512 \* 1024 \* 1024, Math\.max\(1024 \* 1024, Number\(process\.env\.MAX_COMPRESSED_DEMO_BYTES\)/);
  const guard = resolverServer.indexOf('stat.size > MAX_DECOMPRESSED_BYTES');
  const publish = resolverServer.indexOf('published.set(token');
  assert.ok(guard > 0 && publish > guard);
  assert.match(rootEnv, /MAX_CS2_DEMO_BYTES=536870912/);
  assert.match(resolverEnv, /MAX_DECOMPRESSED_DEMO_BYTES=536870912/);
  assert.match(resolverEnv, /MAX_COMPRESSED_DEMO_BYTES=536870912/);
  assert.doesNotMatch(resolverEnv, /MAX_COMPRESSED_DEMO_BYTES=83886080/);
});

test('the shared demo cap follows the environment and stays inside the hard bounds', () => {
  assert.equal(demoByteCap(undefined), 512 * 1024 * 1024);
  assert.equal(demoByteCap(''), 512 * 1024 * 1024);
  assert.equal(demoByteCap('0'), 512 * 1024 * 1024);
  assert.equal(demoByteCap(String(160 * 1024 * 1024)), 160 * 1024 * 1024);
  assert.equal(demoByteCap(String(3 * 1024 * 1024 * 1024)), 2048 * 1024 * 1024);
  assert.equal(demoByteCap('100'), 1024 * 1024);
});

test('a stale 80 MiB compressed cap cannot reject a replay that fits after decompression', () => {
  const decompressed = 512 * 1024 * 1024;
  assert.equal(compressedByteCap(80 * 1024 * 1024, decompressed), decompressed);
  assert.equal(compressedByteCap('83886080', decompressed), decompressed);
  assert.equal(compressedByteCap(undefined, decompressed), decompressed);
  assert.equal(compressedByteCap('', decompressed), decompressed);
  assert.equal(compressedByteCap(1024 * 1024 * 1024, decompressed), decompressed);
  assert.equal(compressedByteCap(80 * 1024 * 1024, 1024 * 1024 * 1024), 1024 * 1024 * 1024);
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.equal(server.split('shareCodeResultStatus(').length - 1, 2);
  assert.match(server, /Demo parsing timed out\. The match stays queued\./);
  assert.match(server, /The demo resolver did not respond in time\. The match stays queued\./);
});
