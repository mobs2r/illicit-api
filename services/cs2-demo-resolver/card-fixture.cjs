'use strict';
const { EventEmitter } = require('node:events');
const { attachCardSession } = require('./card-message');
const imageUrl = 'https://illicit.up.railway.app/api/chasterstrike/cards/' + 'a'.repeat(64) + '.png';
function cardFixture(steam, overrides = {}) {
  Object.setPrototypeOf(steam, EventEmitter.prototype);
  EventEmitter.call(steam);
  const calls = [];
  const png = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png);
  png.write('IHDR', 12); png.writeUInt32BE(1200, 16); png.writeUInt32BE(630, 20);
  const begin = { timestamp: 123456, hmac: 'fixture-hmac', result: { ugcid: '18446744073709551000',
    use_https: true, url_host: 'steamugcquincy.blob.core.windows.net', url_path: '/cloud/fixture.dat',
    request_headers: [{ name: 'x-ms-blob-type', value: 'BlockBlob' }, { name: 'Authorization', value: 'SharedKey fixture-upload-signature' },
      { name: 'x-custom-upload-signature', value: 'fixture-signature' }, { name: 'Host', value: 'ignored' }, { name: 'Cookie', value: 'ignored' }] } };
  attachCardSession(steam, async (url, options) => {
    calls.push({ url, ...options });
    if (overrides.fetch) { const result = await overrides.fetch(url, options, calls); if (result) return result; }
    if (/^https:\/\/illicit\.up\.railway\.app\/api\/chasterstrike\/cards\/[ab]{64}\.png$/.test(url)) return new Response(png, { headers: { 'Content-Type': 'image/png' } });
    if (url.includes('/beginfileupload/')) return Response.json(overrides.begin || begin);
    if (options.method === 'PUT') return new Response(null, { status: 201 });
    if (url.includes('/commitfileupload/')) return Response.json(overrides.commit || { success: 1 });
    throw Error('Unexpected image request');
  });
  steam.webLogOn = () => { steam.emit('webSession', 'fixture-session', ['sessionid=fixture-session; Secure', 'steamLoginSecure=fixture-secret; Secure']); };
  steam.webLogOn();
  return { calls, png, begin, imageUrl };
}
module.exports = { cardFixture, imageUrl };
