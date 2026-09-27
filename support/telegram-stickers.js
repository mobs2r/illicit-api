'use strict';

const { createHash } = require('node:crypto');

function createTelegramStickers({ botToken = '', packs = [], apiOrigin, fetchImpl = global.fetch } = {}) {
  const allowedPacks = [...new Set(packs.filter(name => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)))].slice(0, 10);
  const configured = Boolean(botToken && allowedPacks.length);
  let expires = 0;
  let entries = new Map();
  let pending = null;
  let failureUntil = 0;
  const images = new Map();

  async function call(method, body) {
    const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Telegram stickers are temporarily unavailable.');
    const payload = await response.json();
    if (payload.ok !== true) throw new Error('Telegram sticker request was unsuccessful.');
    return payload.result;
  }

  async function load() {
    if (!configured) return [];
    if (failureUntil > Date.now()) throw new Error('Telegram stickers are temporarily unavailable.');
    if (expires > Date.now()) return [...entries.values()].map(entry => entry.emote);
    if (pending) return pending;
    pending = (async () => {
      const next = new Map();
      for (const name of allowedPacks) {
        const pack = await call('getStickerSet', { name });
        for (const item of (pack.stickers || []).slice(0, 120)) {
          const media = item.is_animated || item.is_video ? item.thumbnail : item;
          if (!media?.file_id || !media.file_unique_id) continue;
          const id = createHash('sha256').update(`${name}:${media.file_unique_id}`).digest('hex').slice(0, 32);
          next.set(id, { fileId: media.file_id, emote: {
            name: `tg_${id}`, code: `:tg_${id}:`, count: 1, iconUrl: `${apiOrigin}/api/emotes/telegram/${id}`,
            displayName: `${item.emoji || 'Sticker'} · ${String(pack.title || name).slice(0, 100)}`,
            provider: 'telegram', providerEmoteId: id, channelName: String(pack.title || name).slice(0, 100),
            source: 'telegram-public-pack', entitlement: 'site-approved-public-pack', default: false
          } });
        }
      }
      entries = next;
      expires = Date.now() + 10 * 60 * 1000;
      return [...entries.values()].map(entry => entry.emote);
    })().catch(error => { failureUntil = Date.now() + 30 * 1000; throw error; }).finally(() => { pending = null; });
    return pending;
  }

  async function image(id) {
    if (!/^[a-f0-9]{32}$/.test(id)) return null;
    await load();
    const entry = entries.get(id);
    if (!entry) return null;
    const cached = images.get(id);
    if (cached && cached.expiresAt > Date.now()) return cached;
    const file = await call('getFile', { file_id: entry.fileId });
    const filePath = String(file.file_path || '');
    if (!/^[A-Za-z0-9_./-]+\.(webp|png|jpe?g)$/i.test(filePath) || filePath.includes('..') || Number(file.file_size) > 1024 * 1024) return null;
    const response = await fetchImpl(`https://api.telegram.org/file/bot${botToken}/${filePath}`, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!response.ok) return null;
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 1024 * 1024) throw new Error('Sticker image exceeded the size limit.');
      chunks.push(chunk);
    }
    const contentType = /\.webp$/i.test(filePath) ? 'image/webp' : /\.png$/i.test(filePath) ? 'image/png' : 'image/jpeg';
    while (images.size >= 32) images.delete(images.keys().next().value);
    const result = { body: Buffer.concat(chunks), contentType, expiresAt: Date.now() + 10 * 60 * 1000 };
    images.set(id, result);
    return result;
  }

  return { configured, load, image };
}

module.exports = { createTelegramStickers };
