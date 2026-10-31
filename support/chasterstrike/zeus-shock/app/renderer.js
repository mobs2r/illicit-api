'use strict';

const status = document.getElementById('status');
const form = document.getElementById('settings');
const signIn = document.getElementById('signIn');
const signInSteam = document.getElementById('signInSteam');
const signInOmerta = document.getElementById('signInOmerta');
const signOut = document.getElementById('signOut');
const clearShock = document.getElementById('clearShock');
const gameGrid = document.getElementById('gameGrid');
const gameNote = document.getElementById('gameNote');
const sessionLine = document.getElementById('sessionLine');

const CHIP = {
  chaster: 'Chaster · companion',
  steam: 'Steam · companion',
  omerta: 'Omerta · linked account'
};

function renderSession(providers) {
  sessionLine.replaceChildren();
  for (const [key, label] of Object.entries(CHIP)) {
    if (!providers || !providers[key]) continue;
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = label;
    sessionLine.appendChild(chip);
  }
}

function applyView(state) {
  const signedIn = Boolean(state && state.signedIn);
  document.body.dataset.signedIn = signedIn ? 'yes' : 'no';
  status.textContent = (state && state.status) || (signedIn ? 'Signed in' : 'Signed out');
  renderSession(state && state.providers);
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

function selectGame(game, button) {
  for (const tile of gameGrid.querySelectorAll('.tile')) tile.setAttribute('aria-pressed', 'false');
  button.setAttribute('aria-pressed', 'true');
  gameNote.hidden = false;
  gameNote.textContent = `${game.name} · ${window.LockLinkGames.statusLabel(game.status)}. ${game.note}`;
}

function renderGames() {
  const catalog = window.LockLinkGames;
  if (!catalog || !gameGrid) return;
  gameGrid.replaceChildren();
  catalog.GAMES.forEach((game, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tile';
    button.dataset.status = game.status;
    button.dataset.game = game.id;
    button.style.setProperty('--i', String(index));
    button.setAttribute('aria-pressed', 'false');
    const bubble = document.createElement('span');
    bubble.className = 'icon-bubble';
    bubble.innerHTML = catalog.icon(game.id);
    const name = document.createElement('span');
    name.className = 'tile-name';
    name.textContent = game.name;
    const label = document.createElement('span');
    label.className = 'tile-status';
    label.textContent = catalog.statusLabel(game.status);
    const summary = document.createElement('span');
    summary.className = 'tile-summary';
    summary.textContent = game.summary;
    button.append(bubble, name, label, summary);
    button.addEventListener('click', () => selectGame(game, button));
    gameGrid.appendChild(button);
  });
}

async function startSignIn(button, provider, pending) {
  if (!window.companion || typeof window.companion.signIn !== 'function') {
    applyView(false);
    return;
  }
  button.disabled = true;
  status.textContent = pending;
  try {
    const session = await window.companion.signIn(provider);
    applyView(session);
    if (session && session.settings) fillSettings(session.settings);
  } catch (error) {
    status.textContent = error.message || 'Sign-in failed';
    applyView(false);
  } finally {
    button.disabled = false;
  }
}

signInSteam.addEventListener('click', () => startSignIn(signInSteam, 'steam', 'Opening Steam…'));
signIn.addEventListener('click', () => startSignIn(signIn, 'chaster', 'Opening Chaster…'));
signInOmerta.addEventListener('click', () => startSignIn(signInOmerta, 'omerta', 'Opening Omerta…'));

signOut.addEventListener('click', async () => {
  if (!window.companion || typeof window.companion.signOut !== 'function') return;
  await window.companion.signOut();
  applyView({ signedIn: false, status: 'Signed out' });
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
  status.textContent = 'Settings saved';
});

function boot(state) {
  applyView(state && state.signedIn ? state : { signedIn: false, status: 'Signed out' });
  if (state && state.signedIn) fillSettings(state.settings);
}

renderGames();

if (window.companion && typeof window.companion.load === 'function') {
  window.companion.load().then(boot).catch(() => applyView({ signedIn: false, status: 'Signed out' }));
} else if (new URLSearchParams(location.search).get('preview') === 'signed-in') {
  boot({
    signedIn: true,
    status: 'Signed in with Chaster',
    providers: { chaster: true, steam: false, omerta: false },
    settings: { intensity: 10, duration: 1, maxIntensity: 25, maxDuration: 2, cooldownSeconds: 10, mode: 'shock' }
  });
} else {
  applyView({ signedIn: false, status: 'Signed out' });
}
