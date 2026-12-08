'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { webhookEvent } = require('./extension');
const {
  acknowledgeUnhandledChasterWebhook,
  createChasterStrikeWebhookAuth
} = require('./webhook');

const USER = 'strike-hook';
const PASSWORD = 'correct horse';

function basic(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

function mount(username, password) {
  const app = express();
  let continued = 0;
  app.use(express.json({ limit: '256kb' }));
  app.post('/webhooks/chasterstrike', createChasterStrikeWebhookAuth({ username, password }), (req, res) => {
    if (acknowledgeUnhandledChasterWebhook(req, res)) return;
    continued += 1;
    res.status(200).json({ continued: true });
  });
  return { app, continued: () => continued };
}

async function withServer(app, run) {
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run(server.address().port);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function post(port, { username, password, body, headers = {} } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/webhooks/chasterstrike`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(username === undefined && password === undefined ? {} : { authorization: basic(username, password) }),
      ...headers
    },
    body: JSON.stringify(body === undefined ? {} : body)
  });
  const text = await response.text();
  return {
    status: response.status,
    wwwAuthenticate: response.headers.get('www-authenticate'),
    text
  };
}

test('authenticated unknown Chaster events are ignored with 204 and auth stays fail-closed', async () => {
  const lines = [];
  const original = console.info;
  console.info = (...args) => { lines.push(args); };
  try {
    const configured = mount(USER, PASSWORD);
    await withServer(configured.app, async port => {
      const unknown = await post(port, {
        username: USER,
        password: PASSWORD,
        body: {
          event: 'peer_verification.ended',
          requestId: 'req-unknown',
          data: { combination: 'must-not-log', sessionId: 'session-secret' }
        }
      });
      assert.equal(unknown.status, 204);
      assert.equal(unknown.text, '');
      assert.equal(configured.continued(), 0);

      const lockEvent = await post(port, {
        username: USER,
        password: PASSWORD,
        body: {
          event: 'lock_event.created',
          sentAt: '2026-11-04T12:00:01.000Z',
          requestId: 'V1StGXR8_Z5jdHi6B-myT',
          data: {
            sessionId: 'session-1',
            eventId: '6731b2c4e5f0a1b2c3d4e5f6',
            type: 'dice.rolled',
            payload: { combination: 'must-not-log' }
          }
        }
      });
      assert.equal(lockEvent.status, 204);
      assert.equal(lockEvent.text, '');

      const wrapped = await post(port, {
        username: USER,
        password: PASSWORD,
        body: { payload: { event: 'future.event', data: { token: 'iframe-token-secret' } } }
      });
      assert.equal(wrapped.status, 204);

      const testDelivery = await post(port, {
        username: USER,
        password: PASSWORD,
        body: {
          event: 'action_log.created',
          requestId: 'synthetic-attempt-01',
          test: true,
          data: { actionLog: { _id: 'log-1', lock: 'lock-1' }, sessionId: 'synthetic-session-01', combination: 'must-not-log' }
        }
      });
      assert.equal(testDelivery.status, 204);
      assert.equal(configured.continued(), 0);

      const headerOnly = await post(port, {
        username: USER,
        password: PASSWORD,
        body: { data: { combination: 'must-not-log' } },
        headers: { 'x-chaster-event': 'lock_event.created' }
      });
      assert.equal(headerOnly.status, 204);

      const handled = await post(port, {
        username: USER,
        password: PASSWORD,
        body: { event: 'extension_session.updated', data: { sessionId: 'session-1' } }
      });
      assert.equal(handled.status, 200);
      assert.deepEqual(JSON.parse(handled.text), { continued: true });
      assert.equal(configured.continued(), 1);

      const badPassword = await post(port, {
        username: USER,
        password: 'wrong',
        body: { event: 'lock_event.created' }
      });
      assert.equal(badPassword.status, 401);
      assert.equal(badPassword.wwwAuthenticate, 'Basic realm="Chaster-Strike webhook"');
      assert.deepEqual(JSON.parse(badPassword.text), { error: 'Invalid webhook credentials.' });
      assert.equal(badPassword.text.includes(PASSWORD), false);
      assert.equal(configured.continued(), 1);

      const missingHeader = await post(port, { body: { event: 'extension_session.created' } });
      assert.equal(missingHeader.status, 401);
      assert.deepEqual(JSON.parse(missingHeader.text), { error: 'Invalid webhook credentials.' });
    });

    const unconfigured = mount('', PASSWORD);
    await withServer(unconfigured.app, async port => {
      const missingUser = await post(port, {
        username: USER,
        password: PASSWORD,
        body: { event: 'lock_event.created', data: { combination: 'must-not-log' } }
      });
      assert.equal(missingUser.status, 503);
      assert.deepEqual(JSON.parse(missingUser.text), { error: 'Chaster-Strike webhooks are not configured.' });
      assert.equal(unconfigured.continued(), 0);
    });

    const missingPassword = mount(USER, '');
    await withServer(missingPassword.app, async port => {
      const response = await post(port, {
        username: USER,
        password: PASSWORD,
        body: { event: 'extension_session.created' }
      });
      assert.equal(response.status, 503);
      assert.deepEqual(JSON.parse(response.text), { error: 'Chaster-Strike webhooks are not configured.' });
      assert.equal(missingPassword.continued(), 0);
    });
  } finally {
    console.info = original;
  }

  const ignored = lines.filter(line => line[0] === 'Chaster-Strike webhook ignored');
  assert.equal(ignored.length, 5);
  assert.deepEqual(ignored.map(line => line[1]), [
    { event: 'peer_verification.ended', test: false },
    { event: 'lock_event.created', test: false },
    { event: 'future.event', test: false },
    { event: 'action_log.created', test: true },
    { event: 'lock_event.created', test: false }
  ]);
  const logged = JSON.stringify(ignored);
  assert.equal(logged.includes('must-not-log'), false);
  assert.equal(logged.includes('iframe-token-secret'), false);
  assert.equal(logged.includes('session-secret'), false);
  assert.equal(logged.includes(PASSWORD), false);
});

test('the Omerta route acknowledges unhandled events before persistence and keeps Basic Auth', () => {
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  const route = server.slice(
    server.indexOf("app.post('/webhooks/chasterstrike'"),
    server.indexOf('async function loadChasterStrikeContract')
  );
  assert.match(route, /requireChasterStrikeWebhookAuth/);
  assert.match(server, /const requireChasterStrikeWebhookAuth = createChasterStrikeWebhookAuth\(\{\s*username: CHASTER_STRIKE_WEBHOOK_USERNAME,\s*password: CHASTER_STRIKE_WEBHOOK_PASSWORD\s*\}\)/);
  const ack = route.indexOf('acknowledgeUnhandledChasterWebhook(req, res)');
  const database = route.indexOf('if (!dbConnected)');
  const rejected = route.indexOf('res.status(400)');
  assert.ok(ack > 0 && database > ack && rejected > database);
  assert.match(server, /chaster_extension_webhook_configured: Boolean\(CHASTER_STRIKE_WEBHOOK_USERNAME && CHASTER_STRIKE_WEBHOOK_PASSWORD\)/);
  assert.throws(() => webhookEvent({ event: 'extension_session.created', data: {} }), /session ID/);

  const readme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8');
  assert.match(readme, /Both `CHASTER_STRIKE_WEBHOOK_USERNAME`\s+and `CHASTER_STRIKE_WEBHOOK_PASSWORD` must be non-empty/);
  assert.match(readme, /\/health` reports\s+`integrations\.chaster_extension_webhook_configured`/);
});
