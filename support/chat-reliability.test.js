'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Exercise the shipped inline functions with controlled network completion order.
// No browser, account, or database is required.
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const names = [
  'currentChatAccountId', 'currentCommunityChatThreadKey', 'currentCommunityChatThreadPayload',
  'currentCommunityChatThreadQuery', 'communityChatMessageMatchesThread', 'saveCommunityChatDraft',
  'restoreCommunityChatDraft', 'updateCommunityChatComposerState', 'rememberCommunityChatHistoryUpdate',
  'loadCommunityChatHistory', 'switchCommunityChatChannel', 'openCommunityChatDm',
  'sendCommunityChatMessage', 'sendCommunityChatGif', 'captureCommunityChatViewport',
  'restoreCommunityChatViewport', 'scrollCommunityChatToBottom', 'updateCommunityChatJumpButton',
  'communityChatDayKey', 'communityChatDayLabel',
  'communityChatMessageSelector', 'refreshCommunityChatControls', 'connectCommunityChat', 'sendCommunityChatSocket',
  'chatToolsRequest', 'refreshChatModeration'
];
const source = names.map(name => {
  const start = html.search(new RegExp(`^    (?:async )?function ${name}\\(`, 'm'));
  assert.notEqual(start, -1, `Missing shipped function: ${name}`);
  const end = html.indexOf('\n    }', start);
  return html.slice(start, end + 6);
}).join('\n');

function harness() {
  const requests = [];
  const rendered = [];
  const appended = [];
  const warnings = [];
  const frames = [];
  const elements = {};
  const element = () => ({
    textContent: '', hidden: false, value: '', disabled: false,
    classList: { toggle() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return null; }
  });
  class FakeSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor() { this.readyState = 0; this.handlers = {}; this.sent = []; }
    addEventListener(name, handler) { this.handlers[name] = handler; }
    send(message) { this.sent.push(JSON.parse(message)); }
    close() { this.readyState = 3; this.handlers.close?.(); }
    emit(name, value) { this.handlers[name]?.(value); }
  }
  const context = vm.createContext({
    console, URLSearchParams, AbortController, Event, WebSocket: FakeSocket,
    setTimeout, clearTimeout,
    API_BASE: 'https://api.example.test',
    currentUser: { steamId: 'me' },
    chatInputEl: element(), chatSendBtn: element(),
    chatDmTargetInput: element(), chatGifRow: element(),
    chatMessagesEl: {
      innerHTML: '', scrollTop: 100, scrollHeight: 1000, clientHeight: 300,
      querySelectorAll: () => [], querySelector: () => null,
      getBoundingClientRect: () => ({ top: 0 })
    },
    chatWrapper: { classList: { contains: () => true } },
    chatHeader: { click() {} },
    communityChatDrafts: new Map(), communityChatPendingSends: new Map(),
    communityChatDraftAccount: 'me', communityChatHistoryRequest: null,
    communityChatDmResolveVersion: 0, communityChatUnreadCount: 0,
    communityChatMessages: [], communityChatLoaded: false,
    communityChatChannel: 'general', communityChatRecipientSteamId: '', communityChatDmUser: null,
    communityChatModeration: { canModerate: false, canBan: false, admin: false }, communityStreamRooms: [], communityModerationRequest: 0,
    communityChatDmContacts: [], communityChatDmContactsLoading: false,
    communityChatReactionMessageId: null, communityChatGifPickerOpen: true,
    communityChatEmoteLoadVersion: 0, communityChatEmotesLoading: false,
    communityChatEmotes: [], communityChatEmoteProviders: [], communityChatEmoteLookup: new Map(), communityChatOwnedEmoteTotal: 0,
    communityChatSocket: null, communityChatReconnectTimer: null,
    getSessionToken: () => 'session', getSessionAuthHeaders: () => ({ Authorization: 'Bearer session' }),
    canViewAdultContent: () => false, getCommunityWsUrl: () => 'wss://api.example.test',
    hasCurrentAdultServerProof: () => false,
    requestAnimationFrame: callback => { frames.push(callback); },
    document: { getElementById: id => elements[id] || null, querySelectorAll: () => [] },
    window: { WebSocket: FakeSocket },
    escapeHtml: value => String(value),
    showToast: message => warnings.push(message), setCommunityChatStatus() {},
    applyCommunityChatChannelUI() {}, renderCommunityChatDmContacts() {},
    loadCommunityChatDmContacts: async () => {}, renderCommunityChatEmotes() {}, updateCommunityChatContext() {},
    renderCommunityChatGifs() {}, loadCommunityChatEmotes() {}, renderMusicDock() {}, closeCommunityChatOverlays() {},
    updateCommunityChatMessage() {}, removeCommunityChatMessage() {},
    rerenderCommunityChatMessages() {},
    fetch: (url, options = {}) => new Promise((resolve, reject) => {
      requests.push({ url, options, resolve: (data, ok = true) => resolve({ ok, json: async () => data }), reject });
    })
  });
  vm.runInContext(source, context);
  context.renderCommunityChatMessages = (messages, options) => {
    context.communityChatMessages = messages;
    rendered.push({ messages, options });
  };
  context.appendCommunityChatMessage = message => appended.push(message);
  context.chatInputEl.dispatchEvent = () => {
    context.saveCommunityChatDraft();
    context.updateCommunityChatComposerState();
  };
  elements.communityChatJumpLatest = element();
  elements.communityChatCharacterCount = element();
  elements.chatToolsButton = element();
  return { context, requests, rendered, appended, warnings, elements, frames };
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const message = (id, channel = 'general', extra = {}) => ({ id, channel, body: `message ${id}`, steamId: 'me', recipientSteamId: '', ...extra });

