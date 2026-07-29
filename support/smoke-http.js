'use strict';

const { spawn } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const port = 32000 + (process.pid % 1000);
const baseUrl = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server.js'], {
  cwd: root,
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(port),
    API_BASE_URL: baseUrl,
    FRONTEND_URL: baseUrl,
    ALLOWED_ORIGINS: 'https://allowed-smoke.example',
    DATABASE_URL: 'postgresql://invalid:invalid@127.0.0.1:1/invalid',
    SUPABASE_DB_URL: '',
    POSTGRES_URL: '',
    API_SECRET: 'smoke-api-secret-0000000000000000',
    SESSION_SECRET: 'smoke-session-secret-000000000000'
  },
  stdio: ['ignore', 'ignore', 'ignore']
});

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitForServer() {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Smoke server exited with code ${child.exitCode}`);
    try {
      await fetch(`${baseUrl}/health`);
      return;
    } catch (err) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  throw new Error('Smoke server did not become reachable');
}

async function stopServer() {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise(resolve => child.once('exit', resolve)),
    new Promise(resolve => setTimeout(resolve, 2500))
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function run() {
  await waitForServer();
  const allowed = await fetch(`${baseUrl}/api/auth/config`, {
    headers: { Origin: 'https://allowed-smoke.example' }
  });
  const allowedBody = await allowed.text();
  assert(allowed.status === 200, `Expected public auth config 200, received ${allowed.status}`);
  assert(!/(?:chaster|e621|lovense|pishock)/i.test(allowedBody), 'Public auth config exposed an adult provider');
  assert(allowed.headers.get('cache-control') === 'no-store', 'API response was cacheable');
  assert(Boolean(allowed.headers.get('x-request-id')), 'API response omitted its request id');

  const adultProofPreflight = await fetch(`${baseUrl}/api/chat/history`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://allowed-smoke.example',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization,x-adult-session'
    }
  });
  assert(adultProofPreflight.status === 204, `Expected adult-session preflight 204, received ${adultProofPreflight.status}`);
  assert(/x-adult-session/i.test(adultProofPreflight.headers.get('access-control-allow-headers') || ''), 'CORS preflight rejected the adult-session header');

  const blocked = await fetch(`${baseUrl}/api/auth/config`, {
    headers: { Origin: 'https://attacker.mmm.page' }
  });
  assert(blocked.status === 403, `Expected unlisted mmm.page tenant 403, received ${blocked.status}`);

  const malformed = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { Origin: 'https://allowed-smoke.example', 'Content-Type': 'application/json' },
    body: '{'
  });
  assert(malformed.status === 400, `Expected malformed JSON 400, received ${malformed.status}`);
  assert((await malformed.text()).includes('Malformed JSON body'), 'Malformed JSON response was not normalized');

  for (const request of [
    { path: '/api/inventory/overview', init: {} },
    { path: '/api/inventory/salvage/quote', init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instanceIds: [] }) } },
    { path: '/api/inventory/workshop/craft', init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipeId: 'field-repair-kit' }) } },
    { path: '/api/chasterstrike/dashboard', init: {} }
  ]) {
    const response = await fetch(`${baseUrl}${request.path}`, request.init);
    assert(response.status === 503, `Expected disconnected ${request.path} to stop at readiness with 503, received ${response.status}`);
  }

  const missing = await fetch(`${baseUrl}/api/not-a-route`, {
    headers: { Origin: 'https://allowed-smoke.example' }
  });
  assert(missing.status === 404, `Expected unknown API route 404, received ${missing.status}`);
  assert((await missing.json()).error === 'Not found', 'Unknown API route did not return JSON');

  const health = await fetch(`${baseUrl}/health`);
  const healthBody = await health.json();
  assert(health.status === 503, `Expected disconnected readiness 503, received ${health.status}`);
  assert(healthBody.status === 'degraded' && healthBody.db === 'disconnected', 'Readiness payload did not report degraded database state');

  const embeddedApp = await fetch(`${baseUrl}/?embed=mmm`, {
    headers: { 'Accept-Encoding': 'gzip' }
  });
  const embeddedHtml = await embeddedApp.text();
  assert(embeddedApp.status === 200, `Expected mmm.page application 200, received ${embeddedApp.status}`);
  assert(embeddedApp.headers.get('content-encoding') === 'gzip', 'Large application document was not gzip compressed');
  assert(embeddedHtml.includes("launchParams.get('embed') === 'mmm'"), 'Served application omitted mmm.page embed mode');
  assert(/frame-ancestors[^;]*https:\/\/\*\.mmm\.page/i.test(embeddedApp.headers.get('content-security-policy') || ''), 'CSP does not allow published mmm.page frames');

  const chasterStrikeApp = await fetch(`${baseUrl}/chaster-strike`);
  const chasterStrikeHtml = await chasterStrikeApp.text();
  assert(chasterStrikeApp.status === 200, `Expected Chaster-Strike application route 200, received ${chasterStrikeApp.status}`);
  assert(chasterStrikeHtml.includes("if (routeWordFromLocation() === 'chaster-strike') return 'cs2'"), 'Chaster-Strike route does not open the CS2 app');

  console.log('HTTP smoke tests ok: CORS, adult-session preflight, SFW config, protected readiness, app routes, mmm.page compression/frame policy, JSON errors, 404s, and readiness.');
}

run()
  .catch(error => {
    console.error(`HTTP smoke tests failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(stopServer);
