'use strict';

// A Zeus death reported by the companion. The wearer's Chaster access token
// proves the lock. Applying time uses an existing extension session when one
// is already stored. This module does not create tables.

const USERINFO_URL = 'https://sso.chaster.app/auth/realms/app/protocol/openid-connect/userinfo';

function lockList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload && payload.locks)) return payload.locks;
  if (Array.isArray(payload && payload.results)) return payload.results;
  return [];
}

function deathSeconds(config) {
  const seconds = Number(config && (config.deathTax ?? config.death));
  if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 1200) return 0;
  return seconds;
}

async function reportZeusDeath({
  accessToken,
  lockId,
  deathId,
  apiOrigin = 'https://api.chaster.app',
  fetchImpl = fetch,
  lookupSession,
  applyAction
} = {}) {
  const token = String(accessToken || '').trim();
  const lock = String(lockId || '').trim();
  if (!token) return { status: 401, body: { error: 'Sign in with Chaster first.' } };
  if (!lock || !deathId) return { status: 400, body: { error: 'lockId and deathId are required.' } };
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const userResponse = await fetchImpl(USERINFO_URL, { headers });
  if (!userResponse.ok) return { status: 401, body: { error: 'Chaster authorization expired. Sign in again.' } };
  const user = await userResponse.json().catch(() => ({}));
  const locksResponse = await fetchImpl(`${apiOrigin.replace(/\/+$/, '')}/locks?status=active`, { headers });
  if (!locksResponse.ok) return { status: 502, body: { error: 'Chaster did not return this account\'s locks.' } };
  const locks = lockList(await locksResponse.json().catch(() => []));
  const owned = locks.some(item => String(item && (item._id || item.id) || '') === lock);
  if (!owned) return { status: 403, body: { error: 'That lock is not on the signed-in Chaster account.' } };
  let session = null;
  if (typeof lookupSession === 'function') {
    try { session = await lookupSession(lock, String(user.sub || '')); } catch { session = null; }
  }
  const seconds = deathSeconds(session && session.config);
  if (session && session.sessionId && seconds > 0 && typeof applyAction === 'function') {
    try {
      await applyAction({ sessionId: session.sessionId, lockId: lock, seconds, deathId: String(deathId) });
    } catch (error) {
      console.error('companion lock action skipped:', error && error.message);
      return {
        status: 200,
        body: {
          accepted: true,
          applied: false,
          deathId: String(deathId),
          reason: 'The extension action could not be applied.'
        }
      };
    }
    return { status: 200, body: { accepted: true, applied: true, seconds, deathId: String(deathId) } };
  }
  return {
    status: 200,
    body: {
      accepted: true,
      applied: false,
      deathId: String(deathId),
      reason: session && session.sessionId ? 'This lock has no death time configured.' : 'The Chaster-Strike extension session is not linked to this lock yet.'
    }
  };
}

module.exports = { deathSeconds, lockList, reportZeusDeath };
