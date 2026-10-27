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

function companionView({ signedIn = false, dryRun = true } = {}) {
  const inSession = Boolean(signedIn);
  return {
    signedIn: inSession,
    showSignIn: !inSession,
    showPiShock: inSession,
    status: inSession ? 'Signed in with Chaster' : 'Signed out',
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

function accountsRemovedOnSignOut() {
  return ['chaster'];
}

module.exports = {
  CHASTER_SIGN_IN,
  accountsRemovedOnSignOut,
  companionView,
  parseChasterSession,
  parsePiShock
};
