'use strict';

const status = document.getElementById('status');
const form = document.getElementById('settings');
const signIn = document.getElementById('signIn');

function setStatus(text) { status.textContent = text; }

signIn.addEventListener('click', async () => {
  if (!window.companion || typeof window.companion.signIn !== 'function') {
    setStatus('Signed out');
    return;
  }
  signIn.disabled = true;
  setStatus('Opening Chaster…');
  try {
    const session = await window.companion.signIn();
    setStatus(session && session.signedIn ? 'Signed in with Chaster' : 'Signed out');
  } catch (error) {
    setStatus(error.message || 'Sign-in failed');
  } finally {
    signIn.disabled = false;
  }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  if (!window.companion || typeof window.companion.saveSettings !== 'function') return;
  await window.companion.saveSettings(values);
  setStatus(status.textContent);
});

if (window.companion && typeof window.companion.load === 'function') {
  window.companion.load().then(state => {
    if (!state) return;
    for (const [key, value] of Object.entries(state.settings || {})) {
      const field = form.elements[key];
      if (field && value != null) field.value = value;
    }
    setStatus(state.signedIn ? 'Signed in with Chaster' : 'Signed out');
  }).catch(() => {});
}
