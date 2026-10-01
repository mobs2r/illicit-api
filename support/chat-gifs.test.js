'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extract(source, names, indent = '') {
  return names.map(name => {
    const start = source.search(new RegExp(`^${indent}(?:async )?function ${name}\\(`, 'm'));
    assert.notEqual(start, -1, name);
    const end = source.indexOf(`\n${indent}}`, start);
    return source.slice(start, end + indent.length + 2);
  }).join('\n');
}

function backend(env = { GIPHY_API_KEY: 'test-key' }, response) {
  const requests = [];
  const context = vm.createContext({
    URL, AbortSignal, process: { env }, CHAT_GIF_SEARCH_LIMIT: 12,
    require: name => { assert.equal(name, './support/atlantis-gifs'); return require('./atlantis-gifs'); },
    CHAT_ALLOWED_GIF_HOSTS: new Set(['media.giphy.com', 'media.tenor.com']),
    fetch: async (url, options) => {
      requests.push({ url, options });
      return response ? response(url, options) : {
        ok: true, json: async () => ({ data: [
          { title: 'Hello', images: { fixed_height_small: { url: 'https://media.giphy.com/media/hello/giphy.gif' } } },
          { images: { original: { url: 'https://untrusted.example/evil.gif' } } }
        ] })
      };
    }
  });
  vm.runInContext(extract(server, ['sanitizeChatGifUrl', 'publicChatGifPayload', 'fetchChatGifProvider', 'searchChatGifs']), context);
  return { context, requests };
}

test('GIPHY search encodes query, keeps key server-side and filters unsafe media', async () => {
  const { context, requests } = backend();
  const result = await context.searchChatGifs('cats & dogs');
  const { url, options } = requests[0];
  assert.equal(url.pathname, '/v1/gifs/search');
  assert.equal(url.searchParams.get('q'), 'cats & dogs');
  assert.equal(url.searchParams.get('api_key'), 'test-key');
  assert.equal(url.searchParams.get('rating'), 'pg-13');
  assert.equal(url.searchParams.get('limit'), '12');
  assert.ok(options.signal);
  assert.equal(result.provider, 'giphy');
  assert.equal(result.gifs.length, 1);
  assert.ok(!JSON.stringify(result).includes('test-key'));
});

test('opening the picker requests trending and supports the legacy key alias', async () => {
  const { context, requests } = backend({ CHAT_GIPHY_API_KEY: '  alias-key  ' });
  await context.searchChatGifs('  ');
  assert.equal(requests[0].url.pathname, '/v1/gifs/trending');
  assert.equal(requests[0].url.searchParams.has('q'), false);
  assert.equal(requests[0].url.searchParams.get('api_key'), 'alias-key');
});

test('missing keys return an actionable configuration state without calling providers', async () => {
  const { context, requests } = backend({});
  assert.equal((await context.searchChatGifs('hello')).needsKey, true);
  assert.equal(requests.length, 0);
});

test('provider errors and timeouts never expose key-bearing URLs', async () => {
  for (const response of [
    async () => ({ ok: false, status: 403 }),
    async url => { throw new Error(`Failed to fetch ${url}`); },
    async () => ({ ok: true, json: async () => { throw new Error('bad JSON test-key'); } })
  ]) {
    const { context } = backend(undefined, response);
    await assert.rejects(context.searchChatGifs('hello'), err => {
      assert.equal(err.message, 'GIPHY is unavailable. Please try again shortly.');
      return true;
    });
  }
});

test('saved GIF lookup resolves by ID and never bypasses content ratings', async () => {
  for (const rating of ['g', 'pg-13', 'r', undefined]) {
    const { context, requests } = backend(undefined, async () => ({
      ok: true, json: async () => ({ data: { id: 'Saved123', rating, images: { original: { url: 'https://media.giphy.com/media/saved/giphy.gif' } } } })
    }));
    const result = await context.searchChatGifs('', 'Saved123');
    assert.equal(requests[0].url.pathname, '/v1/gifs/Saved123');
    assert.equal(result.gifs.length, ['g', 'pg-13'].includes(rating) ? 1 : 0);
    if (result.gifs.length) assert.equal(result.gifs[0].giphyId, 'Saved123');
  }
  const { context, requests } = backend();
  await assert.rejects(context.searchChatGifs('', '../trending'), /Invalid GIF/);
  assert.equal(requests.length, 0);
});

test('quota exhaustion gives a retry-later message', async () => {
  const { context } = backend(undefined, async () => ({ ok: false, status: 429 }));
  await assert.rejects(context.searchChatGifs('hello'), /GIPHY is busy/);
});

