'use strict';

const app = document.getElementById('app');
let sessionToken = '';
let lastSnapshot = null;
let selectedView = '';
let refreshing = false;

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
    { ok: steam.linked === true, label: steam.linked ? `Steam linked${steam.username ? ` as ${steam.username}` : ''}${steam.idSuffix ? ` ····${steam.idSuffix}` : ''}` : 'Open Omerta to check Steam and refresh Chaster locks' },
    { ok: readiness.matchHistoryConnected === true, label: readiness.matchHistoryConnected ? 'Steam match history connected' : 'Connect CS2 match history in the console' },
    { ok: readiness.resolverConfigured === true, label: readiness.resolverConfigured ? 'Demo resolver configured' : 'Demo resolver needs server setup' },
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
    <div class="section-copy history-section">
      <span class="eyebrow">RECENT ACTIVITY</span>
      <h2>Recent judgements</h2>
      <div class="history">${analyses.length ? analyses.map(item => `
        <article><div><strong>${escapeHtml(item.mapName || 'CS2 match')}</strong><br><span>${escapeHtml(item.playerName || 'CS2 player')}</span><span class="activity-change">${escapeHtml(actionText(item.appliedActions?.length ? item.appliedActions : item.plannedActions))}${item.appliedActions?.length ? ' applied' : ' planned'}</span><span>${escapeHtml(item.appliedAt || item.analyzedAt ? new Date(item.appliedAt || item.analyzedAt).toLocaleString() : '')}</span></div><span class="activity-status">${escapeHtml(item.actionStatus || 'pending')}</span></article>
      `).join('') : '<p>No processed CS2 matches for this lock yet. Changes made by other extensions or in Chaster will not appear as match results here.</p>'}</div>
    </div>
    <div class="actions"><a class="button" href="https://omerta.chat/?chaster-strike" target="_blank" rel="noopener">Open Match Console <span aria-hidden="true">↗</span></a><button class="button secondary" id="refreshSession" type="button">Refresh</button></div>
    <p class="refresh-state" id="refreshState">Updated ${escapeHtml(new Date().toLocaleTimeString())}${readiness.lastRunAt ? ' · Worker last ran ' + escapeHtml(new Date(readiness.lastRunAt).toLocaleTimeString()) : ''}. This view refreshes while open.</p>
    <details class="setup-help"><summary>Connect your matches</summary><ol><li>Open the Omerta Match Console. Sign in to the same account linked to Steam and Chaster, then enable your verified 18+ session if prompted.</li><li>Get your Game Authentication Code and a recent match sharing code from <a href="https://steamcommunity.com/my/gcpd/730?tab=accountmain" target="_blank" rel="noopener">Steam's CS2 personal data page</a>. Add both under Steam match history. Steam login alone does not enable match discovery.</li><li>Play a new match after this extension starts. Once Valve publishes its demo, the worker can fetch and analyze it. Automatic application follows your saved contract; manual review keeps results pending.</li></ol><p>Resolver and worker setup are server-owner tasks, not extra tokens each player needs to create. A configured resolver is not a live health check.</p></details>`;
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
}

async function refresh() {
  if (refreshing || !sessionToken) return;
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
    render(data);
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
  setInterval(() => { if (!document.hidden) refresh(); }, 45000);
}

start();
