'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const names = ['readCommunityGifLibrary', 'saveCommunityGif', 'showCommunityGifView', 'selectCommunityChatGif', 'renderCommunityChatGifs', 'renderChatReactions', 'renderChatReactionButton'];
const source = names.map(name => {
  const start = html.search(new RegExp(`^    (?:async )?function ${name}\\(`, 'm'));
  assert.notEqual(start, -1, name);
  return html.slice(start, html.indexOf('\n    }', start) + 6);
}).join('\n');
const gif = id => ({ giphyId: id, url: `https://media.giphy.com/media/${id}/giphy.gif`, title: id, provider: 'giphy', gifToken: 'do-not-store' });
function harness() {
  const storage = new Map(), sends = [], warnings = [], requests = [];
  const c = vm.createContext({
    currentUser: {}, account: 'one', thread: 'general', session: 'session',
    currentChatAccountId: () => c.account, currentCommunityChatThreadKey: () => c.thread,
    getSessionToken: () => c.session, getSessionAuthHeaders: () => ({}),
    API_BASE: 'https://example.test', communityChatGifSearchVersion: 0,
    communityChatGifView: 'trending', communityChatGifSelectionPending: false,
    communityChatGifPickerOpen: true, communityChatReactionMessageId: '',
    chatGifSearchInput: { value: 'hello' },
    chatGifResultsEl: { hidden: false, innerHTML: '', querySelectorAll: () => [] },
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    showToast: m => warnings.push(m), escapeHtml: s => String(s).replaceAll('<', '&lt;'),
    searchCommunityChatGifs() {},
    sendCommunityChatGif: async (...args) => { sends.push(args); return c.sendSuccess; },
    sendSuccess: true,
    fetch: (url) => new Promise(resolve => requests.push({ url, resolve })),
    normalizeChatEmoteName: s => s, communityChatEmoteLookup: new Map()
  });
  vm.runInContext(source, c);
  return { c, storage, sends, warnings, requests };
}
test('favorites toggle, persist per account and never store approval tokens', () => {
  const { c, storage } = harness();
  c.saveCommunityGif(gif('one'), true);
  assert.equal(c.readCommunityGifLibrary().favorites.length, 1);
  assert.ok(!storage.get('chat_gifs_v1:one').includes('do-not-store'));
  c.account = 'two';
  assert.equal(c.readCommunityGifLibrary().favorites.length, 0);
  c.account = 'one';
  c.saveCommunityGif(gif('one'), true);
  assert.equal(c.readCommunityGifLibrary().favorites.length, 0);
});
test('recent GIFs are deduplicated, newest-first and bounded', () => {
  const { c } = harness();
  for (let i = 0; i < 30; i++) c.saveCommunityGif(gif(String(i)));
  c.saveCommunityGif(gif('5'));
  const recent = c.readCommunityGifLibrary().recent;
  assert.equal(recent.length, 24);
  assert.equal(recent[0].giphyId, '5');
  assert.equal(new Set(recent.map(g => g.giphyId)).size, 24);
});
test('bad storage and unsafe URLs are ignored and storage denial is recoverable', () => {
  const { c, storage, warnings } = harness();
  storage.set('chat_gifs_v1:one', '{bad json');
  assert.equal(c.readCommunityGifLibrary().recent.length, 0);
  storage.set('chat_gifs_v1:one', JSON.stringify({ favorites: [{ ...gif('x'), url: 'javascript:alert(1)' }] }));
  assert.equal(c.readCommunityGifLibrary().favorites.length, 0);
  c.localStorage.setItem = () => { throw Error('denied'); };
  assert.equal(c.saveCommunityGif(gif('x'), true), false);
  assert.equal(warnings.length, 1);
});
test('saved GIFs refresh their ticket and repeated selections cannot send twice', async () => {
  const { c, requests, sends } = harness();
  const pending = c.selectCommunityChatGif({ ...gif('saved'), saved: true });
  await c.selectCommunityChatGif({ ...gif('saved'), saved: true });
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /search\?id=saved$/);
  requests[0].resolve({ ok: true, json: async () => ({ gifs: [{ ...gif('saved'), gifToken: 'fresh' }] }) });
  await pending;
  assert.equal(sends.length, 1);
  assert.equal(sends[0][1], 'fresh');
  assert.equal(c.readCommunityGifLibrary().recent[0].giphyId, 'saved');
});
test('switching account or channel while refreshing a favorite cancels delivery', async () => {
  for (const key of ['session', 'thread']) {
    const { c, requests, sends } = harness();
    const pending = c.selectCommunityChatGif({ ...gif('saved'), saved: true });
    c[key] = 'changed';
    requests[0].resolve({ ok: true, json: async () => ({ gifs: [gif('saved')] }) });
    await pending;
    assert.equal(sends.length, 0);
  }
});
test('failed sends do not enter recents and removed favorites do not send', async () => {
  const { c, requests, sends } = harness();
  c.sendSuccess = false;
  await c.selectCommunityChatGif(gif('fail'));
  assert.equal(c.readCommunityGifLibrary().recent.length, 0);
  const pending = c.selectCommunityChatGif({ ...gif('gone'), saved: true });
  requests[0].resolve({ ok: true, json: async () => ({ gifs: [] }) });
  await pending;
  assert.equal(sends.length, 1);
  assert.equal(c.communityChatGifSelectionPending, false);
});
test('collection navigation keeps previews, empty states, attribution and stars', () => {
  const { c } = harness();
  c.saveCommunityGif(gif('star'), true);
  c.showCommunityGifView('favorites');
  assert.match(c.chatGifResultsEl.innerHTML, /data-gif-star="0"/);
  assert.match(c.chatGifResultsEl.innerHTML, /Remove favorite/);
  assert.match(c.chatGifResultsEl.innerHTML, /Powered By GIPHY/);
  c.showCommunityGifView('recent');
  assert.match(c.chatGifResultsEl.innerHTML, /Your sent GIFs appear here/);
});
test('reaction control is independent of bottom badges and accessible to keyboard users', () => {
  const { c } = harness();
  assert.equal(c.renderChatReactions({ id: 1 }), '');
  assert.match(c.renderChatReactionButton({ id: 1 }), /aria-label="Add reaction"/);
  const badges = c.renderChatReactions({ reactions: [{ name: 'happy', code: ':happy:', iconUrl: 'https://example.test/happy.png', count: 2 }] });
  assert.match(badges, /chat-reactions/);
  assert.doesNotMatch(badges, /data-chat-reaction-open/);
  assert.match(html, /class="chat-message-heading"[^\n]+renderChatReactionButton/);
  assert.match(html, /\.chat-reaction-add \{\s*position: absolute;\s*top: 0;\s*right: 0;/);
});
