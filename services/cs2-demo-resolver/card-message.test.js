'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { sendCard, attachCardSession } = require('./card-message');
const { cardFixture, imageUrl } = require('./card-fixture.cjs');
const id = '76561198000000001';
const steam = () => ({ steamID: {}, myFriends: { [id]: 3 } });

test('Steam authorization error 16 refreshes once with a new upload identity before one commit',async()=>{
  const client=steam();let starts=0,logins=0;
  const f=cardFixture(client,{fetch:async url=>{
    if(url.includes('/beginfileupload/')&&++starts===1)return Response.json({success:16,message:'A server error occurred. (16)'},{status:400});
  }});
  const login=client.webLogOn;client.webLogOn=()=>{logins++;login();};
  await sendCard(client,id,imageUrl);
  assert.equal(logins,1);assert.equal(starts,2);
  const begin=f.calls.filter(call=>call.url.includes('/beginfileupload/'));
  assert.notEqual(begin[0].body.get('file_sha'),begin[1].body.get('file_sha'));
  assert.equal(begin[0].signal,begin[1].signal,'Retry shares the original request deadline');
  const commits=f.calls.filter(call=>call.url.includes('/commitfileupload/'));
  assert.equal(commits.length,1);assert.equal(commits[0].body.get('file_sha'),begin[1].body.get('file_sha'));
});
test('persistent authorization failure stays retryable, but commit error 16 is never replayed',async()=>{
  for(const phase of ['beginfileupload','commitfileupload']){
    const client=steam(),f=cardFixture(client,{fetch:async url=>url.includes('/'+phase+'/')?Response.json({success:16},{status:400}):null});
    await assert.rejects(sendCard(client,id,imageUrl),error=>error.beforeDelivery===(phase==='beginfileupload'));
    assert.equal(f.calls.filter(call=>call.url.includes('/'+phase+'/')).length,phase==='beginfileupload'?2:1);
  }
});

test('native image upload commits once to recipient without sending BBCode or leaking cookies to image hosts', async () => {
  const client = steam(), f = cardFixture(client);
  assert.deepEqual(await sendCard(client, id, imageUrl), { image: true, sent: true });
  assert.equal(f.calls.length, 4);
  const [card, begin, put, commit] = f.calls;
  assert.equal(card.headers, undefined);
  assert.equal(begin.body.get('file_size'), String(f.png.length));
  assert.match(begin.body.get('file_sha'), /^[a-f0-9]{40}$/);
  assert.match(begin.body.get('file_name'), /^\d+_[a-f0-9]{12}_chaster-strike\.png$/);
  assert.equal(commit.body.get('file_sha'), begin.body.get('file_sha'));
  assert.equal(commit.body.get('file_name'), begin.body.get('file_name'));
  assert.equal(begin.body.get('file_image_width'), '1200');
  assert.equal(begin.headers.Cookie, 'sessionid=fixture-session; steamLoginSecure=fixture-secret');
  assert.deepEqual(put.headers, { 'x-ms-blob-type': 'BlockBlob', Authorization: 'SharedKey fixture-upload-signature', 'x-custom-upload-signature': 'fixture-signature' });
  assert.deepEqual(put.body, f.png);
  assert.equal(commit.body.get('friend_steamid'), id);
  assert.equal(commit.body.get('ugcid'), '18446744073709551000');
  assert.equal(commit.body.get('hmac'), 'fixture-hmac');
  assert.equal(commit.body.get('success'), '1');
  assert.ok(f.calls.every(call => call.redirect === 'error'));
  attachCardSession(client); assert.equal(client.listenerCount('webSession'), 1);
});

test('rejects untrusted card hosts, malformed PNGs, oversize bodies and upload destinations before commit', async () => {
  for (const url of ['http://127.0.0.1/a.png', imageUrl + '?x=1']) {
    const client = steam(), f = cardFixture(client);
    await assert.rejects(sendCard(client, id, url)); assert.equal(f.calls.length, 0);
  }
  for (const headers of [{ 'Content-Type': 'text/html' }, { 'Content-Type': 'image/png', 'Content-Length': 5000000 }]) {
    const client = steam(), f = cardFixture(client, { fetch: async () => new Response('bad', { headers }) });
    await assert.rejects(sendCard(client, id, imageUrl)); assert.equal(f.calls.length, 1);
  }
  const client = steam(), f = cardFixture(client, { fetch: async () => new Response(Buffer.alloc(40), { headers: { 'Content-Type': 'image/png' } }) });
  await assert.rejects(sendCard(client, id, imageUrl), /Invalid card image/); assert.equal(f.calls.length, 1);
  for (const host of ['127.0.0.1', 'evil.example', 'steamugc.blob.core.windows.net.evil.example']) {
    const client = steam(), f = cardFixture(client);
    f.begin.result.url_host = host;
    await assert.rejects(sendCard(client, id, imageUrl), /Untrusted/); assert.equal(f.calls.length, 2);
  }
});

