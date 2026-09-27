'use strict';

const app = document.getElementById('app');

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
    { ok: steam.linked === true, label: steam.linked ? `Steam linked${steam.username ? ` as ${steam.username}` : ''}${steam.idSuffix ? ` ····${steam.idSuffix}` : ''}` : 'Link Steam on Omerta' },
    { ok: readiness.resolverConfigured === true, label: 'CS2 demo resolver online' },
    { ok: readiness.automationEnabled === true, label: 'Background automation online' }
  ];
  const readyCount = readySteps.filter(step => step.ok).length;
  const statusLabel = readyCount === readySteps.length ? 'Ready for verified matches' : `${readyCount}/${readySteps.length} checks ready`;
  app.innerHTML = `
    <div class="hero-row">
      <span class="badge ${readyCount === readySteps.length ? 'ready' : 'attention'}"><span class="status-dot"></span>${escapeHtml(statusLabel)}</span>
      <span class="session-role">${escapeHtml(data.role || 'viewer')} view</span>
    </div>
    <div class="section-copy">
      <span class="eyebrow">ACTIVE LOCK</span>
      <h2>${escapeHtml(lock.title || 'Active Chaster lock')}</h2>
      <p>Completed CS2 matches are resolved, verified, and judged against this lock's saved contract.</p>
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
        <article><div><strong>${escapeHtml(item.playerName || 'CS2 player')}</strong><br><span>${escapeHtml(item.mapName || 'Map unavailable')}</span></div><span class="activity-status">${escapeHtml(item.actionStatus || 'pending')}</span></article>
      `).join('') : '<p>No verified match has been attached to this lock yet.</p>'}</div>
    </div>
    <div class="actions"><a class="button" href="/chaster-strike" target="_blank" rel="noopener">Open Match Console <span aria-hidden="true">↗</span></a></div>`;
}

async function start() {
  const mainToken = hashToken('mainToken');
  history.replaceState(null, '', location.pathname);
  if (!mainToken) {
    app.innerHTML = '<div class="loading"><div><h2>Open this page inside Chaster</h2><p>Chaster supplies a short-lived session token when the extension is opened from an active lock.</p></div></div>';
    return;
  }
  try {
    const response = await fetch('/api/chasterstrike/extension/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mainToken })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'This extension session could not be loaded.');
    render(data);
  } catch (error) {
    app.innerHTML = `<div class="loading"><div><h2>Session unavailable</h2><p class="error">${escapeHtml(error.message)}</p><p>Close this panel and open Chaster-Strike from the lock again for a fresh token.</p></div></div>`;
  }
}

start();