test('calendar days use local boundaries and readable recent labels', () => {
  const h = harness();
  const today = new Date(2026,8,11,9,0,0), yesterday = new Date(2026,8,10,23,59,0);
  assert.notEqual(h.context.communityChatDayKey(today), h.context.communityChatDayKey(yesterday));
  assert.equal(h.context.communityChatDayLabel(today,today), 'Today');
  assert.equal(h.context.communityChatDayLabel(yesterday,today), 'Yesterday');
});

test('a confirmed send clears only its own unchanged draft and blocks repeated clicks', async () => {
  const h = harness();
  h.context.chatInputEl.value = 'First draft';
  const sending = h.context.sendCommunityChatMessage();
  await h.context.sendCommunityChatMessage();
  assert.equal(h.requests.length, 1);
  assert.equal(h.context.chatInputEl.value, 'First draft');
  assert.equal(h.context.chatSendBtn.disabled, true);
  h.context.chatInputEl.value = 'A newer draft';
  h.context.chatInputEl.dispatchEvent();
  h.requests[0].resolve({ message: message(1) });
  await sending;
  assert.equal(h.context.chatInputEl.value, 'A newer draft');
  assert.equal(h.context.chatSendBtn.disabled, false);
  assert.equal(h.appended.length, 1);
});

test('rejected sends retain the draft and release the pending guard', async () => {
  const h = harness();
  h.context.chatInputEl.value = 'Do not lose this';
  const sending = h.context.sendCommunityChatMessage();
  h.requests[0].resolve({ error: 'Slow down a little.' }, false);
  await sending;
  assert.equal(h.context.chatInputEl.value, 'Do not lose this');
  assert.equal(h.context.communityChatDrafts.get(h.context.currentCommunityChatThreadKey()), 'Do not lose this');
  assert.equal(h.context.communityChatPendingSends.size, 0);
  assert.equal(h.appended.length, 0);
});

test('a success status without a saved message does not discard the draft', async () => {
  const h = harness();
  h.context.chatInputEl.value = 'Still waiting for confirmation';
  const sending = h.context.sendCommunityChatMessage();
  h.requests[0].resolve({});
  await sending;
  assert.equal(h.context.chatInputEl.value, 'Still waiting for confirmation');
  assert.equal(h.appended.length, 0);
  assert.match(h.warnings[0], /Could not confirm delivery/);
});

