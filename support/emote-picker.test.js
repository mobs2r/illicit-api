'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

// Exercise the actual inline helpers without booting the app or its network clients.
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function inlineFunction(name) {
  const start = html.indexOf(`    function ${name}(`);
  assert.notEqual(start, -1, `Missing inline function ${name}`);
  const end = html.indexOf('\n    function ', start + 1);
  return vm.runInNewContext(`${html.slice(start, end)}; ${name}`);
}

const filter = inlineFunction('filterCommunityChatEmotes');
const insert = inlineFunction('chatEmoteInsertion');

test('search and sorting include game/channel metadata without mutating the source', () => {
  const emotes = [
    { name: 'z', provider: 'steam', gameName: 'Portal 2', gameId: '620' },
    { name: 'b', provider: 'twitch', channelName: 'Crab Club', channelId: '42' },
    { name: 'a', provider: 'twitch', channelName: 'Twitch Global' }
  ];
  assert.equal(filter(emotes, 'portal 620')[0].name, 'z');
  assert.equal(filter(emotes, 'crab 42')[0].name, 'b');
  assert.equal(filter(emotes, '', 'all', 'twitch:Crab Club').length, 1);
  assert.equal(filter(emotes, '', 'all', 'all', 'source')[0].name, 'b');
  assert.equal(emotes[0].name, 'z');
});

test('infinite scrolling appends near the end and stops when all matches are rendered', () => {
  const name = 'extendCommunityChatEmoteScroll';
  const start = html.indexOf(`    function ${name}(`);
  const end = html.indexOf('\n    }', start) + 6;
  let calls = 0;
  const context = vm.createContext({ communityChatEmotePickerOpen: true, communityChatEmoteVisibleLimit: 120,
    CHAT_EMOTE_RENDER_BATCH: 120, renderCommunityChatEmoteResults: options => { assert.equal(options.append, true); calls++; } });
  vm.runInContext(html.slice(start, end), context);
  const grid = { dataset: { renderedCount: '120', totalCount: '3600' }, scrollTop: 0, scrollHeight: 1000, clientHeight: 200 };
  context.extendCommunityChatEmoteScroll(grid);
  assert.equal(calls, 0);
  grid.scrollTop = 700;
  context.extendCommunityChatEmoteScroll(grid);
  assert.equal(calls, 1);
  assert.equal(context.communityChatEmoteVisibleLimit, 240);
  grid.dataset.renderedCount = '3600';
  context.extendCommunityChatEmoteScroll(grid);
  assert.equal(calls, 1);
  assert.ok(!html.includes('data-chat-emote-load-more'));
});

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
function serverFunction(name) {
  const start = server.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0);
  return server.slice(start, server.indexOf('\n}', start) + 2);
}

test('Twitch includes globals and all returned unlock types across more than ten pages', async () => {
  let page = 0;
  const context = vm.createContext({ URL, AbortSignal, Date, TWITCH_CLIENT_ID: 'test', CHAT_EMOTE_LIMIT: 20000,
    CHAT_PROVIDER_EMOTE_CACHE_MS: 1000, twitchUserEmoteCache: new Map(),
    normalizeEmoteName: value => value.toLowerCase(), publicProviderChatEmotePayload: value => value,
    getProviderAccessToken: async () => 'test-token',
    mergeChatEmotes: values => [...new Map(values.map(value => [value.name, value])).values()],
    fetch: async url => {
      const value = String(url);
      let data;
      if (value.includes('/emotes/global')) data = { data: [{ id: 'global', name: 'Kappa' }] };
      else if (value.includes('/helix/users')) data = { data: [{ id: '42', display_name: 'Crab Club' }] };
      else {
        page++;
        data = { data: [{ id: String(page), name: `Crab${page}`, owner_id: '42', emote_type: ['subscriptions','bitstier','rewards','follower'][page % 4] }], pagination: page < 12 ? { cursor: String(page) } : {} };
      }
      return { ok: true, json: async () => data };
    }
  });
  vm.runInContext(serverFunction('twitchSubscriptionEmotePayload') + '\n' + serverFunction('loadTwitchSubscriptionEmotes'), context);
  assert.notEqual(context.twitchSubscriptionEmotePayload({ id: '1', name: ':)' }).name,
    context.twitchSubscriptionEmotePayload({ id: '2', name: ':(' }).name);
  const result = await context.loadTwitchSubscriptionEmotes('me', { providerUserId: 'me', scopes: 'user:read:emotes' });
  assert.equal(page, 12);
  assert.equal(result.length, 13);
  assert.equal(result[0].channelName, 'Twitch Global');
  assert.equal(result[1].channelName, 'Crab Club');
  assert.equal(result[1].entitlement, 'bitstier');
  await context.loadTwitchSubscriptionEmotes('me', { providerUserId: 'me', scopes: 'user:read:emotes' });
  assert.equal(page, 12, 'Cached refresh avoids duplicate provider calls');
});

test('search reaches emotes beyond the old 2,500-item cutoff', () => {
  const emotes = Array.from({ length: 3600 }, (_, i) => ({ name: `icon_${i}`, provider: 'steam', code: `:icon_${i}:` }));
  assert.equal(filter(emotes).length, 3600);
  assert.equal(filter(emotes, ':icon_3500:')[0].name, 'icon_3500');
});

test('search combines terms, names, codes, and provider filters', () => {
  const emotes = [
    { name: 'blue_crab', displayName: 'Blue Crab', code: ':crab:', provider: 'steam' },
    { name: 'blue_crab', displayName: 'Blue Crab', code: ':streamcrab:', provider: 'twitch' }
  ];
  assert.equal(filter(emotes, '  CRAB   blue ', 'steam').length, 1);
  assert.equal(filter(emotes, 'steam crab')[0].code, ':crab:');
  assert.equal(filter(emotes, 'missing').length, 0);
});

test('inserts at the caret and preserves text after it', () => {
  const result = insert('hello friend', ':crab:', 5, 5);
  assert.equal(result.value, 'hello :crab: friend');
  assert.equal(result.cursor, 12);
});

test('replaces only the selected text', () => {
  const result = insert('hello friend!', ':crab:', 6, 12);
  assert.equal(result.value, 'hello :crab: !');
  assert.equal(result.cursor, 13);
});

test('adds spacing without duplicating existing whitespace', () => {
  assert.equal(insert('hi ', ':crab:', 3, 3).value, 'hi :crab: ');
  assert.equal(insert(' there', ':crab:', 0, 0).value, ':crab: there');
});

test('allows an exact-fit emote and rejects overflow without clipping it', () => {
  const prefix = 'x'.repeat(293);
  const result = insert(prefix, ':crab:', prefix.length, prefix.length);
  assert.equal(result.value.length, 300);
  assert.ok(result.value.endsWith(':crab:'));
  assert.equal(insert(prefix + 'x', ':crab:', 294, 294), null);
});

test('selection can free enough room in a full draft', () => {
  const result = insert('x'.repeat(300), ':crab:', 0, 8);
  assert.equal(result.value.length, 299);
  assert.ok(result.value.startsWith(':crab: '));
});