test('session expiry is refreshed for a later attempt, never by replaying an ambiguous commit', async () => {
  const client = steam(); let expired = true, logins = 0;
  const f = cardFixture(client, { fetch: async url => url.includes('/beginfileupload/') && expired ? new Response(null, { status: 401 }) : null });
  await assert.rejects(sendCard(client, id, imageUrl), error => error.httpStatus === 401 && error.beforeDelivery);
  const login = client.webLogOn; client.webLogOn = () => { logins++; login(); }; expired = false;
  await sendCard(client, id, imageUrl); assert.equal(logins, 1);
  client.emit('disconnected'); await sendCard(client, id, imageUrl); assert.equal(logins, 2);
  const other = steam(), g = cardFixture(other, { fetch: async url => { if (url.includes('/commitfileupload/')) throw Error('timeout'); } });
  await assert.rejects(sendCard(other, id, imageUrl), error => error.message === 'timeout' && error.beforeDelivery === false);
  assert.equal(g.calls.filter(c => c.url.includes('/commitfileupload/')).length, 1);
});

test('upload rejection, revoked friendship and unconfirmed commit never count as delivery', async () => {
  for (const mode of ['upload', 'friend', 'commit']) {
    const client = steam(), f = cardFixture(client, { commit: { success: 2 }, fetch: async (url, options) => {
      if (options.method === 'PUT' && mode === 'upload') return new Response(null, { status: 500 });
      if (options.method === 'PUT' && mode === 'friend') client.myFriends[id] = 0;
    } });
    await assert.rejects(sendCard(client, id, imageUrl));
    assert.equal(f.calls.filter(c => c.url.includes('/commitfileupload/')).length, mode === 'commit' ? 1 : 0);
  }
});

test('expired authorization refreshes once before upload and preserves Steam-supplied Google storage headers', async () => {
  const client = steam(); let starts = 0, logins = 0;
  const f = cardFixture(client, { fetch: async url => {
    if (url.includes('/beginfileupload/') && ++starts === 1) return new Response(null, { status: 403 });
  } });
  f.begin.result.url_host = 'steamcloud-us-west1.storage.googleapis.com';
  f.begin.result.request_headers.push({ name: 'Content-Type', value: 'application/octet-stream' });
  const login = client.webLogOn; client.webLogOn = () => { logins++; login(); };
  await sendCard(client, id, imageUrl);
  assert.equal(logins, 1); assert.equal(starts, 2);
  const put = f.calls.find(c => c.method === 'PUT');
  assert.equal(put.headers.Authorization, 'SharedKey fixture-upload-signature');
  assert.equal(put.headers['Content-Type'], 'application/octet-stream');
  assert.equal(f.calls.filter(c => c.url.includes('/commitfileupload/')).length, 1);
});

test('repeated requests for the same card receive distinct Steam upload identities', async () => {
  const client = steam(), f = cardFixture(client);
  await sendCard(client, id, imageUrl); await sendCard(client, id, imageUrl);
  const requests = f.calls.filter(c => c.url.includes('/beginfileupload/'));
  assert.notEqual(requests[0].body.get('file_sha'), requests[1].body.get('file_sha'));
  assert.notEqual(requests[0].body.get('file_name'), requests[1].body.get('file_name'));
});

test('explicit diagnostic uploads a neutral pixel only and never includes a recipient or publishes a message', async () => {
  const client = steam(), f = cardFixture(client);
  await require('./card-message').probeCardUpload(client);
  assert.equal(f.calls.length, 6);
  for (const call of f.calls.filter(c => c.url.includes('/commitfileupload/'))) {
    assert.equal(call.body.get('success'), '0'); assert.equal(call.body.has('friend_steamid'), false);
    assert.equal(call.body.get('file_image_width'), '1');
  }
  assert.ok(f.calls.every(c => !c.url.includes('railway.app')));
});
