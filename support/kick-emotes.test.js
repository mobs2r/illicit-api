'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createKickEmotes, subscriptionEvidence, catalogEmotes, verifyDelivery, readCatalog, BADGE_TTL_MS, PUBLIC_KEY } = require('./kick-emotes');
const now = Date.parse('2026-09-12T12:00:00Z');
const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const identity = { providerUserId: '555' };
const chat = () => ({ broadcaster: { user_id: 676, channel_slug: 'xqc' }, sender: { user_id: 555,
  identity: { badges: [{ type: 'subscriber', count: 6 }] } }, created_at: new Date(now).toISOString() });
function delivery(body = chat(), event = 'chat.message.sent') {
  const raw = Buffer.from(JSON.stringify(body));
  const headers = { 'kick-event-message-id': 'test-123', 'kick-event-message-timestamp': new Date(now).toISOString(),
    'kick-event-type': event, 'kick-event-version': '1' };
  headers['kick-event-signature'] = crypto.sign('RSA-SHA256', Buffer.concat([
    Buffer.from(`${headers['kick-event-message-id']}.${headers['kick-event-message-timestamp']}.`), raw
  ]), pair.privateKey).toString('base64');
  return { raw, headers };
}
const groups = [
  { id: 'Global', emotes: [{ id: 1, name: 'Hello', channel_id: null, subscribers_only: false },
    { id: 4, name: 'NotGlobal', channel_id: 668, subscribers_only: true }] },
  { id: 668, emotes: [{ id: 2, name: 'SubHello', channel_id: 668, subscribers_only: true },
    { id: 3, name: 'WrongChannel', channel_id: 99, subscribers_only: true }] }
];
function network() {
  const calls = [];
  return { calls, fetchImpl: async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify(url.includes('/api/v2/') ? { id: 668, user_id: 676 } : groups));
  } };
}

test('badge proof belongs only to the actual sender and expires, regardless of tenure', () => {
  const [proof] = subscriptionEvidence('chat.message.sent', chat(), now);
  assert.equal(proof.userId, '555');
  assert.equal(proof.months, 6);
  assert.equal(proof.expiresAt.getTime(), now + BADGE_TTL_MS);
  for (const change of [
    data => { data.sender.identity.badges = [{ type: 'moderator' }]; },
    data => { data.replies_to = { sender: data.sender }; data.sender = { user_id: 999 }; },
    data => { data.sender.is_anonymous = true; },
    data => { data.broadcaster.channel_slug = '../evil'; },
    data => { data.created_at = new Date(now - 6 * 60000).toISOString(); },
    data => { delete data.broadcaster.user_id; }
  ]) {
    const data = chat(); change(data);
    assert.deepEqual(subscriptionEvidence('chat.message.sent', data, now), []);
  }
  assert.deepEqual(subscriptionEvidence('App\\Events\\ChatMessageEvent', chat(), now), [], 'unsigned Pusher/browser claims are not a webhook');
});

test('new, renewed and gifted subscriptions use explicit expiry and correct recipients', () => {
  const body = { ...chat(), subscriber: { user_id: 555 }, giftees: [{ user_id: 555 }, { user_id: 777 }, { user_id: 777 }],
    expires_at: new Date(now + 30 * 86400000).toISOString() };
  for (const event of ['channel.subscription.new', 'channel.subscription.renewal', 'channel.subscription.gifts']) {
    const proofs = subscriptionEvidence(event, body, now);
    assert.equal(proofs.length, event.endsWith('gifts') ? 2 : 1);
    assert.equal(proofs[0].expiresAt.toISOString(), body.expires_at);
    assert.equal(proofs[0].months, null);
    assert.deepEqual(subscriptionEvidence(event, { ...body, expires_at: 'invalid' }, now), []);
    assert.deepEqual(subscriptionEvidence(event, { ...body, expires_at: new Date(now - 1).toISOString() }, now), []);
  }
});

test('exact-byte RSA verification rejects tampering, stale or future delivery, and missing signatures', () => {
  assert.equal(crypto.createPublicKey(PUBLIC_KEY).asymmetricKeyType, 'rsa');
  const { headers, raw } = delivery();
  assert.equal(verifyDelivery(headers, raw, pair.publicKey, now), true);
  assert.equal(verifyDelivery(headers, Buffer.concat([raw, Buffer.from(' ')]), pair.publicKey, now), false);
  assert.equal(verifyDelivery(headers, raw, pair.publicKey, now + 6 * 60000), false);
  assert.equal(verifyDelivery(headers, raw, pair.publicKey, now - 6 * 60000), false);
  assert.equal(verifyDelivery({}, raw, pair.publicKey, now), false);
});