test('successful sends clear their original draft after confirmation', async () => {
  const h = harness();
  h.context.chatInputEl.value = 'A complete thought';
  const sending = h.context.sendCommunityChatMessage();
  h.requests[0].resolve({ message: message(1) });
  await sending;
  assert.equal(h.context.chatInputEl.value, '');
  assert.equal(h.context.communityChatDrafts.size, 0);
});

test('channel drafts stay separate and an old send cannot append into the new channel', async () => {
  const h = harness();
  h.context.chatInputEl.value = 'General draft';
  const sending = h.context.sendCommunityChatMessage();
  const switching = h.context.switchCommunityChatChannel('trade');
  assert.equal(h.context.chatInputEl.value, '');
  h.context.chatInputEl.value = 'Trade draft';
  h.context.chatInputEl.dispatchEvent();
  h.requests[0].resolve({ message: message(1) });
  h.requests[1].resolve({ messages: [] });
  await Promise.all([sending, switching]);
  assert.equal(h.context.chatInputEl.value, 'Trade draft');
  assert.equal(h.appended.length, 0);
  const returning = h.context.switchCommunityChatChannel('general');
  assert.equal(h.context.chatInputEl.value, '');
  h.requests[2].resolve({ messages: [] });
  await returning;
  const trading = h.context.switchCommunityChatChannel('trade');
  assert.equal(h.context.chatInputEl.value, 'Trade draft');
  h.requests[3].resolve({ messages: [] });
  await trading;
});

test('late history cannot overwrite the selected channel, even when abort is ignored', async () => {
  const h = harness();
  const general = h.context.loadCommunityChatHistory();
  const trade = h.context.switchCommunityChatChannel('trade');
  assert.equal(h.requests[0].options.signal.aborted, true);
  h.requests[1].resolve({ messages: [message(2, 'trade')] });
  await trade;
  h.requests[0].resolve({ messages: [message(1)] });
  await general;
  assert.equal(h.rendered.length, 1);
  assert.equal(h.rendered[0].messages[0].channel, 'trade');
});

test('history refresh merges messages, edits, and deletions delivered while loading', async () => {
  const h = harness();
  h.context.communityChatLoaded = true;
  h.context.communityChatMessages = [message(1), message(2)];
  const loading = h.context.loadCommunityChatHistory();
  h.context.rememberCommunityChatHistoryUpdate(1, null);
  h.context.rememberCommunityChatHistoryUpdate(2, message(2, 'general', { body: 'Edited during load' }));
  h.context.rememberCommunityChatHistoryUpdate(3, message(3));
  h.requests[0].resolve({ messages: [message(1), message(2)] });
  await loading;
  assert.deepEqual(Array.from(h.rendered[0].messages, item => item.id), [2, 3]);
  assert.equal(h.rendered[0].messages[0].body, 'Edited during load');
  assert.equal(h.rendered[0].options.forceBottom, false);
});

test('opening a DM cannot pull the user back after they choose another channel', async () => {
  const h = harness();
  const opening = h.context.openCommunityChatDm('alice');
  const switching = h.context.switchCommunityChatChannel('trade');
  h.requests[1].resolve({ messages: [] });
  await switching;
  h.requests[0].resolve({ user: { steamId: 'alice', username: 'Alice' } });
  await opening;
  assert.equal(h.context.communityChatChannel, 'trade');
  assert.equal(h.context.communityChatRecipientSteamId, '');
  assert.equal(h.requests.length, 2);
});

