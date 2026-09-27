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
  const automatic = config.manualApproval !== true;
  const readySteps = [
    { ok: Boolean(lock.id), label: 'Extension lock active' },
    { ok: steam.linked === true, label: steam.linked ? `Steam account${steam.username ? ` · ${steam.username}` : ''}${steam.idSuffix ? ` ····${steam.idSuffix}` : ''}` : 'Add your Steam account below' },
    { ok: readiness.matchHistoryConnected === true, label: readiness.matchHistoryConnected ? 'Steam match history connected' : 'Connect CS2 match history below' },
    { ok: readiness.resolverOnline === true, label: readiness.resolverOnline ? 'Demo resolver online' : readiness.resolverConfigured ? 'Demo resolver waiting for server connection' : 'Demo resolver needs server setup' },
    { ok: readiness.automationEnabled === true, label: readiness.automationEnabled ? 'Background worker enabled' : 'Background worker needs server setup' }
  ];
  const readyCount = readySteps.filter(step => step.ok).length;
  const statusLabel = readyCount === readySteps.length ? 'Ready for verified matches' : `${readyCount}/${readySteps.length} checks ready`;
  app.innerHTML = `
    <div class="hero-row">
      <span class="badge ${readyCount === readySteps.length ? 'ready' : 'attention'}"><span class="status-dot"></span>${escapeHtml(statusLabel)}</span>
      ${data.selfLock ? '<label class="session-role">Self-Lock <select class="role-picker" id="roleView" aria-label="Self-lock perspective"><option value="wearer">Wearer view</option><option value="keyholder">Holder view</option></select></label>' : `<span class="session-role">${data.role === 'keyholder' ? 'Holder' : data.role === 'wearer' ? 'Wearer' : 'Viewer'}</span>`}
    </div>
    <div class="section-copy">
      <span class="eyebrow">ACTIVE LOCK</span>
      <h2>${escapeHtml(lock.title || 'Active Chaster lock')}</h2>
      <p>Your matches, your agreed rules. Only processed matches appear below; Chaster remains the source of truth for your lock.</p>
      ${data.selfLock ? '<p class="view-note" id="viewNote"></p>' : ''}
    </div>
    <div class="readiness">
      ${readySteps.map(step => `<div class="readiness-row ${step.ok ? 'complete' : ''}"><span class="check">${step.ok ? '✓' : '○'}</span><span>${escapeHtml(step.label)}</span></div>`).join('')}
    </div>
    <div class="grid compact">
      <div class="metric"><small>Contract</small><strong>${escapeHtml(config.preset || 'balanced')}</strong></div>
      <div class="metric"><small>Match scope</small><strong>${config.officialOnly === false ? 'All parsed' : 'Competitive'}</strong></div>
      <div class="metric"><small>Application</small><strong>${automatic ? 'Automatic' : 'Manual review'}</strong></div>
      <div class="metric"><small>Queue</small><strong>${Number(readiness.queuedMatches) || 0} match${Number(readiness.queuedMatches) === 1 ? '' : 'es'}</strong></div>
    </div>
    ${data.role === 'wearer' ? `<form class="match-setup" id="matchSetup">
      <div class="section-copy"><span class="eyebrow">YOUR STEAM MATCHES</span><h2>${readiness.matchHistoryConnected ? 'Update match access' : 'Connect match history'}</h2><p>No Omerta account needed. Enter your SteamID64 and the two codes from <a href="https://steamcommunity.com/my/gcpd/730?tab=accountmain" target="_blank" rel="noopener noreferrer">Steam’s CS2 personal data page ↗</a>. Steam issues the codes; you save them here.</p></div>
      <div class="setup-fields">
        <label for="steamId">SteamID64<input id="steamId" name="steamId" type="text" inputmode="numeric" pattern="7656119[0-9]{10}" minlength="17" maxlength="17" placeholder="7656119… (17 digits)" value="${escapeHtml(readiness.steamId || '')}" ${readiness.steamId ? 'readonly' : ''} required><span class="field-help">The 17-digit ID for the account whose matches you will play.</span></label>
        <label for="gameAuthCode">Game Authentication Code<input id="gameAuthCode" name="gameAuthCode" type="password" autocomplete="off" spellcheck="false" maxlength="64" placeholder="Paste your game authentication code" required><span class="field-help">Match-history access only. Never enter a Steam password or server resolver token.</span></label>
        <label for="latestShareCode">Recent match share code<input id="latestShareCode" name="latestShareCode" type="text" autocomplete="off" spellcheck="false" maxlength="180" placeholder="CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx" required><span class="field-help">A recent match from the same Steam account, used as the discovery starting point.</span></label>
      </div>
      <div class="actions"><button class="button" id="saveMatchSetup" type="submit">${readiness.matchHistoryConnected ? 'Verify & update codes' : 'Verify & connect'}</button></div>
      <p class="setup-result${readiness.connectionError ? ' error' : ''}" id="setupResult" role="status">${escapeHtml(readiness.connectionError || 'Codes are encrypted on the server and are never shown to your holder.')}</p>
    </form>` : '<p class="notice">The wearer connects their Steam match history from this page. Their private codes are never shown to holders.</p>'}
    <div class="section-copy history-section">
      <span class="eyebrow">RECENT ACTIVITY</span>
      <h2>Recent judgements</h2>
      <div class="history">${analyses.length ? analyses.map(item => `
        <article><div><strong>${escapeHtml(item.mapName || 'CS2 match')}</strong><br><span>${escapeHtml(item.playerName || 'CS2 player')}</span><span class="activity-change">${escapeHtml(actionText(item.appliedActions?.length ? item.appliedActions : item.plannedActions))}${item.appliedActions?.length ? ' applied' : ' planned'}</span><span>${escapeHtml(item.appliedAt || item.analyzedAt ? new Date(item.appliedAt || item.analyzedAt).toLocaleString() : '')}</span></div><span class="activity-status">${escapeHtml(item.actionStatus || 'pending')}</span></article>
      `).join('') : '<p>No processed CS2 matches for this lock yet. Changes made by other extensions or in Chaster will not appear as match results here.</p>'}</div>
    </div>
    <div class="actions"><a class="button" href="https://omerta.chat/?chaster-strike" target="_blank" rel="noopener">Open Match Console <span aria-hidden="true">↗</span></a><button class="button secondary" id="refreshSession" type="button">Refresh</button></div>
    <p class="refresh-state" id="refreshState">Updated ${escapeHtml(new Date().toLocaleTimeString())}${readiness.lastRunAt ? ' · Worker last ran ' + escapeHtml(new Date(readiness.lastRunAt).toLocaleTimeString()) : ''}. This view refreshes while open.</p>
    <details class="setup-help"><summary>How automatic matches work</summary><ol><li>Connect your match history using the form above. Your Chaster session identifies you; Omerta is optional.</li><li>Play a new match after this extension starts. Once Valve publishes its demo, the worker can fetch and analyze it.</li><li>Automatic application follows the extension’s saved rules. Manual review keeps results pending.</li></ol><p>Resolver and worker setup are server-owner tasks. The optional Omerta console requires an Omerta account; you do not need it for automatic matches.</p></details>`;
  const picker = document.getElementById('roleView');
  if (picker) {
    picker.value = selectedView || 'wearer';
    const updateView = () => {
      selectedView = picker.value;
      document.getElementById('viewNote').textContent = selectedView === 'keyholder'
        ? 'Holder perspective: review the contract and applied results. Edit rules through Chaster’s extension configuration; this switch does not grant additional permissions.'
        : 'Wearer perspective: follow your linked account, match readiness, and results.';
    };
    picker.onchange = updateView;
    updateView();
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
    if (updatedStatus) updatedStatus.textContent = result.message;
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
