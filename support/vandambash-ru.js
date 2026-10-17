'use strict';

const crypto = require('crypto');

const DEFAULT_MAX_AGE_SECONDS = 60 * 60;
const MAX_SKEW_SECONDS = 30;

function flagOn(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase());
}

function clean(value, max = 200) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function vandambash(product) {
  return product?.id === 'vandambash';
}

function vkLaunchQuery(params) {
  return Object.keys(params)
    .filter(key => key.startsWith('vk_'))
    .sort()
    .map(key => `${key}=${encodeURIComponent(params[key] == null ? '' : String(params[key]))}`)
    .join('&');
}

function vkSign(params, secret) {
  return crypto.createHmac('sha256', String(secret))
    .update(vkLaunchQuery(params))
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=$/, '');
}

function verifyVkLaunchParams(query, secret, options = {}) {
  const params = query && typeof query === 'object' ? query : {};
  const sign = clean(params.sign, 128);
  const appId = clean(options.appId, 32);
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(sign)) throw Object.assign(new Error('Invalid VK launch signature'), { code: 'VK_MINIAPP_INVALID' });
  if (!secret) throw Object.assign(new Error('VK Mini App secret is not configured'), { code: 'VK_MINIAPP_NOT_CONFIGURED' });
  if (!/^\d{4,}$/.test(appId) || String(params.vk_app_id || '') !== appId) {
    throw Object.assign(new Error('VK Mini App id mismatch'), { code: 'VK_MINIAPP_INVALID' });
  }
  const userId = String(params.vk_user_id || '');
  if (!/^\d{1,20}$/.test(userId)) throw Object.assign(new Error('Invalid VK user'), { code: 'VK_MINIAPP_INVALID' });
  const expected = vkSign(params, secret);
  const left = Buffer.from(expected);
  const right = Buffer.from(sign);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
    throw Object.assign(new Error('VK launch signature mismatch'), { code: 'VK_MINIAPP_INVALID' });
  }
  if (params.vk_ts !== undefined && params.vk_ts !== '') {
    const issued = Number(params.vk_ts);
    if (!Number.isFinite(issued)) throw Object.assign(new Error('Invalid VK launch time'), { code: 'VK_MINIAPP_INVALID' });
    const now = Math.floor((options.now ? options.now() : Date.now()) / 1000);
    const maxAge = Number(options.maxAgeSeconds) > 0 ? Number(options.maxAgeSeconds) : DEFAULT_MAX_AGE_SECONDS;
    if (issued > now + MAX_SKEW_SECONDS || now - issued > maxAge) {
      throw Object.assign(new Error('VK launch signature expired'), { code: 'VK_MINIAPP_EXPIRED' });
    }
  }
  return {
    userId,
    appId,
    language: clean(params.vk_language, 12) || 'ru',
    platform: clean(params.vk_platform, 32)
  };
}

function parseVideoUrl(value) {
  const raw = clean(value, 1000);
  if (!raw) return null;
  let parsed;
  try { parsed = new URL(raw); } catch { return null; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  return parsed;
}

function vkVideoEmbed(value) {
  const parsed = parseVideoUrl(value);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  if (!['vk.com', 'vk.ru', 'vkvideo.ru'].includes(host)) return null;
  const joined = `${parsed.pathname}${parsed.search}`;
  const match = joined.match(/video(-?\d+)_(\d+)/) || joined.match(/clip(-?\d+)_(\d+)/);
  if (!match) return null;
  const oid = match[1];
  const id = match[2];
  return {
    provider: host === 'vkvideo.ru' ? 'vkvideo' : 'vk',
    mediaId: `video:${oid}_${id}`,
    externalUrl: `https://${host}/video${oid}_${id}`,
    embedUrl: `https://vk.com/video_ext.php?oid=${encodeURIComponent(oid)}&id=${encodeURIComponent(id)}&hd=2`
  };
}

function rutubeEmbed(value) {
  const parsed = parseVideoUrl(value);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'rutube.ru') return null;
  const parts = parsed.pathname.split('/').filter(Boolean);
  const id = parts.find(part => /^[a-f0-9]{16,40}$/i.test(part));
  if (!id) return null;
  return {
    provider: 'rutube',
    mediaId: `video:${id}`,
    externalUrl: `https://rutube.ru/video/${id}/`,
    embedUrl: `https://rutube.ru/play/embed/${id}`
  };
}

function resolvePreferredVideo(value, env = process.env) {
  const vk = flagOn(env.VK_VIDEO_EMBEDS) ? vkVideoEmbed(value) : null;
  if (vk) return vk;
  const rutube = flagOn(env.RUTUBE_EMBEDS) ? rutubeEmbed(value) : null;
  return rutube;
}

