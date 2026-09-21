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
  const analyses = Array.isArray(data.analyses) ? data.analyses : [];
  app.innerHTML = `
    <span class="badge">● ${escapeHtml(lock.status || 'session ready')}</span>
    <div>
      <h2>${escapeHtml(lock.title || 'Active Chaster lock')}</h2>
      <p>Verified Counter-Strike 2 match results can produce transparent time changes under this lock's Chaster-Strike rules.</p>
    </div>
    <div class="grid">
      <div class="metric"><small>Viewing as</small><strong>${escapeHtml(data.role || 'viewer')}</strong></div>
      <div class="metric"><small>Rules</small><strong>${escapeHtml(config.preset || 'balanced')}</strong></div>
      <div class="metric"><small>Competitive only</small><strong>${config.officialOnly === false ? 'No' : 'Yes'}</strong></div>
      <div class="metric"><small>Clutch freeze</small><strong>${config.clutchFreeze === true ? 'Enabled' : 'Disabled'}</strong></div>
      <div class="metric"><small>Application</small><strong>${config.manualApproval === true ? 'Manual review' : 'Automatic'}</strong></div>
    </div>
    <div>
      <h2>Recent judgements</h2>
      <div class="history">${analyses.length ? analyses.map(item => `
        <article><div><strong>${escapeHtml(item.playerName || 'CS2 player')}</strong><br><span>${escapeHtml(item.mapName || 'Map unavailable')}</span></div><span>${escapeHtml(item.actionStatus || 'pending')}</span></article>
      `).join('') : '<p>No verified match has been attached to this lock yet.</p>'}</div>
    </div>
    <div class="actions"><a class="button" href="/chaster-strike" target="_blank" rel="noopener">Open match console ↗</a></div>`;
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
