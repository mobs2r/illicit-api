'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function runPhp(args, env) {
  return spawnSync('php', ['-d', 'display_errors=0', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    maxBuffer: 6 * 1024 * 1024,
  });
}

test('the PHP front controller answers /health with JSON before the SPA', () => {
  const entry = fs.readFileSync(path.join(root, 'index.php'), 'utf8');
  const healthAt = entry.indexOf('vandambash_is_health_request');
  const htmlAt = entry.indexOf("header('Content-Type: text/html");
  assert.ok(healthAt > 0 && htmlAt > healthAt);

  const secret = 'vandambash-health-test-secret';
  const health = runPhp(['index.php'], {
    REQUEST_URI: '/health',
    SESSION_SECRET: 'configured',
    DATABASE_URL: `postgres://tester:${secret}@127.0.0.1:1/vandambash`,
    VANDAMBASH_HEALTH_PING: 'ok',
  });
  assert.equal(health.status, 0, health.stderr);
  assert.equal(health.stdout.includes(secret), false);
  assert.equal(health.stdout.includes('<!DOCTYPE'), false);
  const body = JSON.parse(health.stdout);
  assert.equal(body.product, 'vandambash');
  assert.equal(body.status, 'ok');
  assert.equal(body.readiness, 'ready');
  assert.equal(body.database, 'connected');
  assert.equal(body.index, 'readable');
  assert.equal(body.session_secret_configured, true);

  const degraded = runPhp(['index.php'], {
    REQUEST_URI: '/health?probe=1',
    SESSION_SECRET: '',
    DATABASE_URL: '',
    VANDAMBASH_HEALTH_PING: 'fail',
  });
  assert.equal(degraded.status, 0, degraded.stderr);
  const down = JSON.parse(degraded.stdout);
  assert.equal(down.status, 'degraded');
  assert.equal(down.database, 'unconfigured');
  assert.equal(down.session_secret_configured, false);
  assert.equal(down.readiness, 'degraded');

  const home = runPhp(['index.php'], { REQUEST_URI: '/', VANDAMBASH_HEALTH_PING: 'ok' });
  assert.equal(home.status, 0, home.stderr);
  assert.match(home.stdout.slice(0, 40), /<!DOCTYPE html/i);

  const code = runPhp(['-r', "require 'support/vandambash-health.php'; echo vandambash_health_result(getcwd())['code'];"], {
    SESSION_SECRET: '',
    DATABASE_URL: '',
    VANDAMBASH_HEALTH_PING: 'fail',
  });
  assert.equal(code.stdout, '503');
});

test('a database password is not part of the node probe command', () => {
  const source = fs.readFileSync(path.join(root, 'support/vandambash-health.php'), 'utf8');
  assert.match(source, /proc_open\(\[\$node, '-'\]/);
  assert.match(source, /SELECT 1/);
  assert.doesNotMatch(source, /echo .*DATABASE_URL|var_dump|error_log/);
});
