'use strict';

function setupError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function extensionWearer(source, slug) {
  const session = source?.session;
  const wearerId = String(session?.lock?.user?._id || '');
  if (!session || session.slug !== slug) throw setupError(403, 'This token does not belong to Chaster-Strike.');
  if (source.role !== 'wearer' || !wearerId || wearerId !== source.userId) {
    throw setupError(403, 'Only the authenticated wearer can connect their Steam match history.');
  }
  if (!session.lock?._id || !(session.sessionId || session._id)) throw setupError(403, 'An active extension session is required.');
  return wearerId;
}

async function connectExtensionSteam(deps, source, input) {
  const wearerId = extensionWearer(source, deps.slug);
  if (!deps.rateLimit(wearerId)) throw setupError(429, 'Steam connection attempts are cooling down. Try again later.');
  const ownerId = await deps.resolveOwner(source);
  if (!ownerId) throw setupError(403, 'The wearer could not be identified. Reopen the extension from your lock.');
  const linkedSteamId = await deps.linkedSteamId(ownerId);
  const steamId = String(input.steamId || linkedSteamId || '').trim();
  if (!/^7656119\d{10}$/.test(steamId)) throw setupError(400, 'Enter your 17-digit SteamID64.');
  if (linkedSteamId && linkedSteamId !== steamId) throw setupError(409, 'Use the Steam account already connected to this wearer.');
  const gameAuthCode = deps.normalizeAuthCode(input.gameAuthCode);
  const shareCode = deps.normalizeShareCode(input.latestShareCode);
  let next;
  try {
    next = await deps.validateSteam(steamId, gameAuthCode, shareCode);
  } catch (error) {
    if ([429, 503].includes(error.statusCode)) throw setupError(error.statusCode, 'Steam is temporarily unavailable. Your new codes have not been saved. Please try again later.');
    throw error;
  }
  await deps.saveConnection({ ownerId, wearerId, steamId, gameAuthCode, shareCode, nextCode: next.nextCode });
  return { success: true, message: 'Steam match access verified and saved. New matches will be checked automatically once the demo resolver is online.' };
}

module.exports = { extensionWearer, connectExtensionSteam };