test('catalog IDs are stable, images use Kick CDN, and subscriber emotes fail closed', () => {
  const globals = catalogEmotes(groups);
  assert.deepEqual(globals.map(e => e.name), ['kick_1']);
  const unlocked = catalogEmotes(groups, { slug: 'xqc', subscribed: true, expectedChannelId: '668' });
  assert.deepEqual(unlocked.map(e => e.name), ['kick_1', 'kick_2']);
  assert.equal(unlocked[1].iconUrl, 'https://files.kick.com/emotes/2/fullsize');
  assert.equal(unlocked[1].entitlement, 'subscription');
  assert.equal(catalogEmotes(groups, { slug: 'xqc', subscribed: true, expectedChannelId: '999' }).length, 1);
  assert.throws(() => catalogEmotes({ html: 'challenge' }));
});

test('unsigned webhook never queries the database; valid proof is identity-bound and replay-safe', async () => {
  const calls = [];
  const service = createKickEmotes({ publicKey: pair.publicKey, now: () => now });
  const client = { query: async (...args) => { calls.push(args); return { rows: [] }; } };
  const { raw, headers } = delivery();
  assert.equal(await service.receive({}, raw, client), 401);
  assert.equal(calls.length, 0);
  assert.equal(await service.receive(headers, raw, client), 204);
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /FROM public.auth_identities ai WHERE ai.provider = 'kick' AND ai.provider_user_id = \$1/);
  assert.match(calls[0][0], /observed_at < EXCLUDED.observed_at/);
  assert.equal(calls[0][1][0], '555');
  const ignored = delivery({ ...chat(), sender: { user_id: 123 } });
  assert.equal(await service.receive(ignored.headers, ignored.raw, client), 204);
  assert.equal(calls.length, 1);
  await assert.rejects(service.receive(headers, raw, { query: async () => { throw new Error('Database offline'); } }), /Database offline/);
});

test('catalog caching never caches subscription access; expiry/unlink stops new use', async () => {
  const net = network(); const service = createKickEmotes({ ...net, now: () => now });
  let rows = [{ channel_slug: 'xqc', broadcaster_user_id: '676', expires_at: new Date(now + 60000) }];
  const db = { query: async (sql, values) => { assert.match(sql, /expires_at > now\(\)/); assert.equal(values[0], '555'); return { rows }; } };
  let result = await service.load(identity, db);
  assert.equal(result.emotes.length, 2);
  await service.load(identity, db);
  assert.equal(net.calls.length, 3, 'Two catalogs and one channel ownership lookup are shared');
  rows = [];
  result = await service.load(identity, db);
  assert.equal(result.emotes.length, 1, 'Old catalog does not grant old access');
  rows = [{ channel_slug: 'xqc', broadcaster_user_id: '999', expires_at: new Date(now + 60000) }];
  assert.equal((await service.load(identity, db)).emotes.length, 1, 'Renamed/reassigned slug is not a different subscription');
});

test('globals remain usable without a subscription migration, and errors are retried with backoff', async () => {
  const service = createKickEmotes({ ...network(), now: () => now });
  const result = await service.load(identity, { query: async () => { throw new Error('Missing table'); } });
  assert.equal(result.emotes.length, 1);
  assert.equal(result.state, 'degraded');
  let calls = 0;
  const failed = createKickEmotes({ now: () => now, fetchImpl: async () => { calls++; return new Response('Denied', { status: 403 }); } });
  const db = { query: async () => ({ rows: [] }) };
  assert.equal((await failed.load(identity, db)).emotes.length, 0);
  await failed.load(identity, db);
  assert.equal(calls, 1);
  await assert.rejects(readCatalog(network().fetchImpl, '../secret'));
  await assert.rejects(readCatalog(async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)), 'kick'), /too large/);
});

test('a subscription expiring during catalog retrieval does not survive in the result', async () => {
  let time = now;
  const service = createKickEmotes({ now: () => time, fetchImpl: async url => {
    if (url.endsWith('/emotes/xqc')) time += 120000;
    return new Response(JSON.stringify(url.includes('/api/v2/') ? { id: 668, user_id: 676 } : groups));
  } });
  const result = await service.load(identity, { query: async () => ({ rows: [
    { channel_slug: 'xqc', broadcaster_user_id: '676', expires_at: new Date(now + 60000) }
  ] }) });
  assert.deepEqual(result.emotes.map(e => e.name), ['kick_1']);
});

test('Omerta mounts raw-body verification before JSON and uses the same entitlements for send and reactions', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(server.indexOf("app.post('/webhooks/kick'") < server.indexOf('app.use(express.json('));
  assert.match(server, /mergeChatEmotes\(steamEmotes, twitchEmotes, kick.emotes, discordEmotes, telegramEmotes\)/);
  assert.doesNotMatch(server, /Kick does not expose viewer subscription emotes/);
  assert.match(server, /await loadAvailableChatEmotes\(accountId, client/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, 'atlantis/server.js'), 'utf8'), /kick-emotes|webhooks\/kick/);
});
