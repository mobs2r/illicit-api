'use strict';
(() => {
  const $ = selector => document.querySelector(selector);
  const state = { me: null, tab: 'messages', user: null, messages: [], messageCursor: null, reportCursor: null, auditCursor: null, live: null, product: null };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const when = value => value ? new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const until = value => value ? `until ${when(value)}` : 'permanent';
  const channelName = row => row.channel === '*' ? 'all chat' : row.channel?.startsWith('room_')
    ? `${row.room_provider || 'room'}${row.room_owner_name ? ': ' + row.room_owner_name : ''}` : `#${row.channel}`;
  const actionLabel = { hide: 'hid a message from', restore: 'restored a message from', ban: 'banned', timeout: 'muted', unban: 'lifted a restriction on' };

  function token() {
    try { return localStorage.getItem('crabcoin_token') || ''; } catch { return ''; }
  }

  async function api(path, body) {
    const headers = { Accept: 'application/json' };
    const bearer = token();
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
    return data;
  }

  let toastTimer;
  function toast(message, error = false) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.toggle('error', error);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  async function act(button, work, done) {
    if (button) button.disabled = true;
    try {
      const result = await work();
      if (done) toast(done);
      return result;
    } catch (error) {
      toast(error.message, true);
      return null;
    } finally { if (button) button.disabled = false; }
  }

  // ---- boot ---------------------------------------------------------------
  async function boot() {
    try {
      state.me = await api('/api/admin/chat/me');
    } catch (error) {
      $('#gate').hidden = false;
      $('#gateTitle').textContent = error.status === 401 ? 'Sign in first' : 'Staff only';
      $('#gateText').textContent = error.status === 401
        ? `Sign in to ${$('.brand').textContent.includes('Atlantis') ? 'Atlantis' : 'Omerta'} in this browser, then come back to this page.`
        : error.message;
      return;
    }
    const { role, adult } = state.me;
    $('#who').innerHTML = `${role.admin ? '<span class="tag admin">admin</span>' : '<span class="tag mod">moderator</span>'}
      ${role.canModerate ? '<span class="tag">hide</span>' : ''}${role.canBan ? '<span class="tag">mute/ban</span>' : ''}
      ${adult ? '<span class="tag">18+</span>' : ''}`;
    document.querySelectorAll('[data-admin-only]').forEach(el => { el.hidden = !role.admin; });
    if (!adult) document.querySelectorAll('[data-adult-only]').forEach(el => el.remove());
    state.product = state.me.product || { name: 'Omerta', place: false };
    document.title = `${state.product.name} moderation`;
    $('[data-tab="place"]').hidden = !state.product.place;
    $('#app').hidden = false;
    bind();
    refreshStats();
    loadMessages();
    setLive(true);
  }

  async function refreshStats() {
    const stats = await api('/api/admin/chat/overview').catch(() => null);
    if (!stats) return;
    $('#stats').innerHTML = [
      ['messages_24h', 'messages, 24h'], ['hidden_24h', 'hidden, 24h'], ['open_reports', 'open reports'], ['active_restrictions', 'active mutes & bans']
    ].map(([key, label]) => `<div class="stat"><b>${esc(stats[key])}</b><span>${label}</span></div>`).join('');
    $('#reportCount').textContent = stats.open_reports || '';
  }

  // ---- messages -----------------------------------------------------------
  function messageQuery(before) {
    const form = new FormData($('#messageFilters'));
    const params = new URLSearchParams();
    for (const key of ['channel', 'status', 'q']) if (form.get(key)) params.set(key, form.get(key));
    if (state.user) params.set('user', state.user.steamId);
    if (before) params.set('before', before);
    return `/api/admin/chat/messages?${params}`;
  }

  function messageRow(row) {
    const hidden = row.moderation_status === 'hidden';
    const role = state.me.role;
    return `<li class="msg${hidden ? ' is-hidden' : ''}" data-id="${esc(row.id)}">
      <div class="meta">${esc(when(row.created_at))}<br><span class="tag">${esc(channelName(row))}</span></div>
      <div class="line">
        <button class="name" data-user="${esc(row.steam_id)}" data-name="${esc(row.username)}">${esc(row.username || row.steam_id || 'deleted user')}</button>
        ${row.is_admin ? '<span class="tag admin">admin</span>' : ''}${hidden ? '<span class="tag hidden">hidden</span>' : ''}
        <div class="body">${esc(row.body)}${row.edited_at ? ' <span class="muted">(edited)</span>' : ''}</div>
        ${row.gif_url ? `<img class="gif" src="${esc(row.gif_url)}" alt="GIF" loading="lazy" referrerpolicy="no-referrer">` : ''}
        ${hidden ? `<div class="reason">Hidden${row.moderated_by_name ? ' by ' + esc(row.moderated_by_name) : ''} · ${esc(row.moderation_reason || 'no reason')}</div>` : ''}
      </div>
      <div class="actions">
        ${role.canModerate ? (hidden ? '<button class="btn small ghost" data-restore>Restore</button>' : '<button class="btn small" data-hide>Delete</button>') : ''}
        ${role.canBan && row.steam_id ? `<button class="btn small danger" data-restrict data-channel="${esc(row.channel)}">Mute</button>` : ''}
      </div>
    </li>`;
  }

  function renderMessages() {
    $('#feed').innerHTML = state.messages.length ? state.messages.map(messageRow).join('') : '<li class="empty">No messages match.</li>';
    $('#moreMessages').hidden = !state.messageCursor;
  }

  async function loadMessages({ append = false, quiet = false } = {}) {
    try {
      const data = await api(messageQuery(append ? state.messageCursor : null));
      state.messages = append ? state.messages.concat(data.messages) : data.messages;
      state.messageCursor = data.nextCursor;
      renderMessages();
    } catch (error) { if (!quiet) toast(error.message, true); }
  }

  // Poll only the newest page so a scrolled/expanded feed is not thrown away.
  async function pollMessages() {
    if (document.hidden || state.tab !== 'messages') return;
    try {
      const data = await api(messageQuery(null));
      const known = new Map(state.messages.map(row => [String(row.id), row]));
      const fresh = data.messages.filter(row => !known.has(String(row.id)));
      const changed = data.messages.some(row => known.has(String(row.id)) && known.get(String(row.id)).moderation_status !== row.moderation_status);
      if (!fresh.length && !changed) return;
      const byId = new Map(data.messages.map(row => [String(row.id), row]));
      state.messages = fresh.concat(state.messages.map(row => byId.get(String(row.id)) || row));
      renderMessages();
    } catch { /* keep the last good feed on transient errors */ }
  }

  function setLive(on) {
    clearInterval(state.live);
    state.live = on ? setInterval(() => { pollMessages(); }, 5000) : null;
  }

  function filterUser(user) {
    state.user = user;
    const chip = $('#userFilter');
    chip.hidden = !user;
    chip.textContent = user ? `${user.name || user.steamId} ✕` : '';
    selectTab('messages');
    loadMessages();
  }

  // ---- restrictions -------------------------------------------------------
  function openRestrict(user, channel) {
    const dialog = $('#restrictDialog');
    $('#restrictName').textContent = user.name || user.steamId;
    const scopes = [];
    if (channel && channel !== '*') scopes.push([channel, `This channel (${channel.startsWith('room_') ? 'stream room' : '#' + channel})`]);
    for (const name of state.product.place ? ['general'] : ['general', 'trade']) if (name !== channel) scopes.push([name, `#${name}`]);
    if (state.me.adult && channel !== 'nsfw') scopes.push(['nsfw', '#nsfw']);
    if (state.me.role.admin) scopes.unshift(['*', 'All chat (site-wide)']);
    $('#restrictScope').innerHTML = scopes.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join('');
    $('#restrictForm').reset();
    $('#restrictScope').value = channel && scopes.some(([value]) => value === channel) ? channel : scopes[0][0];
    dialog.onclose = async () => {
      if (dialog.returnValue !== 'ok') return;
      const form = new FormData($('#restrictForm'));
      const length = form.get('length');
      const scope = form.get('scope');
      const ok = await act(null, () => api('/api/admin/chat/restrictions', {
        steamId: user.steamId, channel: scope === '*' ? 'general' : scope, global: scope === '*',
        permanent: length === 'ban', minutes: length === 'ban' ? undefined : Number(length), reason: form.get('reason')
      }), `${length === 'ban' ? 'Banned' : 'Muted'} ${user.name || user.steamId}`);
      if (ok) { refreshStats(); if (state.tab === 'restrictions') loadRestrictions(); if (state.user?.steamId === user.steamId || !$('#drawer').hidden) openUser(user.steamId); }
    };
    dialog.showModal();
  }

  function restrictionCard(row, compact = false) {
    return `<li class="card"><div class="row">
      ${compact ? '' : `<button class="name" data-user="${esc(row.account_id)}" data-name="${esc(row.username)}">${esc(row.username || row.account_id)}</button>`}
      <span class="tag${row.global ? ' global' : ''}">${esc(channelName(row))}</span>
      <span class="muted grow">${esc(until(row.expires_at))}${row.banned_by_name ? ' · by ' + esc(row.banned_by_name) : ''}</span>
      ${state.me.role.canBan ? `<button class="btn small ghost" data-unrestrict data-account="${esc(row.account_id)}" data-channel="${esc(row.channel)}" data-global="${row.global}">Lift</button>` : ''}
      </div>${row.reason ? `<div class="muted">${esc(row.reason)}</div>` : ''}</li>`;
  }

  async function loadRestrictions() {
    const data = await act(null, () => api('/api/admin/chat/restrictions'));
    if (!data) return;
    $('#restrictions').innerHTML = data.restrictions.length ? data.restrictions.map(row => restrictionCard(row)).join('') : '<li class="empty">Nobody is muted or banned.</li>';
  }

  // ---- reports ------------------------------------------------------------
  async function loadReports(append = false) {
    const params = new URLSearchParams({ status: $('#reportStatus').value });
    if (append && state.reportCursor) params.set('before', state.reportCursor);
    const data = await act(null, () => api(`/api/chat/reports?${params}`));
    if (!data) return;
    state.reportCursor = data.nextCursor;
    const html = data.reports.map(row => `<li class="card" data-report="${esc(row.id)}">
      <div class="row"><span class="tag">${esc(row.category)}</span>
        <button class="name" data-user="${esc(row.target_id)}" data-name="${esc(row.target_name)}">${esc(row.target_name || row.target_id)}</button>
        <span class="tag">${esc(channelName(row))}</span><span class="muted grow">${esc(when(row.created_at))}</span></div>
      <div>${esc(row.details)}</div>
      ${row.evidence ? `<blockquote>${esc(row.evidence)}</blockquote>` : ''}
      <div class="row">
        ${row.message_id && state.me.role.canModerate ? `<button class="btn small" data-hide-report-message="${esc(row.message_id)}">Delete message</button>` : ''}
        ${state.me.role.canBan ? `<button class="btn small danger" data-restrict data-user-id="${esc(row.target_id)}" data-name="${esc(row.target_name)}" data-channel="${esc(row.channel)}">Mute</button>` : ''}
        <span class="grow"></span>
        ${['reviewing', 'resolved', 'dismissed'].filter(status => status !== row.status).map(status => `<button class="btn small ghost" data-review="${status}">${status === 'reviewing' ? 'Mark reviewing' : status === 'resolved' ? 'Resolve' : 'Dismiss'}</button>`).join('')}
      </div></li>`).join('');
    if (append) $('#reports').insertAdjacentHTML('beforeend', html);
    else $('#reports').innerHTML = html || '<li class="empty">No reports here.</li>';
    $('#moreReports').hidden = !state.reportCursor;
  }

  // ---- users --------------------------------------------------------------
  async function openUser(steamId) {
    const data = await act(null, () => api(`/api/admin/chat/users/${encodeURIComponent(steamId)}`));
    if (!data) return;
    const { user, stats, restrictions, reports } = data;
    const drawer = $('#drawer');
    const role = state.me.role;
    const self = user.steam_id === state.me.steamId;
    drawer.innerHTML = `<h2><span>${user.avatar ? `<img class="avatar" src="${esc(user.avatar)}" alt="">` : ''} ${esc(user.username || user.steam_id)}</span><button class="btn small ghost" data-close>Close</button></h2>
      <div class="row">${user.is_admin ? '<span class="tag admin">admin</span>' : ''}${user.can_moderate || user.can_ban ? '<span class="tag mod">moderator</span>' : ''}${user.banned_at ? '<span class="tag global">account suspended</span>' : ''}</div>
      <dl><dt>Account</dt><dd>${esc(user.steam_id)}</dd><dt>Joined</dt><dd>${esc(when(user.created_at))}</dd>
        <dt>Messages</dt><dd>${esc(stats.messages_24h)} today · ${esc(stats.messages_7d)} this week</dd><dt>Hidden</dt><dd>${esc(stats.hidden_total)} total</dd></dl>
      <div class="row">
        <button class="btn small ghost" data-filter-user>View messages</button>
        ${role.canBan && !self ? '<button class="btn small danger" data-restrict data-channel="general">Mute / ban</button>' : ''}
        ${role.canModerate && !self && state.product.place ? `<select id="placeHours" aria-label="Place cleanup window"><option value="24" selected>last 24h</option><option value="168">last 7 days</option><option value="720">last 30 days</option></select><button class="btn small" data-clear-place>Remove Place art</button>` : ''}
        ${role.canModerate && !self ? `<select id="purgeHours" aria-label="Purge window"><option value="1">last hour</option><option value="24" selected>last 24h</option><option value="168">last 7 days</option></select><button class="btn small" data-purge>Delete recent</button>` : ''}
      </div>
      <h3>Active mutes &amp; bans</h3>
      <ol class="cards">${restrictions.length ? restrictions.map(row => restrictionCard({ ...row, account_id: user.steam_id }, true)).join('') : '<li class="muted">None</li>'}</ol>
      <h3>Reports against</h3>
      <ol class="cards">${reports.length ? reports.map(row => `<li class="card"><div class="row"><span class="tag">${esc(row.category)}</span><span class="tag">${esc(row.status)}</span><span class="muted">${esc(when(row.created_at))}</span></div><div>${esc(row.details)}</div></li>`).join('') : '<li class="muted">None</li>'}</ol>`;
    drawer.dataset.user = user.steam_id;
    drawer.dataset.name = user.username || '';
    drawer.hidden = false;
  }

  async function searchUsers(q) {
    const data = await act(null, () => api(`/api/admin/chat/users?q=${encodeURIComponent(q)}`));
    if (!data) return;
    $('#users').innerHTML = data.users.length ? data.users.map(row => `<li class="card"><div class="row">
      <button class="name grow" data-user="${esc(row.steam_id)}" data-name="${esc(row.username)}">${esc(row.username || row.steam_id)}</button>
      ${row.is_admin ? '<span class="tag admin">admin</span>' : ''}${row.can_moderate || row.can_ban ? '<span class="tag mod">moderator</span>' : ''}
      <span class="muted">${esc(row.steam_id)}</span></div></li>`).join('') : '<li class="empty">No players found.</li>';
  }

  // ---- audit + terms ------------------------------------------------------
  async function loadAudit(append = false) {
    const data = await act(null, () => api(`/api/admin/chat/audit${append && state.auditCursor ? '?before=' + state.auditCursor : ''}`));
    if (!data) return;
    state.auditCursor = data.nextCursor;
    const html = data.entries.map(row => `<li class="card"><div class="row">
      <span class="muted">${esc(when(row.created_at))}</span>
      <b>${esc(row.actor_name || 'someone')}</b> ${esc(actionLabel[row.action] || row.action)}
      <button class="name" data-user="${esc(row.target_account_id)}" data-name="${esc(row.target_name)}">${esc(row.target_name || row.target_account_id || 'deleted user')}</button>
      <span class="tag">${esc(channelName(row))}</span></div>${row.reason ? `<div class="muted">${esc(row.reason)}</div>` : ''}</li>`).join('');
    if (append) $('#audit').insertAdjacentHTML('beforeend', html);
    else $('#audit').innerHTML = html || '<li class="empty">No moderation actions yet.</li>';
    $('#moreAudit').hidden = !state.auditCursor;
  }

  function renderTerms(terms) {
    $('#terms').innerHTML = terms.length ? terms.map(row => `<li class="card"><div class="row">
      <b class="grow">${esc(row.term)}</b><span class="tag">${esc(row.category)}</span>
      <label class="toggle"><input type="checkbox" data-term-toggle="${esc(row.term)}" data-category="${esc(row.category)}" ${row.enabled ? 'checked' : ''}> on</label>
      <button class="btn small ghost" data-term-delete="${esc(row.term)}">Remove</button></div></li>`).join('') : '<li class="empty">No blocked terms.</li>';
  }

  async function loadTerms() {
    const data = await act(null, () => api('/api/admin/chat/terms'));
    if (data) renderTerms(data.terms);
  }

  // ---- place --------------------------------------------------------------
  const placeAction = { clear_region: 'cleared an area', clear_player: 'removed Place art by' };
  async function loadPlaceAudit() {
    const data = await act(null, () => api('/api/admin/place/audit'));
    if (!data) return;
    $('#placeAudit').innerHTML = data.entries.length ? data.entries.map(row => `<li class="card"><div class="row">
      <span class="muted">${esc(when(row.created_at))}</span>
      <b>${esc(row.actor_name || 'someone')}</b> ${esc(placeAction[row.action] || row.action)}
      ${row.target_account_id ? `<button class="name" data-user="${esc(row.target_account_id)}" data-name="${esc(row.target_name)}">${esc(row.target_name || row.target_account_id)}</button>` : `<span class="tag">${esc(row.x0)},${esc(row.y0)} → ${esc(row.x1)},${esc(row.y1)}</span>`}
      <span class="muted">${esc(row.pixels)} px</span></div>${row.reason ? `<div class="muted">${esc(row.reason)}</div>` : ''}</li>`).join('') : '<li class="empty">No Place cleanups yet.</li>';
  }

  async function inspectPixel(x, y) {
    const data = await act(null, () => api(`/api/admin/place/pixel?x=${encodeURIComponent(x)}&y=${encodeURIComponent(y)}`));
    if (!data) return;
    const pixel = data.pixel;
    $('#placePixel').innerHTML = !pixel ? `<p class="muted">Pixel ${esc(x)},${esc(y)} is empty.</p>`
      : `<div class="card"><div class="row"><span class="swatch" data-color="${esc(pixel.color)}"></span><span class="tag">${esc(data.x)},${esc(data.y)}</span>
        ${pixel.steam_id ? `<button class="name" data-user="${esc(pixel.steam_id)}" data-name="${esc(pixel.username)}">${esc(pixel.username || pixel.steam_id)}</button>` : '<span class="muted">unknown artist</span>'}
        <span class="muted grow">${esc(when(pixel.placed_at || pixel.updated_at))}</span></div></div>`;
    // Inline style attributes are blocked by the panel's CSP; set the swatch color through the CSSOM.
    const swatch = $('#placePixel .swatch');
    if (swatch) swatch.style.background = /^#[0-9a-f]{6}$/i.test(swatch.dataset.color) ? swatch.dataset.color : 'transparent';
  }

  // ---- wiring -------------------------------------------------------------
  function selectTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tabs button').forEach(btn => btn.setAttribute('aria-selected', String(btn.dataset.tab === tab)));
    document.querySelectorAll('[data-panel]').forEach(panel => { panel.hidden = panel.dataset.panel !== tab; });
    if (tab === 'reports') loadReports();
    if (tab === 'restrictions') loadRestrictions();
    if (tab === 'audit') loadAudit();
    if (tab === 'terms') loadTerms();
    if (tab === 'place') loadPlaceAudit();
  }

  function bind() {
    document.querySelectorAll('.tabs button').forEach(btn => btn.addEventListener('click', () => selectTab(btn.dataset.tab)));
    let searchTimer;
    $('#messageFilters').addEventListener('input', event => {
      if (event.target.id === 'live') return setLive(event.target.checked);
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadMessages(), event.target.name === 'q' ? 300 : 0);
    });
    $('#messageFilters').addEventListener('submit', event => event.preventDefault());
    $('#userFilter').addEventListener('click', () => filterUser(null));
    $('#moreMessages').addEventListener('click', () => loadMessages({ append: true }));
    $('#reportStatus').addEventListener('change', () => loadReports());
    $('#moreReports').addEventListener('click', () => loadReports(true));
    $('#moreAudit').addEventListener('click', () => loadAudit(true));
    $('#userSearch').addEventListener('submit', event => { event.preventDefault(); searchUsers(new FormData(event.target).get('q')); });
    $('#placeInspect').addEventListener('submit', event => {
      event.preventDefault();
      const form = new FormData(event.target);
      inspectPixel(form.get('x'), form.get('y'));
    });
    $('#placeRegion').addEventListener('submit', async event => {
      event.preventDefault();
      const form = Object.fromEntries(new FormData(event.target));
      const box = { x0: Number(form.x0), y0: Number(form.y0), x1: Number(form.x1), y1: Number(form.y1) };
      const preview = await act(null, () => api(`/api/admin/place/region?${new URLSearchParams(box)}`));
      if (!preview) return;
      if (!preview.pixels) return toast('That area is already empty.');
      if (!confirm(`Clear ${preview.pixels} pixel${preview.pixels === 1 ? '' : 's'} by ${preview.artists} artist${preview.artists === 1 ? '' : 's'}?`)) return;
      const data = await act(event.submitter, () => api('/api/admin/place/region/clear', { ...box, reason: form.reason }));
      if (data) { toast(`Cleared ${data.cleared} pixel${data.cleared === 1 ? '' : 's'}`); loadPlaceAudit(); }
    });
    $('#termForm').addEventListener('submit', async event => {
      event.preventDefault();
      const form = new FormData(event.target);
      const data = await act(event.submitter, () => api('/api/admin/chat/terms', { term: form.get('term'), category: form.get('category') }), 'Term added');
      if (data) { renderTerms(data.terms); event.target.reset(); }
    });

    document.addEventListener('click', async event => {
      const target = event.target.closest('button, input');
      if (!target) return;
      const item = target.closest('[data-id]');
      const drawer = target.closest('#drawer');
      if (target.dataset.user) return openUser(target.dataset.user);
      if (target.dataset.close !== undefined) { $('#drawer').hidden = true; return; }
      if (target.dataset.filterUser !== undefined) { $('#drawer').hidden = true; return filterUser({ steamId: drawer.dataset.user, name: drawer.dataset.name }); }
      if (target.dataset.hide !== undefined && item) {
        const reason = prompt('Reason for deleting this message?', 'chat rules') ?? null;
        if (reason === null) return;
        if (await act(target, () => api(`/api/admin/chat/messages/${item.dataset.id}/hide`, { reason }), 'Message deleted')) { loadMessages(); refreshStats(); }
        return;
      }
      if (target.dataset.restore !== undefined && item) {
        if (await act(target, () => api(`/api/admin/chat/messages/${item.dataset.id}/restore`, {}), 'Message restored')) loadMessages();
        return;
      }
      if (target.dataset.hideReportMessage) {
        if (await act(target, () => api(`/api/admin/chat/messages/${target.dataset.hideReportMessage}/hide`, { reason: 'reported' }), 'Message deleted')) refreshStats();
        return;
      }
      if (target.dataset.restrict !== undefined) {
        const source = item?.querySelector('[data-user]');
        const user = target.dataset.userId ? { steamId: target.dataset.userId, name: target.dataset.name }
          : drawer ? { steamId: drawer.dataset.user, name: drawer.dataset.name }
          : { steamId: source.dataset.user, name: source.dataset.name };
        return openRestrict(user, target.dataset.channel);
      }
      if (target.dataset.unrestrict !== undefined) {
        const global = target.dataset.global === 'true';
        if (await act(target, () => api('/api/admin/chat/restrictions/remove', { steamId: target.dataset.account, channel: global ? 'general' : target.dataset.channel, global }), 'Restriction lifted')) {
          refreshStats();
          if (drawer) openUser(drawer.dataset.user); else loadRestrictions();
        }
        return;
      }
      if (target.dataset.purge !== undefined) {
        const hours = Number($('#purgeHours').value);
        if (!confirm(`Delete every public message from ${drawer.dataset.name || drawer.dataset.user} in the ${hours === 1 ? 'last hour' : hours === 24 ? 'last 24 hours' : 'last 7 days'}?`)) return;
        const data = await act(target, () => api(`/api/admin/chat/users/${encodeURIComponent(drawer.dataset.user)}/purge`, { hours, reason: 'bulk cleanup' }));
        if (data) { toast(`Deleted ${data.hidden.length} message${data.hidden.length === 1 ? '' : 's'}`); openUser(drawer.dataset.user); loadMessages(); refreshStats(); }
        return;
      }
      if (target.dataset.clearPlace !== undefined) {
        const hours = Number($('#placeHours').value);
        if (!confirm(`Remove every visible Place pixel ${drawer.dataset.name || drawer.dataset.user} painted in the ${hours === 24 ? 'last 24 hours' : hours === 168 ? 'last 7 days' : 'last 30 days'}?`)) return;
        const data = await act(target, () => api(`/api/admin/place/users/${encodeURIComponent(drawer.dataset.user)}/clear`, { hours, reason: 'Place cleanup' }));
        if (data) { toast(`Removed ${data.cleared} pixel${data.cleared === 1 ? '' : 's'}`); if (state.tab === 'place') loadPlaceAudit(); }
        return;
      }
      if (target.dataset.review) {
        const id = target.closest('[data-report]').dataset.report;
        if (await act(target, () => api(`/api/chat/reports/${id}/review`, { status: target.dataset.review }), 'Report updated')) { loadReports(); refreshStats(); }
        return;
      }
      if (target.dataset.termDelete) {
        const data = await act(target, () => api('/api/admin/chat/terms/delete', { term: target.dataset.termDelete }), 'Term removed');
        if (data) renderTerms(data.terms);
        return;
      }
      if (target.dataset.termToggle) {
        const data = await act(target, () => api('/api/admin/chat/terms', { term: target.dataset.termToggle, category: target.dataset.category, enabled: target.checked }));
        if (data) renderTerms(data.terms);
      }
    });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') $('#drawer').hidden = true; });
  }

  boot();
})();
