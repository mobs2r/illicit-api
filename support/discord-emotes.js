'use strict';

// Application-owned emoji are accessible without reading a user's guild list.
// Guild emoji require a separate opt-in OAuth scope and bot membership.
const CACHE_MS = 5 * 60 * 1000;
let cache = { applicationId: '', expiresAt: 0, emotes: [] };

function discordEmojiPayload(item = {}) {
  const id = String(item.id || '');
  const nativeName = String(item.name || '');
  if (!/^\d{15,25}$/.test(id) || !/^[a-zA-Z0-9_]{2,32}$/.test(nativeName) || item.available === false) return null;
  const name = `discord_${nativeName.toLowerCase()}`;
  return {
    name,
    code: `:${name}:`,
    count: 1,
    iconUrl: `https://cdn.discordapp.com/emojis/${id}.webp?size=48${item.animated ? '&animated=true' : ''}`,
    marketHashName: `Discord application emoji ${nativeName}`,
    displayName: nativeName,
    provider: 'discord',
    providerEmoteId: id,
    channelId: '',
    channelName: 'Discord application',
    source: 'discord-application-api',
    entitlement: 'connected_discord_application',
    default: false
  };
}

async function loadDiscordApplicationEmotes({ applicationId, botToken, fetchImpl = fetch, now = Date.now() } = {}) {
  if (!/^\d{15,25}$/.test(String(applicationId || '')) || !botToken) return [];
  if (cache.applicationId === applicationId && cache.expiresAt > now) return cache.emotes;
  const response = await fetchImpl(`https://discord.com/api/v10/applications/${applicationId}/emojis`, {
    headers: { Authorization: `Bot ${botToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
  });
  if (!response.ok) throw new Error(`Discord application emojis returned HTTP ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload?.items)) throw new Error('Discord application emoji response was invalid');
  const emotes = payload.items.map(discordEmojiPayload).filter(Boolean).slice(0, 2000);
  cache = { applicationId, expiresAt: now + CACHE_MS, emotes };
  return emotes;
}

module.exports = { discordEmojiPayload, loadDiscordApplicationEmotes };
