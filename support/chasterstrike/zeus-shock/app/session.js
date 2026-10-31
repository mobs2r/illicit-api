'use strict';

const { trayMenu } = require('./menu');

// Measured from Chaster's own Keycloak login button on
// sso.chaster.app (class bg-chaster-accent, rounded-3xl, Nunito 600).
// Their button is text only. Docs and the OAuth pages do not publish a
// "Login with Chaster" logo, so the companion uses a neutral circle.
const CHASTER_SIGN_IN = Object.freeze({
  label: 'Sign in with Chaster',
  background: '#8291d7',
  hover: '#7382cd',
  color: '#ffffff',
  radius: '24px',
  fontFamily: 'Nunito, system-ui, sans-serif',
  fontWeight: '600',
  fontSize: '16px',
  padding: '8px 16px',
  mark: 'neutral-circle'
});

function providersFrom({ signedIn = false, providers } = {}) {
  if (providers && typeof providers === 'object') {
    return {
      chaster: Boolean(providers.chaster),
      steam: Boolean(providers.steam),
      omerta: Boolean(providers.omerta)
    };
  }
  return { chaster: Boolean(signedIn), steam: false, omerta: false };
}

function statusFor(flags, signedIn) {
  const names = [];
  if (flags.chaster) names.push('Chaster');
  if (flags.steam) names.push('Steam');
  if (flags.omerta) names.push('Omerta');
  if (!names.length) return signedIn ? 'Signed in' : 'Signed out';
  if (names.length === 1) return `Signed in with ${names[0]}`;
  return `Signed in with ${names.join(' and ')}`;
}

function companionView({ signedIn = false, dryRun = true, providers } = {}) {
  const flags = providersFrom({ signedIn, providers });
  const inSession = Boolean(signedIn) || flags.chaster || flags.steam || flags.omerta;
  return {
    signedIn: inSession,
    showSignIn: !inSession,
    showPiShock: inSession,
    providers: flags,
    status: statusFor(flags, inSession),
    tray: trayMenu({ signedIn: inSession, dryRun })
  };
}

function parseChasterSession(raw) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return Boolean(parsed && String(parsed.accessToken || '').trim());
  } catch {
    return false;
  }
}

function parsePiShock(raw) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return {
      username: String(parsed.username || ''),
      apiKey: String(parsed.apiKey || ''),
      code: String(parsed.code || '')
    };
  } catch {
    return null;
  }
}

function parseSteamSession(raw) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return Boolean(parsed
      && parsed.provider === 'steam'
      && parsed.companionOnly === true
      && /^7656119\d{10}$/.test(String(parsed.steamId || ''))
      && String(parsed.sessionToken || '').trim());
  } catch {
    return false;
  }
}

function parseOmertaSession(raw) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return Boolean(parsed
      && parsed.provider === 'omerta'
      && parsed.companionOnly === false
      && String(parsed.deviceToken || '').trim());
  } catch {
    return false;
  }
}

function accountsRemovedOnSignOut() {
  return ['chaster', 'steam', 'omerta'];
}

module.exports = {
  CHASTER_SIGN_IN,
  accountsRemovedOnSignOut,
  companionView,
  parseChasterSession,
  parseOmertaSession,
  parsePiShock,
  parseSteamSession
};
