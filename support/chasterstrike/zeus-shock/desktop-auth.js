'use strict';

// Browser handoff for Steam OpenID and an existing Omerta account.
// The app sends no client secret and stores only what the server returns.

const crypto = require('crypto');
const http = require('http');

function listenOnce(ready) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>LockLink</title><p>You can close this tab and return to LockLink.</p>');
    if (typeof server.done === 'function') server.done(url);
  });
  server.listen(0, '127.0.0.1', () => {
    server.done = ready(server.address().port, () => server.close());
  });
  return server;
}

function originOf(apiBase) {
  const origin = String(apiBase || '').replace(/\/+$/, '');
  if (!origin) throw new Error('Set apiBaseUrl to this Omerta site before signing in.');
  return origin;
}

function assertNoSecret(body) {
  if (!body || typeof body !== 'object') return;
  for (const key of ['client_secret', 'clientSecret', 'apiKey', 'api_key']) {
    if (body[key]) throw new Error('The sign-in response included a secret.');
  }
}

function withTimeout(start, launch, fail) {
  return new Promise((resolve, reject) => {
    start((port, close) => {
      const timer = setTimeout(() => {
        close();
        reject(new Error(fail));
      }, 3 * 60 * 1000);
      launch(port).catch(error => {
        clearTimeout(timer);
        close();
        reject(error);
      });
      return url => {
        clearTimeout(timer);
        close();
        resolve(url);
      };
    });
  });
}

async function signInWithSteam({ apiBase, open, listen, fetchImpl = fetch }) {
  const origin = originOf(apiBase);
  const launch = open || (async () => {});
  const url = await withTimeout(listen || listenOnce, port => {
    const loopback = `http://127.0.0.1:${port}/callback`;
    return launch(`${origin}/chasterstrike/companion/oauth/steam/start?loopback=${encodeURIComponent(loopback)}`);
  }, 'Timed out waiting for Steam to return to this computer.');
  const code = url.searchParams.get('code') || '';
  const error = url.searchParams.get('error') || '';
  if (error || !code) throw new Error(error || 'Steam did not return a sign-in code.');
  const response = await fetchImpl(`${origin}/chasterstrike/companion/oauth/steam/redeem`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ code })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Could not finish Steam sign-in.');
  assertNoSecret(body);
  if (body.companionOnly !== true || body.provider !== 'steam' || body.accountId) {
    throw new Error('Steam sign-in did not return a companion session.');
  }
  return body;
}

async function signInWithOmerta({ apiBase, open, listen, fetchImpl = fetch, randomBytes = crypto.randomBytes }) {
  const origin = originOf(apiBase);
  const launch = open || (async () => {});
  const desktopState = randomBytes(32).toString('hex');
  const url = await withTimeout(listen || listenOnce, port => {
    const loopback = `http://127.0.0.1:${port}/oauth/callback`;
    const target = new URL(`${origin}/api/locklink/oauth/start`);
    target.searchParams.set('returnTo', loopback);
    target.searchParams.set('desktopState', desktopState);
    return launch(target.toString());
  }, 'Timed out waiting for Omerta to return to this computer.');
  if (url.searchParams.get('state') !== desktopState) throw new Error('Omerta returned a different sign-in state.');
  const grant = url.searchParams.get('grant') || '';
  const error = url.searchParams.get('error') || '';
  if (error || !grant) throw new Error(error || 'Omerta did not return a sign-in grant.');
  const response = await fetchImpl(`${origin}/api/locklink/oauth/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ grant, deviceName: 'LockLink' })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Could not finish Omerta sign-in.');
  assertNoSecret(body);
  if (!body.deviceToken) throw new Error('Omerta did not return a device session.');
  return { provider: 'omerta', companionOnly: false, deviceToken: body.deviceToken, hud: body.hud || null };
}

module.exports = { listenOnce, signInWithOmerta, signInWithSteam };
