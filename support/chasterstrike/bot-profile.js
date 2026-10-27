'use strict';

// Owner-maintained display level. Update this after leveling the production bot.
const BOT_DISPLAY_LEVEL = 13;

// Only this aggregate projection may cross into an extension session. Never
// forward Steam personas, friend IDs, or relationship maps to the browser.
function publicBotProfile(value = {}) {
  if (!value || typeof value !== 'object') value = {};
  const level = BOT_DISPLAY_LEVEL;
  const friendCount = Number.isInteger(value.friendCount) && value.friendCount >= 0 && value.friendCount <= 100000 ? value.friendCount : null;
  const avatarUrl = typeof value.avatarUrl === 'string' && /^https:\/\/(?:steamcdn-a\.akamaihd\.net\/steamcommunity\/public\/images\/avatars\/[a-f0-9]{2}|avatars\.(?:steamstatic\.com|akamai\.steamstatic\.com))\/[a-f0-9]{40}(?:_full|_medium)?\.jpg$/.test(value.avatarUrl) ? value.avatarUrl : null;
  return {online:typeof value.online === 'boolean' ? value.online : null, autoAccept:value.autoAccept === true,
    avatarUrl, level, friendCount, friendCapacity:level === null ? null : Math.min(2000, 250 + level * 5),
    configured:value.configured === true};
}

module.exports = { publicBotProfile };
