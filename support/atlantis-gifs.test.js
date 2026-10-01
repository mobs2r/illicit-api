'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.PRODUCT_PROFILE = 'atlantis';
const gifs = require('./atlantis-gifs');
const policy = require('./atlantis-policy');
const url = 'https://media.giphy.com/media/hello/giphy.gif';

test('media tickets cannot be forged, reused for another URL, or sent after expiry', () => {
  const now = Date.now();
  const ticket = gifs.authorize({ url }, now);
  assert.equal(gifs.approved(url, ticket.gifToken, now), true);
  for (const token of ['', 'true', ticket.gifToken + 'x', ticket.gifToken.replace(/.$/, 'z')]) {
    assert.equal(gifs.approved(url, token, now), false);
  }
  assert.equal(gifs.approved(url + '?other=1', ticket.gifToken, now), false);
  assert.equal(gifs.approved(url, ticket.gifToken, now + 3600000), false);
  assert.equal(gifs.authorize({ url: 'https://media.giphy.com.evil.test/x.gif' }), null);
  assert.equal(gifs.authorize({ url: 'http://media.giphy.com/x.gif' }), null);
});

test('Atlantis allows approved picker sends but not arbitrary external GIFs or links', () => {
  const ticket = gifs.authorize({ url });
  const body = { body: '', gifUrl: url, gifToken: ticket.gifToken, channel: 'general' };
  let passed = false;
  policy.bodyPolicy({ path: '/api/chat/message', body }, { status() { throw Error('unexpected rejection'); } }, () => { passed = true; });
  assert.equal(passed, true);
  assert.doesNotThrow(() => policy.assertText('', body));
  assert.throws(() => policy.assertText('', { ...body, gifToken: '' }));
  assert.throws(() => policy.assertText('https://example.test', body));
  for (const patch of [{ gifToken: '' }, { channel: 'nsfw' }, { gifUrl: url + '?tampered=1' }]) {
    let status = 0;
    policy.bodyPolicy({ path: '/api/chat/message', body: { ...body, ...patch } }, {
      status(code) { status = code; return this; }, json() {}
    }, () => { throw Error('unsafe request passed'); });
    assert.equal(status, 403);
  }
  assert.equal(policy.httpAllowed('/api/chat/gifs/search'), true);
  assert.equal(policy.httpAllowed('/chat-assets/giphy.png'), true);
  assert.equal(policy.httpAllowed('/chat-assets/other.png'), false);
});

test('shipped UI exposes GIF picker and forwards its ticket through the send route', () => {
  const css = fs.readFileSync(path.join(__dirname, 'atlantis-interface.css'), 'utf8');
  assert.doesNotMatch(css, /#chatGifToggle|#communityChatGifRow|#communityChatGifResults/);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /sendCommunityChatGif\(gif.url, gif.gifToken/);
  assert.match(html, /const payload = \{ body: '', gifUrl, gifToken,/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /gifToken: req\.body\?\.gifToken/);
});
