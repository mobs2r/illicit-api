'use strict';

const http = require('http');

function signInWithChaster({ apiBase, open, listen, fetchImpl = fetch }) {
  const origin = String(apiBase || '').replace(/\/+$/, '');
  if (!origin) return Promise.reject(new Error('Set apiBaseUrl to this Omerta site before signing in.'));
  const start = listen || defaultListen;
  const launch = open || (async () => {});
  return new Promise((resolve, reject) => {
    start((port, close) => {
      const loopback = `http://127.0.0.1:${port}/callback`;
      const timer = setTimeout(() => {
        close();
        reject(new Error('Timed out waiting for Chaster to return to this computer.'));
      }, 3 * 60 * 1000);
      launch(`${origin}/chasterstrike/companion/oauth/start?loopback=${encodeURIComponent(loopback)}`).catch(error => {
        clearTimeout(timer);
        close();
        reject(error);
      });
      return (handoff, error) => {
        clearTimeout(timer);
        close();
        if (error || !handoff) {
          reject(new Error(error || 'Chaster did not return a sign-in code.'));
          return;
        }
        fetchImpl(`${origin}/chasterstrike/companion/oauth/redeem`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ code: handoff })
        }).then(async response => {
          const body = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(body.error || 'Could not finish Chaster sign-in.');
          if (body.client_secret || body.clientSecret) throw new Error('The sign-in response included a client secret.');
          resolve(body);
        }).catch(reject);
      };
    });
  });
}

function defaultListen(ready) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const code = url.searchParams.get('code') || '';
    const error = url.searchParams.get('error') || '';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Chaster-Strike</title><p>You can close this tab and return to the companion.</p>');
    if (server.done) server.done(code, error);
  });
  server.listen(0, '127.0.0.1', () => {
    const done = ready(server.address().port, () => server.close());
    server.done = done;
  });
}

async function reportZeusDeath({ apiBase, accessToken, lockId, deathId, fetchImpl = fetch }) {
  const origin = String(apiBase || '').replace(/\/+$/, '');
  if (!origin || !accessToken) return { sent: false, reason: 'not-signed-in' };
  const response = await fetchImpl(`${origin}/api/chasterstrike/companion/event`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({ kind: 'zeus-death', lockId, deathId, weapon: 'taser' })
  });
  const body = await response.json().catch(() => ({}));
  return { sent: response.ok, status: response.status, body };
}

module.exports = { reportZeusDeath, signInWithChaster };