test('the last selected DM wins when profile lookups finish out of order', async () => {
  const h = harness();
  const alice = h.context.openCommunityChatDm('alice');
  const bob = h.context.openCommunityChatDm('bob');
  h.requests[1].resolve({ user: { steamId: 'bob', username: 'Bob' } });
  await tick();
  h.requests.find(request => request.url.includes('/history?')).resolve({ messages: [] });
  h.requests.find(request => request.url.endsWith('/dm-threads')).resolve({});
  await bob;
  h.requests[0].resolve({ user: { steamId: 'alice', username: 'Alice' } });
  await alice;
  assert.equal(h.context.communityChatRecipientSteamId, 'bob');
  assert.equal(h.context.chatDmTargetInput.value, 'Bob');
});

test('DM filtering excludes public channels, other recipients, and unrelated senders', () => {
  const h = harness();
  h.context.communityChatChannel = 'dm';
  h.context.communityChatRecipientSteamId = 'alice';
  const matches = h.context.communityChatMessageMatchesThread;
  assert.equal(matches(message(1)), false);
  assert.equal(matches(message(2, 'dm', { recipientSteamId: 'alice' })), true);
  assert.equal(matches(message(3, 'dm', { steamId: 'alice', recipientSteamId: 'me' })), true);
  assert.equal(matches(message(4, 'dm', { recipientSteamId: 'bob' })), false);
  assert.equal(matches(message(5, 'dm', { steamId: 'bob', recipientSteamId: 'alice' })), false);
});

test('GIF failure keeps the picker open and repeated clicks send only once', async () => {
  const h = harness();
  const sending = h.context.sendCommunityChatGif('https://media.example.test/reaction.gif');
  await h.context.sendCommunityChatGif('https://media.example.test/reaction.gif');
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve({ error: 'Try again later.' }, false);
  await sending;
  assert.equal(h.context.communityChatGifPickerOpen, true);
  assert.equal(h.context.communityChatPendingSends.size, 0);
});

test('viewport restoration keeps a visible message anchored and exposes Jump to Latest', () => {
  const h = harness();
  let anchorTop = 20;
  const anchor = { getAttribute: () => '8', getBoundingClientRect: () => ({ top: anchorTop, bottom: anchorTop + 50 }) };
  h.context.chatMessagesEl.querySelectorAll = () => [anchor];
  h.context.chatMessagesEl.querySelector = () => anchor;
  const viewport = h.context.captureCommunityChatViewport();
  anchorTop = -10;
  h.context.restoreCommunityChatViewport(viewport);
  h.frames.shift()();
  assert.equal(h.context.chatMessagesEl.scrollTop, 70);
  assert.equal(h.elements.communityChatJumpLatest.hidden, false);
  h.context.scrollCommunityChatToBottom();
  h.frames.shift()();
  assert.equal(h.context.chatMessagesEl.scrollTop, 1000);
  assert.equal(h.elements.communityChatJumpLatest.hidden, true);
});

test('signing out clears private drafts and disconnects the previous account socket', () => {
  const h = harness();
  h.context.chatInputEl.value = 'Private draft';
  h.context.communityChatChannel = 'dm';
  h.context.communityChatRecipientSteamId = 'alice';
  h.context.saveCommunityChatDraft();
  let closed = false;
  h.context.communityChatSocket = { close() { closed = true; } };
  h.context.communityChatModeration = { canModerate: true, canBan: true, admin: true };
  h.context.communityStreamRooms = [{ channel: 'private-owner-room', owned: true }];
  h.context.communityModerationRequest = 3;
  let toolsClosed = false;
  h.elements.chatToolsDialog = { close() { toolsClosed = true; } };
  h.context.currentUser = null;
  h.context.refreshCommunityChatControls();
  assert.equal(h.context.communityChatDrafts.size, 0);
  assert.equal(h.context.chatInputEl.value, '');
  assert.equal(h.context.communityChatRecipientSteamId, '');
  assert.equal(h.context.communityChatChannel, 'general');
  assert.equal(closed, true);
  assert.equal(toolsClosed, true);
  assert.equal(h.context.communityModerationRequest, 4);
  assert.equal(h.context.communityStreamRooms.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(h.context.communityChatModeration)), { canModerate: false, canBan: false, admin: false });
});

