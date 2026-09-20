'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { discordEmojiPayload, loadDiscordApplicationEmotes } = require('./discord-emotes');

test('Discord application emoji use fixed CDN URLs and distinct chat codes', () => {
  assert.deepEqual(discordEmojiPayload({ id: '123456789012345678', name: 'Wave', animated: true }), {
    name: 'discord_wave', code: ':discord_wave:', count: 1,
    iconUrl: 'https://cdn.discordapp.com/emojis/123456789012345678.webp?size=48&animated=true',
    marketHashName: 'Discord application emoji Wave', displayName: 'Wave', provider: 'discord',
    providerEmoteId: '123456789012345678', channelId: '', channelName: 'Discord application',
    source: 'discord-application-api', entitlement: 'connected_discord_application', default: false
  });
  assert.equal(discordEmojiPayload({ id: 'javascript:alert(1)', name: 'Wave' }), null);
  assert.equal(discordEmojiPayload({ id: '123456789012345678', name: '<script>' }), null);
  assert.equal(discordEmojiPayload({ id: '123456789012345678', name: 'Wave', available: false }), null);
});

test('Discord emoji load needs a bot token, validates response, and caches results', async () => {
  let calls = 0;
  const fetchImpl = async (url, options) => {
    calls += 1;
    assert.equal(url, 'https://discord.com/api/v10/applications/123456789012345678/emojis');
    assert.equal(options.headers.Authorization, 'Bot test-token');
    return { ok: true, json: async () => ({ items: [{ id: '234567890123456789', name: 'Wave' }] }) };
  };
  assert.deepEqual(await loadDiscordApplicationEmotes({ applicationId: '123456789012345678' }), []);
  const args = { applicationId: '123456789012345678', botToken: 'test-token', fetchImpl, now: 1 };
  assert.equal((await loadDiscordApplicationEmotes(args)).length, 1);
  assert.equal((await loadDiscordApplicationEmotes({ ...args, now: 2 })).length, 1);
  assert.equal(calls, 1);
});

test('chat accepts only Discord emoji CDN images, not arbitrary Discord links', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = server.indexOf('function chatProviderImageUrl(');
  const end = server.indexOf('\n}', start) + 2;
  const imageUrl = vm.runInNewContext(`${server.slice(start, end)};chatProviderImageUrl`, { URL });
  assert.equal(imageUrl('https://cdn.discordapp.com/emojis/123456789012345678.webp?size=48', 'discord'), 'https://cdn.discordapp.com/emojis/123456789012345678.webp?size=48');
  assert.equal(imageUrl('https://cdn.discordapp.com/attachments/123456789012345678/evil.webp', 'discord'), '');
  assert.equal(imageUrl('https://cdn.discordapp.com.evil.test/emojis/123456789012345678.webp', 'discord'), '');
});
