'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MUSHRUM_FETCH_TIMEOUT_MS, createMushrumEvents, endpoint } = require('./mushrum-events');

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('the sender stays off unless both settings are present', () => {
  for (const env of [
    {},
    { MUSHRUM_URL: 'https://mushrum.example' },
    { MUSHRUM_API_KEY: 'secret' },
    { MUSHRUM_URL: '   ', MUSHRUM_API_KEY: 'secret' }
  ]) {
    let called = false;
    const events = createMushrumEvents(env, () => { called = true; return Promise.resolve({ ok: true }); });
    events.track({ event: 'login', properties: { provider: 'local' } });
    events.flush();
    assert.equal(events.enabled, false);
    assert.equal(called, false);
  }
});

test('events batch into one bearer POST and drop private fields', async () => {
  const calls = [];
  const events = createMushrumEvents({
    MUSHRUM_URL: 'https://mushrum.example/',
    MUSHRUM_API_KEY: 'secret-key'
  }, (url, init) => {
    calls.push({ url, init });
    return Promise.resolve({ ok: true });
  });
  events.track({
    event: 'message_sent',
    properties: {
      channel: 'room',
      body: 'hello there',
      content: 'secret chat',
      message: 'secret chat',
      email: 'person@example.com',
      ip: '203.0.113.10',
      name: 'Ada',
      provider: 'person@example.com'
    }
  });
  events.track({ event: 'page_view', properties: { path: '/', kind: 'home' } });
  events.track({ event: 'Not A Name', properties: { path: '/skip' } });
  events.flush();
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, endpoint('https://mushrum.example/'));
  assert.match(calls[0].url, /\/v1\/events$/);
  assert.equal(calls[0].init.headers.authorization, 'Bearer secret-key');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.equal(MUSHRUM_FETCH_TIMEOUT_MS, 10000);
  const payload = JSON.parse(calls[0].init.body);
  assert.equal(payload.events.length, 2);
  assert.deepEqual(payload.events[0].properties, { channel: 'room' });
  assert.deepEqual(payload.events[1].properties, { path: '/', kind: 'home' });
  assert.doesNotMatch(calls[0].init.body, /hello there|secret chat|person@example.com|203\.0\.113\.10|Ada/);
});

test('a failed post never throws', async () => {
  const events = createMushrumEvents({
    MUSHRUM_URL: 'https://mushrum.example',
    MUSHRUM_API_KEY: 'secret-key'
  }, async () => { throw new Error('collector down'); });
  assert.doesNotThrow(() => events.track({ event: 'error', properties: { method: 'POST', route: '/api/chat/message' } }));
  assert.doesNotThrow(() => events.flush());
  await tick();
});
