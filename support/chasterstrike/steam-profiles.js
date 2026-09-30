'use strict';
const validId = value => /^7656119\d{10}$/.test(String(value || ''));

function publicSteamProfile(profile, steamId) {
  if (!validId(steamId)) return null;
  const matched = profile?.steamId === steamId;
  const avatar = matched && typeof profile.avatar === 'string' && /^https:\/\/avatars\.(?:(?:fastly|akamai)\.)?steamstatic\.com\/[a-f0-9]{40}(?:_full|_medium)?\.jpg$/.test(profile.avatar) ? profile.avatar : null;
  return {profileUrl:`https://steamcommunity.com/profiles/${steamId}`,
    username:matched && typeof profile.username === 'string' ? profile.username.slice(0,80) : null, avatarUrl:avatar};
}

// Read-only, bounded cache of public Steam cosmetics. No identities or lock
// settings are written, and a Steam outage must not prevent the UI loading.
function createSteamProfileLoader(fetchProfiles, now = Date.now) {
  const cache = new Map(), pending = new Map();
  async function load(steamId) {
    if (!validId(steamId)) return null;
    const cached = cache.get(steamId);
    if (cached?.expires > now()) return cached.profile;
    if (pending.has(steamId)) return pending.get(steamId);
    const job = (async () => {
      let profile;
      try { profile = (await fetchProfiles([steamId])).get(steamId); } catch (_) {}
      const result = publicSteamProfile(profile, steamId);
      if (cache.size >= 1000) cache.delete(cache.keys().next().value);
      cache.set(steamId,{profile:result,expires:now()+(profile?300000:30000)});
      return result;
    })().finally(()=>pending.delete(steamId));
    pending.set(steamId,job);
    return job;
  }
  return load;
}
module.exports = {publicSteamProfile,createSteamProfileLoader};
