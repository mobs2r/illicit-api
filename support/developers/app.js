'use strict';

const GLYPH = { skull: '☠', dice: '⚄', eye: '◉', moon: '☾', key: '⌘', card: '♠', '': '•' };
const PERMISSIONS = [
  ['read_messages', 'read messages'],
  ['send_messages', 'send'],
  ['edit_own', 'edit own'],
  ['delete_own', 'delete own'],
  ['add_reactions', 'react'],
  ['manage_messages', 'manage messages'],
  ['mention', 'mention'],
  ['use_commands', 'slash commands']
];
const previewParams = new URLSearchParams(location.search);
const preview = previewParams.has('preview');
const adminPreview = previewParams.get('admin') === '1';
const state = { bots: [], selected: null };

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
function status(text) {
  document.getElementById('status').textContent = text || '';
}
async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || 'GET',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'The desk refused.');
  return payload;
}
function showOnce(text) {
  const box = document.getElementById('once');
  box.hidden = false;
  box.textContent = text;
}
function showToken(token) {
  showOnce(`Copy this token. It will not be shown again.\n${token}`);
}
function showSecret(secret) {
  showOnce(`Copy this webhook secret. It will not be shown again.\n${secret}`);
}
function acting(bot) {
  return bot?.mine === false;
}
function reasonValue() {
  return String(document.getElementById('overrideReason')?.value || '').trim();
}
function withReason(body = {}) {
  const reason = reasonValue();
  if (reason) body.reason = reason;
  return body;
}
function needReason(bot) {
  if (!acting(bot)) return true;
  if (reasonValue()) return true;
  status('Say why this override is needed.');
  return false;
}
function roomPeek(bot) {
  const name = bot?.displayName || 'night clerk';
  const slug = bot?.slug || 'night-clerk';
  document.getElementById('roomPeek').innerHTML = `<div class="room-head">#back-room</div>
    <div class="chat-line"><div class="chat-message-heading"><span class="chat-name">guest-04</span><span class="chat-time">01:12</span></div><div class="chat-body">who is on the door</div></div>
    <div class="chat-line"><div class="chat-message-heading"><span class="chat-name">${escapeHtml(name)}</span><span class="chat-bot-badge" title="Bot account">BOT</span><span class="chat-time">01:12</span></div><div class="chat-body">the door stays shut until the room says otherwise</div></div>
    <div class="chat-line"><div class="chat-message-heading"><span class="chat-name">guest-04</span><span class="chat-time">01:13</span></div><div class="chat-body">/roll 2d6</div></div>
    <div class="chat-line"><div class="chat-message-heading"><span class="chat-name">${escapeHtml(name)}</span><span class="chat-bot-badge">BOT</span><span class="chat-time">01:13</span></div><div class="chat-body">@${escapeHtml(slug)} rolled 9 (4, 5) on 2d6</div></div>`;
}
function renderList() {
  document.getElementById('list').innerHTML = state.bots.map(bot => `<article class="card">
    <div class="glyph" aria-hidden="true">${GLYPH[bot.avatarGlyph] || '•'}</div>
    <div>
      <strong>${escapeHtml(bot.displayName)}</strong> <span class="bot-tag">BOT</span>
      <div class="muted">@${escapeHtml(bot.slug)} · ${escapeHtml(bot.visibility)} · ${escapeHtml(bot.template || 'no template')}</div>
      <div>${escapeHtml(bot.description || '')}</div>
      <div class="muted">token ${escapeHtml(bot.tokenPrefix || 'revoked')} · key ····${escapeHtml(bot.keyLast4 || 'none')}</div>
      ${(bot.adminActions || []).length ? '<div class="muted">admin action</div>' : ''}
      <button class="btn ghost" type="button" data-open="${escapeHtml(bot.id)}">Open</button>
    </div>
  </article>`).join('');
}
function renderDetail(bot) {
  const root = document.getElementById('detail');
  root.hidden = false;
  const checks = PERMISSIONS.map(([key, label]) => `<label><input type="checkbox" name="perm" value="${key}" ${key === 'read_messages' || key === 'send_messages' ? 'checked' : ''}> ${label}</label>`).join('');
  const note = (bot.adminActions || [])[0];
  const staff = acting(bot);
  root.innerHTML = `<h2>${escapeHtml(bot.displayName)} <span class="bot-tag">BOT</span></h2>
    ${note ? `<p class="muted" id="adminNote">admin action · ${escapeHtml(note.action)}</p>` : ''}
    ${staff ? '<label>Reason <input id="overrideReason" name="reason" maxlength="200" required placeholder="why this override is needed"></label>' : ''}
    <form id="meta" class="row">
      <label>Visibility
        <select name="visibility"><option value="private" ${bot.visibility !== 'public' ? 'selected' : ''}>private</option><option value="public" ${bot.visibility === 'public' ? 'selected' : ''}>public</option></select>
      </label>
      <label>Note <input name="description" maxlength="400" value="${escapeHtml(bot.description || '')}"></label>
      <button class="btn" type="submit">Save</button>
      <button class="btn ghost" type="button" id="rotate">Regenerate token</button>
      <button class="btn danger" type="button" id="revoke">Revoke token</button>
      <button class="btn ghost" type="button" id="power">${bot.enabled === false ? 'Enable' : 'Disable'}</button>
    </form>
    <h2>Invite</h2>
    <form id="invite">
      <div class="checks">${checks}</div>
      <button class="btn" type="submit">Cut an invite</button>
    </form>
    <p id="inviteLink" class="muted"></p>
    <h2>Webhook</h2>
    <p class="muted" id="hookState">${bot.webhookUrl ? `${escapeHtml(bot.webhookUrl)}${bot.webhookEnabled ? '' : ' · paused until you confirm'}` : 'No webhook yet.'}</p>
    <form id="hook" class="row">
      <label>URL <input name="url" type="url" placeholder="https://example.com/hooks/night" required></label>
      <button class="btn" type="submit">Save webhook</button>
      <button class="btn ghost" type="button" id="hookClear">Clear</button>
      <button class="btn ghost" type="button" id="hookConfirm" ${bot.webhookUrl && bot.webhookEnabled !== true ? '' : 'hidden'}>Confirm</button>
    </form>
    <p class="muted">The bot token cannot set this. Rotating or revoking the token pauses delivery until you confirm. The full URL stays on the desk, masked.</p>
    <h2>No-code</h2>
    <form id="template" class="row">
      <label>Template
        <select name="template">
          <option value="">none</option>
          ${['assistant', 'automod', 'welcome', 'polls', 'reminders', 'dice'].map(name => `<option ${bot.template === name ? 'selected' : ''}>${name}</option>`).join('')}
        </select>
      </label>
      <label>Config <input name="config" placeholder="terms, or welcome text"></label>
      <button class="btn" type="submit">Arm template</button>
    </form>
    <h2>Your model key</h2>
    <form id="ai" class="row">
      <label>Provider
        <select name="provider">
          ${['openai', 'anthropic', 'xai', 'deepseek', 'gemini', 'openrouter', 'compatible'].map(name => `<option ${bot.aiProvider === name ? 'selected' : ''}>${name}</option>`).join('')}
        </select>
      </label>
      <div class="muted">DeepSeek models get no messages from people in the EU, EEA, or UK, or from anyone whose region we cannot confirm.</div>
      <label>Key <input name="apiKey" type="password" autocomplete="off" placeholder="${bot.keyLast4 ? 'saved ····' + escapeHtml(bot.keyLast4) : 'shown once, stored sealed'}"></label>
      <label>Base URL <input name="baseUrl" placeholder="https://example.test/v1" value="${escapeHtml(bot.aiBaseUrl || '')}"></label>
      <label>Model <input name="model" value="${escapeHtml(bot.aiModel || '')}"></label>
      <label>System <textarea name="systemPrompt">${escapeHtml(bot.systemPrompt || '')}</textarea></label>
      <label>Temperature <input name="temperature" type="number" min="0" max="2" step="0.1" value="${Number(bot.temperature ?? 0.7)}"></label>
      <label>Max tokens <input name="maxTokens" type="number" min="1" max="1000" value="${Number(bot.maxTokens || 300)}"></label>
      <label>Daily messages <input name="dailyMessages" type="number" min="0" max="5000" value="${Number(bot.dailyMessages ?? 100)}"></label>
      <label>Daily cents <input name="dailySpendCents" type="number" min="0" max="100000" value="${Number(bot.dailySpendCents ?? 100)}"></label>
      <button class="btn" type="submit">Seal key</button>
      <button class="btn ghost" type="button" id="clearKey">Clear key</button>
      <button class="btn ghost" type="button" id="test" ${staff ? 'hidden' : ''}>Test</button>
    </form>
    <p class="muted">Platform keys stay off unless an administrator sets the flag. The desk never sends the key back.</p>`;
  root.querySelector('#meta').onsubmit = async event => {
    event.preventDefault();
    const data = new FormData(event.target);
    if (!needReason(bot)) return;
    if (preview) {
      bot.visibility = data.get('visibility');
      bot.description = data.get('description');
      renderList();
      status('Saved on this desk.');
      return;
    }
    if (!needReason(bot)) return;
    const saved = await api(`/api/developers/bots/${bot.id}`, { method: 'PATCH', body: withReason({ visibility: data.get('visibility'), description: data.get('description') }) });
    Object.assign(bot, saved.bot);
    renderList();
    status('Saved.');
  };
  root.querySelector('#rotate').onclick = async () => {
    if (!needReason(bot)) return;
    if (preview) {
      bot.webhookEnabled = false;
      showToken('omb_preview_token_shown_once_only_not_a_real_secret');
      renderDetail(bot);
      return;
    }
    const issued = await api(`/api/developers/bots/${bot.id}/token`, { method: 'POST', body: withReason() });
    bot.tokenPrefix = issued.tokenPrefix;
    bot.webhookEnabled = false;
    showToken(issued.token);
    renderList();
    renderDetail(bot);
  };
  root.querySelector('#revoke').onclick = async () => {
    if (!needReason(bot)) return;
    if (!preview) await api(`/api/developers/bots/${bot.id}/revoke`, { method: 'POST', body: withReason() });
    bot.tokenPrefix = null;
    bot.webhookEnabled = false;
    status('Token revoked. The webhook stays paused until you confirm it.');
    renderList();
    renderDetail(bot);
  };
  root.querySelector('#power').onclick = async () => {
    if (!needReason(bot)) return;
    const enabled = bot.enabled === false;
    if (!preview) await api(`/api/developers/bots/${bot.id}/enabled`, { method: 'POST', body: withReason({ enabled }) });
    bot.enabled = enabled;
    status(enabled ? 'Bot enabled.' : 'Bot disabled.');
    renderDetail(bot);
  };
  root.querySelector('#hook').onsubmit = async event => {
    event.preventDefault();
    const url = new FormData(event.target).get('url');
    if (!needReason(bot)) return;
    if (preview) {
      bot.webhookUrl = 'https://example.com/…ight';
      bot.webhookEnabled = true;
      showSecret('whsec_preview_shown_once');
      renderDetail(bot);
      return;
    }
    const saved = await api(`/api/developers/bots/${bot.id}/webhook`, { method: 'PUT', body: withReason({ url }) });
    bot.webhookUrl = saved.url;
    bot.webhookEnabled = true;
    showSecret(saved.secret);
    renderDetail(bot);
  };
  root.querySelector('#hookClear').onclick = async () => {
    if (!needReason(bot)) return;
    if (!preview) await api(`/api/developers/bots/${bot.id}/webhook`, { method: 'DELETE', body: withReason() });
    bot.webhookUrl = '';
    bot.webhookEnabled = false;
    status('Webhook cleared.');
    renderDetail(bot);
  };
  root.querySelector('#hookConfirm').onclick = async () => {
    if (!needReason(bot)) return;
    if (!preview) {
      const saved = await api(`/api/developers/bots/${bot.id}/webhook/confirm`, { method: 'POST', body: withReason() });
      bot.webhookUrl = saved.url || bot.webhookUrl;
    }
    bot.webhookEnabled = true;
    status('Webhook confirmed.');
    renderDetail(bot);
  };
  root.querySelector('#invite').onsubmit = async event => {
    event.preventDefault();
    const permissions = [...event.target.querySelectorAll('input:checked')].map(input => input.value);
    if (!needReason(bot)) return;
    if (preview) {
      document.getElementById('inviteLink').textContent = `/developers/invite/omi_preview_${permissions.join('_')}`;
      return;
    }
    const invite = await api(`/api/developers/bots/${bot.id}/invites`, { method: 'POST', body: withReason({ permissions }) });
    document.getElementById('inviteLink').textContent = invite.url;
  };
  root.querySelector('#template').onsubmit = async event => {
    event.preventDefault();
    const data = new FormData(event.target);
    const template = data.get('template') || null;
    const config = template === 'automod' ? { terms: data.get('config') } : { text: data.get('config') };
    if (!needReason(bot)) return;
    if (!preview) await api(`/api/developers/bots/${bot.id}/template`, { method: 'PUT', body: withReason({ template, config }) });
    bot.template = template;
    renderList();
    status(template ? `${template} armed.` : 'Template cleared.');
  };
  root.querySelector('#ai').onsubmit = async event => {
    event.preventDefault();
    const data = new FormData(event.target);
    const body = {
      provider: data.get('provider'),
      apiKey: data.get('apiKey') || undefined,
      baseUrl: data.get('baseUrl') || undefined,
      model: data.get('model') || undefined,
      systemPrompt: data.get('systemPrompt'),
      temperature: Number(data.get('temperature')),
      maxTokens: Number(data.get('maxTokens')),
      dailyMessages: Number(data.get('dailyMessages')),
      dailySpendCents: Number(data.get('dailySpendCents'))
    };
    if (!needReason(bot)) return;
    if (preview) {
      bot.keyLast4 = '9f3k';
      bot.aiProvider = body.provider;
      status('Key sealed. Last 4: 9f3k');
      renderList();
      renderDetail(bot);
      return;
    }
    if (!needReason(bot)) return;
    const saved = await api(`/api/developers/bots/${bot.id}/ai`, { method: 'PUT', body: withReason(body) });
    bot.keyLast4 = saved.last4;
    bot.aiProvider = saved.provider;
    bot.aiModel = saved.model;
    status(`Key sealed. Last 4: ${saved.last4}`);
    renderList();
  };
  root.querySelector('#clearKey').onclick = async () => {
    if (!needReason(bot)) return;
    if (!preview) await api(`/api/developers/bots/${bot.id}/ai`, { method: 'DELETE', body: withReason() });
    bot.keyLast4 = null;
    bot.aiProvider = null;
    status('Stored key cleared.');
    renderList();
    renderDetail(bot);
  };
  const testButton = root.querySelector('#test');
  if (testButton) testButton.onclick = async () => {
    if (acting(bot)) return;
    if (preview) return status('Model said: the door is shut.');
    const result = await api(`/api/developers/bots/${bot.id}/ai/test`, { method: 'POST', body: { prompt: 'Say ready in one line.' } });
    status(result.reply);
  };
}
document.getElementById('list').onclick = event => {
  const id = event.target?.dataset?.open;
  if (!id) return;
  const bot = state.bots.find(item => item.id === id);
  if (!bot) return;
  state.selected = bot;
  roomPeek(bot);
  renderDetail(bot);
};
document.getElementById('create').onsubmit = async event => {
  event.preventDefault();
  const data = new FormData(event.target);
  const body = {
    slug: data.get('slug'),
    displayName: data.get('displayName'),
    description: data.get('description'),
    avatarGlyph: data.get('avatarGlyph')
  };
  try {
    if (preview) {
      const bot = { id: 'preview-bot', ...body, visibility: 'private', enabled: true, template: 'dice', tokenPrefix: 'omb_preview', keyLast4: null, aiProvider: null };
      state.bots = [bot];
      showToken('omb_preview_token_shown_once_only_not_a_real_secret');
      renderList();
      roomPeek(bot);
      renderDetail(bot);
      return;
    }
    const created = await api('/api/developers/bots', { method: 'POST', body });
    state.bots.push(created.bot);
    showToken(created.token);
    renderList();
    roomPeek(created.bot);
    renderDetail(created.bot);
  } catch (error) {
    status(error.message);
  }
};
async function boot() {
  document.body.dataset.ready = '0';
  if (preview) {
    document.getElementById('gate').hidden = true;
    document.getElementById('app').hidden = false;
    const bot = {
      id: 'preview-bot',
      slug: 'night-clerk',
      displayName: 'night clerk',
      description: 'watches the door. does not know anyone real.',
      avatarGlyph: 'skull',
      visibility: 'private',
      template: 'dice',
      tokenPrefix: 'omb_preview',
      keyLast4: '9f3k',
      aiProvider: 'xai',
      aiModel: 'grok-2-latest',
      temperature: 0.4,
      maxTokens: 200,
      dailyMessages: 100,
      dailySpendCents: 100,
      systemPrompt: 'You are the night clerk. Short answers. No names.',
      webhookUrl: 'https://example.com/…ight',
      webhookEnabled: false,
      enabled: true,
      mine: !adminPreview,
      adminActions: adminPreview ? [] : [{ action: 'token_revoke', at: '2026-10-18T03:00:00Z' }]
    };
    state.bots = [bot];
    renderList();
    roomPeek(bot);
    renderDetail(bot);
    document.body.dataset.ready = '1';
    return;
  }
  try {
    const payload = await api('/api/developers/bots');
    state.bots = payload.bots || [];
    document.getElementById('gate').hidden = true;
    document.getElementById('app').hidden = false;
    renderList();
    if (state.bots[0]) {
      roomPeek(state.bots[0]);
      renderDetail(state.bots[0]);
    }
  } catch {
    document.getElementById('gate').hidden = false;
  }
  document.body.dataset.ready = '1';
}
boot();