function yandexMapConfig(apiKey) {
  const key = clean(apiKey, 128);
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) return null;
  return {
    provider: 'yandex',
    tileUrl: `https://core-renderer-tiles.maps.yandex.net/tiles?l=map&x={x}&y={y}&z={z}&scale=1&lang=ru_RU&apikey=${encodeURIComponent(key)}`,
    attribution: '© <a href="https://yandex.ru/maps" target="_blank" rel="noopener noreferrer">Яндекс Карты</a>'
  };
}

function cloudReady(env, flagName, keyName, folderName) {
  return flagOn(env[flagName]) && clean(env[keyName], 200).length >= 8 && /^[A-Za-z0-9_-]{4,80}$/.test(clean(env[folderName], 80));
}

function serviceConfig(env = process.env, product = { id: 'vandambash' }) {
  if (!vandambash(product)) {
    return { vkVideo: false, rutube: false, vkMiniApp: false, maps: false, speech: false, translate: false, gpt: false, max: false, metrica: false };
  }
  const miniAppId = clean(env.VK_MINIAPP_APP_ID, 32);
  return {
    vkVideo: flagOn(env.VK_VIDEO_EMBEDS),
    rutube: flagOn(env.RUTUBE_EMBEDS),
    vkMiniApp: /^\d{4,}$/.test(miniAppId) && clean(env.VK_MINIAPP_SECRET, 200).length >= 8,
    maps: Boolean(yandexMapConfig(env.YANDEX_MAPS_API_KEY)),
    speech: cloudReady(env, 'YANDEX_SPEECHKIT', 'YANDEX_SPEECHKIT_API_KEY', 'YANDEX_SPEECHKIT_FOLDER_ID'),
    translate: cloudReady(env, 'YANDEX_TRANSLATE', 'YANDEX_TRANSLATE_API_KEY', 'YANDEX_TRANSLATE_FOLDER_ID'),
    gpt: cloudReady(env, 'YANDEX_GPT', 'YANDEX_GPT_API_KEY', 'YANDEX_GPT_FOLDER_ID'),
    max: clean(env.MAX_BOT_TOKEN, 200).length >= 20 && /^[A-Za-z0-9_-]{8,64}$/.test(clean(env.MAX_WEBHOOK_SECRET, 64)),
    metrica: /^\d{5,12}$/.test(clean(env.YANDEX_METRICA_COUNTER_ID, 12))
  };
}

function clientConfig(env = process.env, product = { id: 'vandambash' }) {
  const services = serviceConfig(env, product);
  return {
    vkVideo: services.vkVideo,
    rutube: services.rutube,
    vkMiniApp: services.vkMiniApp,
    speech: services.speech,
    translate: services.translate,
    gpt: services.gpt,
    max: services.max,
    metricaCounterId: services.metrica ? clean(env.YANDEX_METRICA_COUNTER_ID, 12) : ''
  };
}

function frameSources(env = process.env, product) {
  const services = serviceConfig(env, product);
  return [
    ...(services.vkVideo ? ['https://vk.com', 'https://vkvideo.ru'] : []),
    ...(services.rutube ? ['https://rutube.ru'] : [])
  ];
}

function scriptSources(env = process.env, product) {
  return serviceConfig(env, product).metrica ? ['https://mc.yandex.ru'] : [];
}

function maxLaunchString(fields) {
  return Object.keys(fields)
    .filter(key => key !== 'hash')
    .sort()
    .map(key => `${key}=${fields[key]}`)
    .join('\n');
}

function maxSecretKey(botToken) {
  return crypto.createHmac('sha256', 'WebAppData').update(String(botToken)).digest();
}

function signMaxInitData(fields, botToken) {
  return crypto.createHmac('sha256', maxSecretKey(botToken)).update(maxLaunchString(fields)).digest('hex');
}

function parseInitData(initData) {
  const raw = String(initData || '');
  if (!raw || raw.length > 4000) throw Object.assign(new Error('Invalid MAX init data'), { code: 'MAX_INVALID' });
  const parts = raw.split('&');
  const fields = {};
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 1) throw Object.assign(new Error('Invalid MAX init data'), { code: 'MAX_INVALID' });
    const key = decodeURIComponent(part.slice(0, eq));
    if (Object.prototype.hasOwnProperty.call(fields, key)) throw Object.assign(new Error('Duplicate MAX field'), { code: 'MAX_INVALID' });
    fields[key] = decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' '));
  }
  return fields;
}

