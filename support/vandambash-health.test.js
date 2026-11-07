'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function runPhp(args, env, unset = []) {
  const merged = { ...process.env, ...env };
  for (const key of unset) delete merged[key];
  return spawnSync('php', ['-d', 'display_errors=0', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: merged,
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

  const code = runPhp(['-r', `
    require 'support/vandambash-health.php';
    $result = vandambash_health_result(getcwd());
    vandambash_log_failed_checks($result['failed']);
    echo $result['code'];
  `], {
    SESSION_SECRET: '',
    DATABASE_URL: '',
    VANDAMBASH_HEALTH_PING: 'fail',
  });
  assert.equal(code.stdout, '200');
  assert.match(code.stderr, /vandambash health check failed: database/);
  assert.match(code.stderr, /vandambash health check failed: session_secret/);
  assert.doesNotMatch(code.stderr, /postgres:|SESSION_SECRET|index\.html/);
});

test('a database password is not part of the node probe command', () => {
  const source = fs.readFileSync(path.join(root, 'support/vandambash-health.php'), 'utf8');
  assert.match(source, /proc_open\(\[\$node, '-'\]/);
  assert.match(source, /connect_timeout/);
  assert.match(source, /statement_timeout/);
  assert.match(source, /SELECT 1/);
  assert.match(source, /error_log\('vandambash health check failed: ' \. \$name\)/);
  assert.doesNotMatch(source, /echo .*DATABASE_URL|var_dump|error_log\(\$.*getenv|error_log\(\$.*DATABASE/);
});

function assertClosedHealth(result, secret) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.includes(secret), false);
  assert.equal(result.stdout.includes('<'), false);
  assert.equal(/SQLSTATE|password|index\.html|DATABASE_URL|SESSION_SECRET=/.test(result.stdout), false);
  assert.equal(/SQLSTATE|password/.test(result.stderr || ''), false);
  const body = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(body).sort(), [
    'database', 'index', 'liveness', 'product', 'readiness', 'session_secret_configured', 'status'
  ]);
  assert.equal(body.product, 'vandambash');
  assert.equal(body.status, 'degraded');
  assert.equal(body.readiness, 'degraded');
  return body;
}

test('a down database, a slow database, and a missing session secret stay live and name the check', async () => {
  const net = require('node:net');
  const secret = 'probe-secret-value';
  const down = runPhp(['index.php'], {
    REQUEST_URI: '/health',
    SESSION_SECRET: 'configured',
    DATABASE_URL: `postgres://tester:${secret}@127.0.0.1:1/vandambash`,
    DATABASE_SSL: 'false',
    VANDAMBASH_HEALTH_PING: '',
  });
  const downBody = assertClosedHealth(down, secret);
  assert.equal(downBody.database, 'unreachable');
  assert.equal(downBody.session_secret_configured, true);
  const downCode = runPhp(['-r', "require 'support/vandambash-health.php'; echo vandambash_health_result(getcwd())['code'];"], {
    SESSION_SECRET: 'configured',
    DATABASE_URL: `postgres://tester:${secret}@127.0.0.1:1/vandambash`,
    DATABASE_SSL: 'false',
    VANDAMBASH_HEALTH_PING: '',
  });
  assert.equal(downCode.stdout, '200');
  assert.match(down.stderr, /vandambash health check failed: database/);
  assert.doesNotMatch(down.stderr, new RegExp(secret));

  const server = net.createServer(socket => { socket.pause(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const started = Date.now();
  let slow;
  try {
    slow = runPhp(['index.php'], {
      REQUEST_URI: '/health',
      SESSION_SECRET: 'configured',
      DATABASE_URL: `postgres://tester:${secret}@127.0.0.1:${port}/vandambash`,
      DATABASE_SSL: 'false',
      VANDAMBASH_HEALTH_PING: '',
    });
  } finally {
    server.close();
  }
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 6000, `slow probe took ${elapsed}ms`);
  const slowBody = assertClosedHealth(slow, secret);
  assert.equal(slowBody.database, 'unreachable');
  assert.equal(slowBody.session_secret_configured, true);

  const missing = runPhp(['index.php'], {
    REQUEST_URI: '/health',
    DATABASE_URL: `postgres://tester:${secret}@127.0.0.1:1/vandambash`,
    DATABASE_SSL: 'false',
    VANDAMBASH_HEALTH_PING: 'ok',
  }, ['SESSION_SECRET']);
  const missingBody = assertClosedHealth(missing, secret);
  assert.equal(missingBody.session_secret_configured, false);
  assert.equal(missingBody.database, 'connected');
  const missingCode = runPhp(['-r', "require 'support/vandambash-health.php'; echo vandambash_health_result(getcwd())['code'];"], {
    DATABASE_URL: `postgres://tester:${secret}@127.0.0.1:1/vandambash`,
    DATABASE_SSL: 'false',
    VANDAMBASH_HEALTH_PING: 'ok',
  }, ['SESSION_SECRET']);
  assert.equal(missingCode.stdout, '200');
  assert.match(missing.stderr, /vandambash health check failed: session_secret/);
  assert.doesNotMatch(missing.stderr, /vandambash health check failed: database/);
  assert.doesNotMatch(missing.stderr, new RegExp(secret));
});

test('a missing application shell is the only /health failure that is not live', () => {
  const secret = 'probe-secret-value';
  const broken = runPhp(['-r', `
    require 'support/vandambash-health.php';
    $dir = sys_get_temp_dir() . '/vandambash-health-' . getmypid();
    mkdir($dir);
    $result = vandambash_health_result($dir, function () { return false; });
    vandambash_log_failed_checks($result['failed']);
    echo $result['code'];
  `], {
    SESSION_SECRET: 'configured',
    DATABASE_URL: `postgres://tester:${secret}@127.0.0.1:1/vandambash`,
    VANDAMBASH_HEALTH_PING: 'fail',
  });
  assert.equal(broken.status, 0, broken.stderr);
  assert.equal(broken.stdout, '503');
  assert.match(broken.stderr, /vandambash health check failed: index/);
  assert.match(broken.stderr, /vandambash health check failed: database/);
  assert.doesNotMatch(broken.stdout + broken.stderr, new RegExp(secret));
  assert.doesNotMatch(broken.stderr, /index\.html|postgres:\/\//);
});
