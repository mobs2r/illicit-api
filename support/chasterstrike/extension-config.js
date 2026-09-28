'use strict';

const form = document.getElementById('configForm');
const loading = document.getElementById('loading');
const officialOnly = document.getElementById('officialOnly');
const clutchFreeze = document.getElementById('clutchFreeze');
const manualApproval = document.getElementById('manualApproval');
const dailyReliefCapSeconds = document.getElementById('dailyReliefCapSeconds');
const saveState = document.getElementById('saveState');
let configurationToken = '';
let loadedConfiguration = {};

function hashToken(name) {
  try {
    const value = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    return String(value?.[name] || '');
  } catch (_) {
    return '';
  }
}

function chasterOrigin(value) {
  try {
    const origin = new URL(value).origin;
    return origin === 'https://chaster.app' || /^https:\/\/[^/]+\.chaster\.app$/.test(origin) ? origin : null;
  } catch (_) {
    return null;
  }
}

function tellParent(event, payload = {}) {
  // Chaster's documented handshake uses a wildcard target because the
  // developer, staging, and production shells use different first-party
  // origins. These messages contain capability/status only, never tokens or
  // configuration values. Incoming commands remain origin-checked below.
  window.parent.postMessage(JSON.stringify({ type: 'partner_configuration', event, payload }), '*');
}

function currentConfiguration() {
  return {
    ...loadedConfiguration,
    ...Object.fromEntries(['killCredit','deathTax','kickPenaltySeconds','coopBonusSeconds'].map(key=>[key,Number(document.getElementById(key).value)||0])),
    leaderboardEnabled: document.getElementById('leaderboardEnabled').checked,
    scoring: 'rank_v1',
    officialOnly: officialOnly.checked,
    clutchFreeze: clutchFreeze.checked,
    manualApproval: manualApproval.checked,
    dailyReliefCapSeconds: Number(dailyReliefCapSeconds.value) || 0
  };
}

async function save() {
  tellParent('save_loading');
  saveState.textContent = 'Saving…';
  try {
    const response = await fetch('/api/chasterstrike/extension/configuration', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ configurationToken, config: currentConfiguration() })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Configuration could not be saved.');
    saveState.textContent = 'Saved.';
    tellParent('save_success');
  } catch (error) {
    saveState.textContent = error.message;
    tellParent('save_failed');
  }
}

addEventListener('message', event => {
  if (!chasterOrigin(event.origin)) return;
  try {
    const message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
    if (message?.type === 'chaster' && message?.event === 'partner_configuration_save') save();
  } catch (_) {}
});

async function start() {
  configurationToken = hashToken('partnerConfigurationToken');
  history.replaceState(null, '', location.pathname);
  if (!configurationToken) {
    loading.innerHTML = '<div><h2>Open this page inside Chaster</h2><p>The configuration token is supplied by Chaster when editing a lock.</p></div>';
    return;
  }
  try {
    const response = await fetch('/api/chasterstrike/extension/configuration', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ configurationToken })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Configuration could not be loaded.');
    loadedConfiguration = data.config || {};
    for (const key of ['killCredit','deathTax','kickPenaltySeconds','coopBonusSeconds']) document.getElementById(key).value=Number(loadedConfiguration[key])||0;
    document.getElementById('leaderboardEnabled').checked=loadedConfiguration.leaderboardEnabled!==false;
    officialOnly.checked = data.config?.officialOnly !== false;
    clutchFreeze.checked = data.config?.clutchFreeze === true;
    manualApproval.checked = data.config?.manualApproval === true;
    dailyReliefCapSeconds.value = String([0, 900, 1800].includes(Number(data.config?.dailyReliefCapSeconds)) ? Number(data.config.dailyReliefCapSeconds) : 1800);
    document.getElementById('rankPolicyNotice').textContent=loadedConfiguration.scoring==='rank_v1'?'':'Saving enables rank-based penalties for future analyses. Existing results stay unchanged.';
    loading.hidden = true;
    form.hidden = false;
    tellParent('capabilities', { features: { save: true } });
  } catch (error) {
    loading.innerHTML = `<div><h2>Configuration unavailable</h2><p class="error"></p></div>`;
    loading.querySelector('.error').textContent = error.message;
  }
}

start();
