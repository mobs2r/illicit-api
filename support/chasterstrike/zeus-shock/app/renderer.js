'use strict';

const status = document.getElementById('status');
const blurb = document.getElementById('blurb');
const form = document.getElementById('settings');
const signIn = document.getElementById('signIn');
const signOut = document.getElementById('signOut');
const clearShock = document.getElementById('clearShock');

function applyView(signedIn) {
  document.body.dataset.signedIn = signedIn ? 'yes' : 'no';
  status.textContent = signedIn ? 'Signed in with Chaster' : 'Signed out';
  if (!signedIn) {
    for (const name of ['username', 'apiKey', 'code']) {
      if (form.elements[name]) form.elements[name].value = '';
    }
  }
}

function fillSettings(settings) {
  for (const [key, value] of Object.entries(settings || {})) {
    const field = form.elements[key];
    if (field && value != null && value !== '') field.value = value;
  }
}

signIn.addEventListener('click', async () => {
  if (!window.companion || typeof window.companion.signIn !== 'function') {
    applyView(false);
    return;
  }
  signIn.disabled = true;
  status.textContent = 'Opening Chaster…';
  try {
    const session = await window.companion.signIn();
    applyView(Boolean(session && session.signedIn));
    if (session && session.settings) fillSettings(session.settings);
  } catch (error) {
    status.textContent = error.message || 'Sign-in failed';
    applyView(false);
  } finally {
    signIn.disabled = false;
  }
});

signOut.addEventListener('click', async () => {
  if (!window.companion || typeof window.companion.signOut !== 'function') return;
  await window.companion.signOut();
  applyView(false);
});

clearShock.addEventListener('click', async () => {
  if (!window.companion || typeof window.companion.clearPiShock !== 'function') return;
  await window.companion.clearPiShock();
  for (const name of ['username', 'apiKey', 'code']) form.elements[name].value = '';
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (document.body.dataset.signedIn !== 'yes') return;
  const values = Object.fromEntries(new FormData(form));
  if (!window.companion || typeof window.companion.saveSettings !== 'function') return;
  await window.companion.saveSettings(values);
});

function boot(state) {
  applyView(Boolean(state && state.signedIn));
  if (state && state.signedIn) fillSettings(state.settings);
}

if (window.companion && typeof window.companion.load === 'function') {
  window.companion.load().then(boot).catch(() => applyView(false));
} else if (new URLSearchParams(location.search).get('preview') === 'signed-in') {
  boot({ signedIn: true, settings: { intensity: 10, duration: 1, maxIntensity: 25, maxDuration: 2, cooldownSeconds: 10, mode: 'shock' } });
} else {
  applyView(false);
}
