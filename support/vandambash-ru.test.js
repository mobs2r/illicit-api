'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ru = require('./vandambash-ru');

const product = { id: 'vandambash' };
const vkSecret = 'wvl68m4dR1UpLrVRli';
const vkQuery = {
  vk_user_id: '494075',
  vk_app_id: '6736218',
  vk_is_app_user: '1',
  vk_are_notifications_enabled: '1',
  vk_language: 'ru',
  vk_access_token_settings: '',
  vk_platform: 'android',
  sign: 'htQFduJpLxz7ribXRZpDFUH-XEUhC9rBPTJkjUFEkRA'
};

test('VK Mini App launch params match the published signature', () => {
  const profile = ru.verifyVkLaunchParams(vkQuery, vkSecret, { appId: '6736218', now: () => 1_630_076_629_000 });
  assert.equal(profile.userId, '494075');
  assert.equal(profile.language, 'ru');
  assert.throws(() => ru.verifyVkLaunchParams({ ...vkQuery, vk_user_id: '1' }, vkSecret, { appId: '6736218' }), /mismatch|Invalid VK user/);
  assert.throws(() => ru.verifyVkLaunchParams(vkQuery, vkSecret, { appId: '999' }), /mismatch/);
});

test('VK Mini App signatures expire when vk_ts is old', () => {
  const params = { ...vkQuery, vk_ts: '1000' };
  params.sign = ru.vkSign(params, vkSecret);
  assert.throws(() => ru.verifyVkLaunchParams(params, vkSecret, { appId: '6736218', now: () => 10_000_000 }), /expired/);
  const fresh = ru.verifyVkLaunchParams(params, vkSecret, { appId: '6736218', now: () => 1_500_000 });
  assert.equal(fresh.userId, '494075');
});

test('VK Video and Rutube stay off until their flags are set, then they win over YouTube', () => {
  const vk = 'https://vk.com/video-123_456';
  const rutube = 'https://rutube.ru/video/0123456789abcdef0123456789abcdef/';
  const youtube = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  assert.equal(ru.resolvePreferredVideo(vk, {}), null);
  assert.equal(ru.resolvePreferredVideo(youtube, { VK_VIDEO_EMBEDS: '1', RUTUBE_EMBEDS: '1' }), null);
  const resolved = ru.resolvePreferredVideo(vk, { VK_VIDEO_EMBEDS: '1' });
  assert.equal(resolved.provider, 'vk');
  assert.match(resolved.embedUrl, /^https:\/\/vk\.com\/video_ext\.php\?oid=-123&id=456/);
  const clip = ru.resolvePreferredVideo(rutube, { RUTUBE_EMBEDS: 'true' });
  assert.equal(clip.provider, 'rutube');
  assert.match(clip.embedUrl, /^https:\/\/rutube\.ru\/play\/embed\//);
});

test('MAX init data and webhook secrets are verified and notifications omit the token from the URL', () => {
  const token = 'max-bot-token-abcdefghijklmnopqrstuvwxyz';
  const fields = {
    auth_date: '1700000000',
    query_id: 'abc',
    user: JSON.stringify({ id: 42, username: 'player', first_name: 'Игрок' })
  };
  fields.hash = ru.signMaxInitData(fields, token);
  const initData = new URLSearchParams(fields).toString();
  const profile = ru.verifyMaxInitData(initData, token, { now: () => 1_700_000_100_000 });
  assert.equal(profile.userId, '42');
  assert.equal(profile.username, 'player');
  assert.throws(() => ru.verifyMaxInitData(initData.replace('42', '43'), token, { now: () => 1_700_000_100_000 }), /mismatch|Invalid/);
  assert.throws(() => ru.verifyMaxInitData(`${initData}&hash=abcd`, token), /Duplicate|Invalid/);
  assert.equal(ru.verifyMaxWebhookSecret('preview-secret', 'preview-secret'), true);
  assert.equal(ru.verifyMaxWebhookSecret('preview-secret', 'other-secret-value'), false);
  const request = ru.maxNotificationRequest({ token, userId: '42', text: 'Новая награда' });
  assert.equal(request.headers.Authorization, token);
  assert.doesNotMatch(request.url, /max-bot-token/);
  assert.match(request.url, /^https:\/\/platform-api2\.max\.ru\/messages\?user_id=42$/);
});

test('the served Vandambash page labels VK ID in Russian and does not enable embeds by itself', () => {
  const fs = require('node:fs');
  const { skinHtml } = require('./product-skin');
  const deployed = require('./deployed-product');
  delete process.env.VK_VIDEO_EMBEDS;
  delete process.env.RUTUBE_EMBEDS;
  delete process.env.YANDEX_METRICA_COUNTER_ID;
  const html = skinHtml(fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8'), deployed);
  assert.match(html, /VK ID \(ВК, OK и Mail\.ru\)/);
  assert.match(html, /src="\/vandambash-services\.js"/);
  assert.doesNotMatch(html, /https:\/\/vk\.com https:\/\/vkvideo\.ru/);
  assert.doesNotMatch(html, /mc\.yandex\.ru/);
});

test('Russian services stay off until each flag and its own credentials are present', () => {
  const off = ru.serviceConfig({}, product);
  assert.deepEqual(off, { vkVideo: false, rutube: false, vkMiniApp: false, maps: false, speech: false, translate: false, gpt: false, max: false, metrica: false });
  const on = ru.serviceConfig({
    VK_VIDEO_EMBEDS: '1',
    VK_MINIAPP_APP_ID: '6736218',
    VK_MINIAPP_SECRET: 'protected-key',
    YANDEX_MAPS_API_KEY: 'maps-key-123',
    YANDEX_SPEECHKIT: '1',
    YANDEX_SPEECHKIT_API_KEY: 'speech-key',
    YANDEX_SPEECHKIT_FOLDER_ID: 'folder1',
    YANDEX_GPT: '1',
    YANDEX_GPT_API_KEY: 'gpt-key-value',
    YANDEX_METRICA_COUNTER_ID: '12345678'
  }, product);
  assert.equal(on.vkVideo, true);
  assert.equal(on.vkMiniApp, true);
  assert.equal(on.maps, true);
  assert.equal(on.speech, true);
  assert.equal(on.gpt, false);
  assert.equal(on.metrica, true);
  assert.equal(ru.serviceConfig({ YANDEX_METRICA_COUNTER_ID: '12345678' }, { id: 'vandamebash' }).metrica, false);
  const speech = ru.speechRequest({ apiKey: 'speech-key', folderId: 'folder1', audioBase64: Buffer.from('hello voice').toString('base64') });
  assert.doesNotMatch(speech.url, /speech-key/);
  const gpt = ru.gptRequest({ apiKey: 'gpt-key-value', folderId: 'folder1', prompt: 'Привет' });
  assert.match(gpt.body, /yandexgpt-lite/);
  assert.doesNotMatch(JSON.stringify(ru.clientConfig({ YANDEX_GPT_API_KEY: 'gpt-key-value' }, product)), /gpt-key-value/);
});