test('Atlantis accepts only explicitly G-rated results with signed send tickets', async () => {
  const { context, requests } = backend({ PRODUCT_PROFILE: 'atlantis', GIPHY_API_KEY: 'test-key' }, async () => ({
    ok: true, json: async () => ({ data: ['g', 'pg', 'pg-13', 'r', undefined].map(rating => ({
      rating, title: 'Hello', images: { original: { url: 'https://media.giphy.com/media/hello/giphy.gif' } }
    })) })
  }));
  const result = await context.searchChatGifs('hello');
  assert.equal(requests[0].url.searchParams.get('rating'), 'g');
  assert.equal(result.gifs.length, 1);
  assert.equal(require('./atlantis-gifs').approved(result.gifs[0].url, result.gifs[0].gifToken), true);
  const noGiphy = backend({ PRODUCT_PROFILE: 'atlantis', TENOR_API_KEY: 'test-key' });
  assert.equal((await noGiphy.context.searchChatGifs('hello')).needsKey, true);
  assert.equal(noGiphy.requests.length, 0);
});

test('Tenor fallback still supports filtered search and featured results', async () => {
  const { context, requests } = backend({ TENOR_API_KEY: 'tenor-key' }, async () => ({
    ok: true, json: async () => ({ results: [{ content_description: 'Hi', media_formats: { tinygif: { url: 'https://media.tenor.com/hi.gif' } } }] })
  }));
  assert.equal((await context.searchChatGifs('hi')).provider, 'tenor');
  assert.equal(requests[0].url.pathname, '/v2/search');
  assert.equal(requests[0].url.searchParams.get('contentfilter'), 'medium');
  await context.searchChatGifs('');
  assert.equal(requests[1].url.pathname, '/v2/featured');
});

function frontend() {
  const requests = [], renders = [], warnings = [];
  const context = vm.createContext({
    currentUser: { id: 'test' }, getSessionToken: () => 'test-session',
    API_BASE: 'https://chat.example', communityChatGifPickerOpen: true,
    communityChatGifSearchVersion: 0, chatGifSearchInput: { value: '' },
    communityChatGifView: 'trending',
    readCommunityGifLibrary: () => ({ recent: [], favorites: [] }),
    chatGifResultsEl: { hidden: true, innerHTML: '', querySelectorAll: () => [] },
    closeCommunityChatOverlays() {}, getSessionAuthHeaders: () => ({}),
    escapeHtml: value => String(value).replaceAll('<', '&lt;'),
    showToast: (...args) => warnings.push(args),
    renderCommunityChatGifs: (...args) => renders.push(args),
    fetch: url => new Promise(resolve => requests.push({ url, resolve })),
    sendCommunityChatGif() {}
  });
  vm.runInContext(extract(html, ['searchCommunityChatGifs'], '    '), context);
  const resolve = (i, gifs, extra = {}) => requests[i].resolve({ ok: true, json: async () => ({ gifs, provider: 'giphy', ...extra }) });
  return { context, requests, renders, resolve };
}

test('empty UI query loads trending; only the latest search can render', async () => {
  const h = frontend();
  const first = h.context.searchCommunityChatGifs();
  assert.ok(h.requests[0].url.endsWith('?q='));
  h.context.chatGifSearchInput.value = 'cat & dog';
  const second = h.context.searchCommunityChatGifs();
  assert.ok(h.requests[1].url.endsWith('?q=cat%20%26%20dog'));
  h.resolve(1, [{ title: 'new' }]); await second;
  h.resolve(0, [{ title: 'old' }]); await first;
  assert.equal(h.renders.length, 3);
  assert.equal(h.renders[2][0][0].title, 'new');
  assert.equal(h.renders[2][1], 'giphy');
});

test('a completed search cannot reopen a closed picker', async () => {
  const h = frontend();
  const pending = h.context.searchCommunityChatGifs();
  h.context.communityChatGifPickerOpen = false;
  h.resolve(0, []); await pending;
  assert.equal(h.renders.length, 1); // Loading state only; closed picker is not reopened.
});

test('missing provider configuration is displayed instead of misleading empty results', async () => {
  const h = frontend();
  const pending = h.context.searchCommunityChatGifs();
  h.resolve(0, [], { needsKey: true }); await pending;
  assert.match(h.renders.at(-1)[2], /unavailable right now/);
});

test('GIPHY attribution is present even with no results and hidden when closed', () => {
  const h = frontend();
  vm.runInContext(extract(html, ['renderCommunityChatGifs'], '    '), h.context);
  h.context.renderCommunityChatGifs([], 'giphy');
  assert.match(h.context.chatGifResultsEl.innerHTML, /Powered By GIPHY/);
  assert.match(h.context.chatGifResultsEl.innerHTML, /https:\/\/chat.example\/chat-assets\/giphy.png/);
  h.context.communityChatGifPickerOpen = false;
  h.context.renderCommunityChatGifs([], 'giphy');
  assert.equal(h.context.chatGifResultsEl.hidden, true);
  assert.equal(h.context.chatGifResultsEl.innerHTML, '');
  // Unmodified official mark: https://media.giphy.com/giphy-attribution-marks.zip
  const mark = fs.readFileSync(path.join(__dirname, 'chat-assets', 'giphy.png'));
  assert.equal(mark.subarray(1, 4).toString(), 'PNG');
});