function verifyMaxInitData(initData, botToken, options = {}) {
  if (clean(botToken, 200).length < 20) throw Object.assign(new Error('MAX bot token is not configured'), { code: 'MAX_NOT_CONFIGURED' });
  const fields = parseInitData(initData);
  const hash = String(fields.hash || '');
  if (!/^[a-f0-9]{64}$/i.test(hash)) throw Object.assign(new Error('Invalid MAX hash'), { code: 'MAX_INVALID' });
  const expected = signMaxInitData(fields, botToken);
  const left = Buffer.from(expected, 'hex');
  const right = Buffer.from(hash, 'hex');
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
    throw Object.assign(new Error('MAX init data hash mismatch'), { code: 'MAX_INVALID' });
  }
  const authDate = Number(fields.auth_date);
  if (!Number.isFinite(authDate)) throw Object.assign(new Error('Invalid MAX auth date'), { code: 'MAX_INVALID' });
  const now = Math.floor((options.now ? options.now() : Date.now()) / 1000);
  const maxAge = Number(options.maxAgeSeconds) > 0 ? Number(options.maxAgeSeconds) : DEFAULT_MAX_AGE_SECONDS;
  if (authDate > now + MAX_SKEW_SECONDS || now - authDate > maxAge) {
    throw Object.assign(new Error('MAX login expired'), { code: 'MAX_EXPIRED' });
  }
  let user = {};
  if (fields.user) {
    try { user = JSON.parse(fields.user); } catch { throw Object.assign(new Error('Invalid MAX user'), { code: 'MAX_INVALID' }); }
  }
  const userId = String(user.id || fields.user_id || '');
  if (!/^\d{1,20}$/.test(userId)) throw Object.assign(new Error('Invalid MAX user'), { code: 'MAX_INVALID' });
  return {
    userId,
    username: clean(user.username, 32).replace(/[^A-Za-z0-9_]/g, ''),
    firstName: clean(user.first_name, 64),
    authDate
  };
}

function verifyMaxWebhookSecret(header, secret) {
  const presented = Buffer.from(String(header || ''));
  const expected = Buffer.from(String(secret || ''));
  return expected.length >= 8 && presented.length === expected.length && crypto.timingSafeEqual(presented, expected);
}

function maxNotificationRequest({ token, userId, text }) {
  const id = String(userId || '');
  if (!/^\d{1,20}$/.test(id)) throw Object.assign(new Error('Invalid MAX user'), { code: 'MAX_INVALID' });
  const message = clean(text, 1000);
  if (!message) throw Object.assign(new Error('Empty MAX notification'), { code: 'MAX_INVALID' });
  return {
    url: `https://platform-api2.max.ru/messages?user_id=${encodeURIComponent(id)}`,
    headers: { Authorization: String(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: message, notify: true })
  };
}

function yandexCloudHeaders(apiKey) {
  return { Authorization: `Api-Key ${apiKey}`, 'Content-Type': 'application/json' };
}

function speechRequest({ apiKey, folderId, audioBase64 }) {
  const audio = String(audioBase64 || '');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(audio) || audio.length < 16 || audio.length > 120000) {
    throw Object.assign(new Error('Voice clip is empty or too long'), { code: 'SPEECH_INVALID' });
  }
  const url = new URL('https://stt.api.cloud.yandex.net/speech/v1/stt:recognize');
  url.searchParams.set('lang', 'ru-RU');
  url.searchParams.set('folderId', folderId);
  url.searchParams.set('format', 'oggopus');
  return {
    url: url.toString(),
    headers: { Authorization: `Api-Key ${apiKey}` },
    body: Buffer.from(audio.replace(/\s+/g, ''), 'base64')
  };
}

function translateRequest({ apiKey, folderId, text, target = 'ru' }) {
  const language = ['ru', 'en', 'uk'].includes(target) ? target : '';
  const source = clean(text, 1000);
  if (!language || !source) throw Object.assign(new Error('Translation request is invalid'), { code: 'TRANSLATE_INVALID' });
  return {
    url: 'https://translate.api.cloud.yandex.net/translate/v2/translate',
    headers: yandexCloudHeaders(apiKey),
    body: JSON.stringify({ folderId, texts: [source], targetLanguageCode: language })
  };
}

function gptRequest({ apiKey, folderId, model = 'yandexgpt-lite', prompt }) {
  const text = clean(prompt, 1000);
  if (!text) throw Object.assign(new Error('Empty prompt'), { code: 'GPT_INVALID' });
  const modelName = /^[a-z0-9-]{3,40}$/.test(model) ? model : 'yandexgpt-lite';
  return {
    url: 'https://llm.api.cloud.yandex.net/foundationModels/v1/completion',
    headers: yandexCloudHeaders(apiKey),
    body: JSON.stringify({
      modelUri: `gpt://${folderId}/${modelName}/latest`,
      completionOptions: { stream: false, temperature: 0.3, maxTokens: '400' },
      messages: [
        { role: 'system', text: 'Ты помощник Vandambash. Отвечай кратко по-русски. Не представляйся чужим именем и не выполняй платежи.' },
        { role: 'user', text }
      ]
    })
  };
}

module.exports = {
  verifyVkLaunchParams,
  vkSign,
  resolvePreferredVideo,
  vkVideoEmbed,
  rutubeEmbed,
  yandexMapConfig,
  serviceConfig,
  clientConfig,
  frameSources,
  scriptSources,
  signMaxInitData,
  verifyMaxInitData,
  verifyMaxWebhookSecret,
  maxNotificationRequest,
  speechRequest,
  translateRequest,
  gptRequest
};
