'use strict';

const app = document.getElementById('app');
let sessionToken = '';
let lastSnapshot = null;
let selectedView = '';
let refreshing = false;
let setupDirty = false;
let savingSetup = false;

function actionText(actions) {
  return (actions || []).map(action => action.name === 'freeze' ? 'Freeze' : `${action.name === 'remove_time' ? '−' : '+'}${Math.round(action.seconds / 60 * 10) / 10} min`).join(' · ') || 'No time change';
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

function hashToken(name) {
  try {
    const value = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    return String(value?.[name] || '');
  } catch (_) {
    return '';
  }
}

function render(data) {
  const lock = data.lock || {};
  const config = data.session?.config || {};
  const readiness = data.readiness || {};
  const steam = readiness.steam || {};
  const analyses = Array.isArray(data.analyses) ? data.analyses : [];
  const needsAuth = data.auth?.required !== false && data.auth?.signedIn !== true;
  const connected = readiness.matchHistoryConnected === true;
  const ready = Boolean(lock.id) && connected && readiness.resolverOnline && readiness.automationEnabled;
  const statusLabel = needsAuth ? 'Sign in required' : !connected ? 'Connect Steam' : ready ? 'Ready for matches' : 'Automation pending';
  const steamCodes = 'https://steamcommunity.com/my/gcpd/730?tab=authcodes';
  const openSections = new Set(Array.from(app.querySelectorAll('details[open][id]'), el => el.id));
  const external = (url, label) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`;
  const steamSignIn = `/auth/steam?returnTo=${encodeURIComponent(location.origin + location.pathname)}`;
  app.innerHTML = `
    <div class="hero-row">
      <div class="lock-heading"><h2>${escapeHtml(lock.title || 'Chaster-Strike')}</h2><span class="badge ${ready ? 'ready' : 'attention'}"><span class="status-dot"></span>${statusLabel}</span></div>
      ${data.selfLock ? '<label class="session-role">Self-Lock <select class="role-picker" id="roleView" aria-label="Self-lock perspective" title="View only; does not change permissions"><option value="wearer">Wearer</option><option value="keyholder">Holder</option></select></label>' : `<span class="session-role">${data.role === 'keyholder' ? 'Holder' : data.role === 'wearer' ? 'Wearer' : 'Viewer'}</span>`}
    </div>
    <p class="session-summary">${escapeHtml(config.preset || 'balanced')} · ${config.manualApproval ? 'Manual review' : 'Automatic'} · ${Number(readiness.queuedMatches) || 0} queued${steam.idSuffix ? ' · Steam ····' + escapeHtml(steam.idSuffix) : ''}</p>
    ${data.role === 'wearer' && needsAuth ? `<div class="auth-gate">
      <strong>Sign in to connect match history</strong>
      <p>Use Steam directly, or sign in through Omerta Chat. Your Chaster lock stays separate from the Omerta account.</p>
      <div class="actions"><a class="button" href="${steamSignIn}" target="_blank" rel="noopener noreferrer">Sign in with Steam ↗</a><a class="button secondary" href="https://omerta.chat/" target="_blank" rel="noopener noreferrer">Open Omerta Chat ↗</a></div>
      <p class="field-help">After signing in, return here and press Refresh.</p>
    </div>` : data.role === 'wearer' ? `<details class="connection-section" id="connectionSection" ${!connected || readiness.connectionError || openSections.has('connectionSection') ? 'open' : ''}>
      <summary>${connected ? 'Steam connected · Edit codes' : 'Connect your matches'}</summary>
      <form class="match-setup" id="matchSetup">
        <div class="setup-fields ${readiness.steamId ? 'known-steam' : ''}">
          ${readiness.steamId ? `<input id="steamId" name="steamId" type="hidden" value="${escapeHtml(readiness.steamId)}" readonly>` : `<div class="code-field"><div class="field-heading"><label for="steamId">SteamID64</label>${external('https://store.steampowered.com/account/', 'Find ID')}</div><input id="steamId" name="steamId" type="text" inputmode="numeric" pattern="7656119[0-9]{10}" minlength="17" maxlength="17" placeholder="Your 17-digit Steam ID" required></div>`}
          <div class="code-field"><div class="field-heading"><label for="gameAuthCode">Authentication code</label>${external(steamCodes, 'Get / generate')}</div><input id="gameAuthCode" name="gameAuthCode" type="password" autocomplete="off" spellcheck="false" maxlength="64" placeholder="Paste authentication code" required></div>
          <div class="code-field"><div class="field-heading"><label for="latestShareCode">Match share code</label>${external(steamCodes, 'Get latest')}</div><input id="latestShareCode" name="latestShareCode" type="text" autocomplete="off" spellcheck="false" maxlength="180" placeholder="CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx" required></div>
        </div>
        <div class="actions"><button class="button" id="saveMatchSetup" type="submit">${connected ? 'Save codes' : 'Connect'}</button><span class="field-help">No Omerta account needed.</span></div>
      </form>
    </details><p class="setup-result${readiness.connectionError ? ' error' : ''}" id="setupResult" role="status">${escapeHtml(readiness.connectionError || '')}</p>` : '<p class="holder-note">Steam setup is managed by the wearer.</p>'}
    <div class="secondary-sections">
      <details class="compact-details" id="activitySection" ${openSections.has('activitySection') ? 'open' : ''}><summary>Activity${analyses.length ? ' · ' + analyses.length : ''}</summary>
        <div class="history">${analyses.length ? analyses.map(item => `<article><div><strong>${escapeHtml(item.mapName || 'CS2 match')}</strong><span class="activity-change">${escapeHtml(actionText(item.appliedActions?.length ? item.appliedActions : item.plannedActions))}${item.appliedActions?.length ? ' applied' : ' planned'}</span></div><span class="activity-status">${escapeHtml(item.actionStatus || 'pending')}</span></article>`).join('') : '<p>No processed matches yet.</p>'}</div>
      </details>
      <details class="compact-details" id="helpSection" ${openSections.has('helpSection') ? 'open' : ''}><summary>Help & status</summary><div class="help-content">
        <p>On Steam’s code page, generate an authentication code if needed, then copy it and your most recent match token here. No match token? Finish a Premier or Competitive match and check again.</p>
        <p>Use codes from the same Steam account. Never enter your Steam password. Codes are stored encrypted.</p>
        <p>Only matches started after this extension was added can count. Manual review currently uses the Omerta console.</p>
        <p>${readiness.resolverOnline ? 'Resolver online.' : 'Automatic matching is pending server setup.'} ${readiness.automationEnabled ? 'Worker enabled.' : 'Automatic worker is pending server setup.'}</p>
        ${external('https://omerta.chat/?chaster-strike', 'Open Match Console')}
      </div></details>
      <button class="text-button" id="refreshSession" type="button">Refresh</button>
    </div>
    <p class="refresh-state" id="refreshState" role="status"></p>`;
  const picker = document.getElementById('roleView');
  if (picker) {
    picker.value = selectedView || 'wearer';
    picker.onchange = () => { selectedView = picker.value; };
  }
  document.getElementById('refreshSession').onclick = refresh;
  const setupForm = document.getElementById('matchSetup');
  if (setupForm) {
    setupForm.oninput = () => { setupDirty = true; };
    setupForm.onsubmit = saveMatchSetup;
  }
}

async function saveMatchSetup(event) {
  event.preventDefault();
  if (savingSetup || refreshing) return;
  savingSetup = true;
  const form = event.currentTarget;
  const button = document.getElementById('saveMatchSetup');
  const status = document.getElementById('setupResult');
  button.disabled = true;
  status.classList.remove('error');
  status.textContent = 'Checking your codes with Steam…';
  try {
    const fields = new FormData(form);
    const response = await fetch('/api/chasterstrike/extension/steam-connection', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mainToken: sessionToken, steamId: fields.get('steamId'), gameAuthCode: fields.get('gameAuthCode'), latestShareCode: fields.get('latestShareCode') })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Could not connect match history. Please try again.');
    form.elements.gameAuthCode.value = '';
    form.elements.latestShareCode.value = '';
    setupDirty = false;
    savingSetup = false;
    await refresh();
    const updatedStatus = document.getElementById('setupResult');
    if (updatedStatus) updatedStatus.textContent = 'Steam connected. Codes saved.';
    const connectionSection = document.getElementById('connectionSection');
    if (connectionSection) connectionSection.open = false;
  } catch (error) {
    status.classList.add('error');
    status.textContent = error.message;
  } finally {
    savingSetup = false;
    if (button.isConnected) button.disabled = false;
  }
}

async function refresh() {
  if (refreshing || savingSetup || !sessionToken) return;
  refreshing = true;
  const button = document.getElementById('refreshSession');
  if (button) button.disabled = true;
  try {
    const response = await fetch('/api/chasterstrike/extension/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mainToken: sessionToken })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || 'This extension session could not be loaded.'), { status: response.status });
    lastSnapshot = data;
    if (!setupDirty) render(data);
  } catch (error) {
    const needsNewToken = error.status === 401 || error.status === 403;
    if (lastSnapshot) {
      const status = document.getElementById('refreshState');
      if (status) status.textContent = needsNewToken
        ? 'This session needs authorization. Reopen Chaster-Strike from your lock.'
        : 'Could not refresh. Showing the last snapshot. Please try Refresh again.';
      return;
    }
    app.innerHTML = `<div class="loading"><div><h2>Session unavailable</h2><p class="error">${escapeHtml(error.message)}</p><p>${needsNewToken ? 'Close this panel and open Chaster-Strike from the lock again for a fresh token.' : 'The status page could not load. This does not mean your lock has ended. Please try again.'}</p>${needsNewToken ? '' : '<button class="button secondary" id="refreshSession" type="button">Try again</button>'}</div></div>`;
    const retryButton = document.getElementById('refreshSession');
    if (retryButton) retryButton.onclick = refresh;
  } finally {
    refreshing = false;
    if (button?.isConnected) button.disabled = false;
  }
}

function start() {
  sessionToken = hashToken('mainToken');
  history.replaceState(null, '', location.pathname);
  if (!sessionToken) {
    app.innerHTML = '<div class="loading"><div><h2>Open this page inside Chaster</h2><p>Open Chaster-Strike from your active lock to securely load its status.</p></div></div>';
    return;
  }
  refresh();
  setInterval(() => { if (!document.hidden && !setupDirty && !savingSetup) refresh(); }, 45000);
}

start();
