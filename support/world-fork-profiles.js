'use strict';

// Planning profiles for future, separately deployed worlds. Importing this
// module does not change Omerta or Atlantis routing, auth, or moderation.
const PROFILES = Object.freeze({
  vandambash: Object.freeze({
    id: 'vandambash', domain: 'vandambash.com', locale: 'ru', locales: Object.freeze(['ru']), accountNamespace: 'vandambash',
    primaryAuth: Object.freeze(['steam', 'vk', 'yandex', 'telegram']), fallbackAuth: Object.freeze(['local']),
    emoteSources: Object.freeze({ steam: true, discord: false, twitch: true, kick: true }),
    regionalReviewRequired: true
  }),
  vandamebash: Object.freeze({
    id: 'vandamebash', domain: 'vandamebash.com', locale: 'uk', locales: Object.freeze(['uk', 'en']), accountNamespace: 'vandamebash',
    primaryAuth: Object.freeze(['steam', 'google', 'discord', 'telegram']), fallbackAuth: Object.freeze(['local']),
    emoteSources: Object.freeze({ steam: true, discord: true, twitch: true, kick: true }),
    regionalReviewRequired: false
  })
});

function getWorldForkProfile(id) {
  return PROFILES[String(id || '').toLowerCase()] || null;
}

function availableForkAuth(profile, providerConfig = {}) {
  if (!profile) return [];
  return [...profile.primaryAuth, ...profile.fallbackAuth].filter(id => id === 'local' || providerConfig[id]?.enabled === true);
}

function allowedForkEmotes(profile, providerAvailability = {}, regionalApproval = {}) {
  if (!profile) return [];
  return Object.entries(profile.emoteSources)
    .filter(([id, enabled]) => enabled && providerAvailability[id] === true)
    .filter(([id]) => !profile.regionalReviewRequired || id === 'steam' || regionalApproval[id] === true)
    .map(([id]) => id);
}

module.exports = { PROFILES, getWorldForkProfile, availableForkAuth, allowedForkEmotes };