test('moderation refresh discards old channel permissions when requests finish out of order', async () => {
  const h = harness();
  const general = h.context.refreshChatModeration();
  h.context.communityChatChannel = 'trade';
  const trade = h.context.refreshChatModeration();
  h.requests[1].resolve({ permissions: { canModerate: true, canBan: false, admin: false } });
  await trade;
  h.requests[0].resolve({ permissions: { canModerate: true, canBan: true, admin: true } });
  await general;
  assert.equal(h.context.communityChatModeration.admin, false);
  assert.equal(h.context.communityChatModeration.canBan, false);
  assert.equal(h.elements.chatToolsButton.textContent, 'Moderation');
});

test('moderation permissions cannot survive a session change or signout/signin into the same account', async () => {
  for (const reset of ['session', 'account']) {
    const h = harness();
    let token = 'old-session';
    h.context.getSessionToken = () => token;
    const pending = h.context.refreshChatModeration();
    if (reset === 'session') token = 'new-session';
    else {
      h.context.currentUser = null;
      h.context.refreshCommunityChatControls();
      h.context.currentUser = { steamId: 'me' };
      h.context.refreshCommunityChatControls();
    }
    h.requests[0].resolve({ permissions: { canModerate: true, canBan: true, admin: true } });
    await pending;
    assert.equal(h.context.communityChatModeration.admin, false);
    assert.equal(h.context.communityChatModeration.canModerate, false);
    assert.equal(h.elements.chatToolsButton.textContent, 'Rooms');
  }
});

test('moderation refresh fails closed immediately and does not request permissions for DMs or guests', async () => {
  const h = harness();
  let rerenders = 0;
  h.context.rerenderCommunityChatMessages = () => { rerenders++; };
  h.context.communityChatModeration = { canModerate: true, canBan: true, admin: true };
  const pending = h.context.refreshChatModeration();
  assert.equal(h.context.communityChatModeration.canModerate, false);
  assert.equal(rerenders, 1);
  h.requests[0].resolve({ error: 'Permission revoked' }, false);
  await pending;
  assert.equal(h.context.communityChatModeration.canBan, false);
  h.context.communityChatChannel = 'dm';
  await h.context.refreshChatModeration();
  h.context.communityChatChannel = 'general';
  h.context.currentUser = null;
  await h.context.refreshChatModeration();
  assert.equal(h.requests.length, 1);
});

test('a send started in the old session cannot restore a message after account reset', async () => {
  const h = harness();
  h.context.chatInputEl.value = 'Old session';
  const sending = h.context.sendCommunityChatMessage();
  h.context.currentUser = null;
  h.context.refreshCommunityChatControls();
  h.context.currentUser = { steamId: 'me' };
  h.context.refreshCommunityChatControls();
  h.context.chatInputEl.value = 'New session';
  h.requests[0].resolve({ message: message(1) });
  await sending;
  assert.equal(h.appended.length, 0);
  assert.equal(h.context.chatInputEl.value, 'New session');
});

test('sockets join after authentication and ignore untagged history snapshots', async () => {
  const h = harness();
  h.context.connectCommunityChat();
  const socket = h.context.communityChatSocket;
  socket.readyState = h.context.WebSocket.OPEN;
  socket.emit('open');
  assert.deepEqual(socket.sent.map(item => item.type), ['auth']);
  socket.emit('message', { data: JSON.stringify({ type: 'auth_success' }) });
  assert.deepEqual(socket.sent.map(item => item.type), ['auth', 'chat_join']);
  socket.emit('message', { data: JSON.stringify({ type: 'chat_history', messages: [message(99, 'trade')] }) });
  assert.equal(h.rendered.length, 0);
  h.requests[0].resolve({ messages: [message(1)] });
  await tick();
  assert.equal(h.rendered[0].messages[0].id, 1);
});
