(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const saved = key => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
  const save = (key, value) => { try { localStorage.setItem(key, value); return true; } catch { return false; } };
  const random = length => Array.from(crypto.getRandomValues(new Uint8Array(length)), x => x.toString(16).padStart(2, '0')).join('');
  let guest = saved('illicit_support_guest');
  if (!/^[A-Za-z0-9_-]{43}$/.test(guest)) {
    guest = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (!save('illicit_support_guest', guest)) $('notice').textContent = 'Browser storage is blocked. Keep this tab open to retain access to guest tickets, or sign in.';
  }
  let token = saved('illicit_support_guest_mode') === '1' ? '' : saved('crabcoin_token');
  let session = { signedIn: false, staff: false }, scope = 'mine', selected = null, lastMessage = '0', seen = new Set();
  let tickets = [], next = null, listSignature = '', emotes = [], polling = false, failureDelay = 5000, olderLoaded = false;
  let loginPopup = null, loginNonce = '', pendingCreate = null, pendingReply = null;
  const notice = message => { $('notice').textContent = message || ''; };
  async function request(path, { method = 'GET', body, auth = token } = {}) {
    const response = await fetch(path, { method, credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(15000),
      headers: { 'X-Support-Guest': guest, ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(result.error || 'Could not reach support. Please retry.'), { status: response.status });
    return result;
  }
  const query = extra => new URLSearchParams({ scope, ...extra }).toString();
  function node(tag, text, className) { const el = document.createElement(tag); if (text) el.textContent = text; if (className) el.className = className; return el; }
  function safeImage(emote) {
    try { const url = new URL(emote.iconUrl || emote.icon_url); return url.protocol === 'https:' ? url.href : null; } catch { return null; }
  }
  function renderBody(parent, body, available) {
    const known = new Map((Array.isArray(available) ? available : []).map(e => [e.name || String(e.code || '').replace(/^:|:$/g, ''), e]));
    for (const part of String(body).split(/(:[A-Za-z0-9_+\-]{1,80}:)/g)) {
      const emote = known.get(part.slice(1, -1)), source = emote && safeImage(emote);
      if (part.startsWith(':') && part.endsWith(':') && source) {
        const img = node('img'); img.src = source; img.alt = part; img.title = part; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => img.replaceWith(document.createTextNode(part)), { once: true }); parent.append(img);
      } else parent.append(document.createTextNode(part));
    }
  }
  function renderTickets() {
    const signature = JSON.stringify([scope, selected, tickets, next]);
    if (signature === listSignature) return;
    listSignature = signature; $('tickets').replaceChildren();
    if (!tickets.length) $('tickets').append(node('p', scope === 'staff' ? 'No tickets in this queue.' : 'Your conversations appear here.', 'privacy'));
    for (const ticket of tickets) {
      const button = node('button', ticket.subject); button.type = 'button'; button.setAttribute('aria-pressed', String(selected === ticket.id));
      button.append(node('small', `${ticket.status} · ${ticket.name}${ticket.linked ? ' · account' : ' · guest'}`));
      button.addEventListener('click', () => openTicket(ticket.id).catch(error => notice(error.message))); $('tickets').append(button);
    }
    $('more-tickets').hidden = !next;
  }
  async function loadTickets(older = false) {
    const activeScope = scope;
    const data = await request(`/api/support/tickets?${query({ status: scope === 'staff' ? $('status-filter').value : '', ...(older && next ? next : {}) })}`);
    if (activeScope !== scope) return;
    if (older) { olderLoaded = true; tickets = [...tickets, ...data.tickets.filter(t => !tickets.some(old => old.id === t.id))]; next = data.next; }
    else if (olderLoaded) tickets = [...data.tickets, ...tickets.filter(t => !data.tickets.some(fresh => fresh.id === t.id))];
    else { tickets = data.tickets; next = data.next; }
    renderTickets();
  }
  function renderMeta(ticket) {
    $('thread-title').textContent = ticket.subject;
    $('ticket-meta').textContent = `${ticket.status} · ${ticket.name} · ${ticket.linked ? 'Omerta account' : 'Guest'}${ticket.assignedTo ? ` · ${ticket.assignedTo}` : ''}`;
    $('close-ticket').textContent = ticket.status === 'closed' ? 'Reopen ticket' : 'Close ticket';
    $('close-ticket').dataset.status = ticket.status === 'closed' ? 'open' : 'closed';
    $('assign').hidden = scope !== 'staff';
    $('reply').hidden = ticket.status === 'closed';
    if (ticket.status === 'closed') { $('emotes').hidden = true; $('emotes-toggle').setAttribute('aria-expanded', 'false'); }
  }
  async function loadMessages() {
    const ticketId = selected, activeScope = scope;
    if (!ticketId) return;
    let more = true, rounds = 0;
    while (more && rounds++ < 5) {
      const data = await request(`/api/support/tickets/${ticketId}?${query({ after: lastMessage })}`);
      if (selected !== ticketId || activeScope !== scope) return;
      renderMeta(data.ticket);
      const log = $('messages'), atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
      for (const message of data.messages) {
        if (seen.has(message.id)) continue;
        seen.add(message.id); lastMessage = message.id;
        const card = node('article', '', `message ${message.sender_kind}`);
        const date = new Date(message.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        card.append(node('span', `${message.sender_kind === 'staff' ? 'Illicit support · ' : ''}${message.name} · ${date}`, 'byline'));
        const p = node('p'); renderBody(p, message.body, message.emotes); card.append(p); log.append(card);
      }
      if (atBottom) log.scrollTop = log.scrollHeight;
      more = data.more;
    }
  }
  async function openTicket(ticketId) {
    selected = ticketId; lastMessage = '0'; seen = new Set(); pendingReply = null;
    $('messages').replaceChildren(); $('reply-body').value = ''; $('create-ticket').hidden = true; $('thread').hidden = false; renderTickets();
    await loadMessages();
  }
  function newTicket() {
    selected = null; pendingCreate = null; $('create-ticket').hidden = false; $('thread').hidden = true; renderTickets();
  }
  async function refreshSession(auth = token) {
    const verified = await request('/api/support/session', { auth });
    token = auth; session = verified;
    $('identity').textContent = verified.signedIn ? verified.name : 'Guest'; $('signin').hidden = verified.signedIn;
    $('signout').hidden = !verified.signedIn; $('staff-inbox').hidden = !verified.staff;
    $('guest-name-label').hidden = verified.signedIn; $('emotes-toggle').hidden = !verified.signedIn;
    if (!verified.staff && scope === 'staff') scope = 'mine';
    if (verified.signedIn) {
      await request('/api/support/link', { method: 'POST', body: {} });
      request('/api/chat/emotes').then(data => { emotes = data.emotes || []; }).catch(() => { emotes = []; });
    } else emotes = [];
  }
  function renderEmotes() {
    const filter = $('emote-search').value.toLowerCase(); $('emote-list').replaceChildren();
    for (const emote of emotes.filter(e => String(e.name || e.code || '').toLowerCase().includes(filter)).slice(0, 120)) {
      const name = emote.name || String(emote.code || '').replace(/^:|:$/g, ''), source = safeImage(emote);
      if (!source || !/^[A-Za-z0-9_+\-]{1,80}$/.test(name)) continue;
      const button = node('button', '', 'emote-button'); button.type = 'button'; button.title = `:${name}:`; button.setAttribute('aria-label', `Insert ${name}`);
      const img = node('img'); img.src = source; img.alt = `:${name}:`; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; button.append(img);
      button.addEventListener('click', () => { const field = selected ? $('reply-body') : $('first-message'); field.setRangeText(`:${name}: `, field.selectionStart, field.selectionEnd, 'end'); field.focus(); });
      $('emote-list').append(button);
    }
    if (!$('emote-list').childElementCount) $('emote-list').append(node('p', 'No matching emotes.', 'privacy'));
  }
  async function action(button, work) {
    button.disabled = true; notice('');
    try { await work(); } catch (error) { notice(error.message); } finally { button.disabled = false; }
  }
  $('create-ticket').addEventListener('submit', event => {
    event.preventDefault(); const button = event.submitter;
    action(button, async () => {
      const content = { subject: $('subject').value.trim(), body: $('first-message').value.trim(), name: $('guest-name').value.trim() || 'Guest' };
      const signature = JSON.stringify(content);
      if (!pendingCreate || pendingCreate.signature !== signature) pendingCreate = { id: crypto.randomUUID(), signature };
      const result = await request('/api/support/tickets', { method: 'POST', body: { ...content, id: pendingCreate.id } });
      pendingCreate = null; $('subject').value = ''; $('first-message').value = ''; await loadTickets(); await openTicket(result.id);
    });
  });
  $('reply').addEventListener('submit', event => {
    event.preventDefault(); const button = event.submitter;
    action(button, async () => {
      const body = $('reply-body').value.trim(), ticketId = selected;
      if (!pendingReply || pendingReply.body !== body || pendingReply.ticketId !== ticketId) pendingReply = { body, ticketId, nonce: crypto.randomUUID() };
      await request(`/api/support/tickets/${ticketId}/messages`, { method: 'POST', body: { body, nonce: pendingReply.nonce, scope } });
      if (selected === ticketId) { $('reply-body').value = ''; pendingReply = null; await loadMessages(); }
      await loadTickets();
    });
  });
  $('new-ticket').addEventListener('click', newTicket);
  for (const [buttonId, nextScope] of [['my-tickets', 'mine'], ['staff-inbox', 'staff']]) $(buttonId).addEventListener('click', () => {
    scope = nextScope; selected = null; tickets = []; next = null; olderLoaded = false; newTicket();
    $('my-tickets').setAttribute('aria-pressed', String(scope === 'mine')); $('staff-inbox').setAttribute('aria-pressed', String(scope === 'staff')); $('queue-filter').hidden = scope !== 'staff';
    loadTickets().catch(error => notice(error.message));
  });
  $('status-filter').addEventListener('change', () => { olderLoaded = false; next = null; loadTickets().catch(error => notice(error.message)); });
  $('more-tickets').addEventListener('click', event => action(event.currentTarget, () => loadTickets(true)));
  $('close-ticket').addEventListener('click', event => action(event.currentTarget, async () => {
    await request(`/api/support/tickets/${selected}`, { method: 'PATCH', body: { scope, status: $('close-ticket').dataset.status } }); await loadMessages(); await loadTickets();
  }));
  $('assign').addEventListener('click', event => action(event.currentTarget, async () => {
    await request(`/api/support/tickets/${selected}`, { method: 'PATCH', body: { scope, assign: true } }); await loadMessages(); await loadTickets();
  }));
  $('emotes-toggle').addEventListener('click', () => { $('emotes').hidden = !$('emotes').hidden; $('emotes-toggle').setAttribute('aria-expanded', String(!$('emotes').hidden)); renderEmotes(); });
  $('emote-search').addEventListener('input', renderEmotes);
  $('signin').addEventListener('click', () => {
    loginNonce = random(16);
    loginPopup = window.open(`/?settings=connections&supportLogin=${loginNonce}`, 'illicit-support-signin', 'popup,width=1000,height=780');
    if (!loginPopup) notice('Allow the Omerta sign-in popup for this page, then try again.');
  });
  window.addEventListener('message', async event => {
    if (event.origin !== location.origin || event.source !== loginPopup || !loginNonce || event.data?.type !== 'omerta-support-auth' || event.data.nonce !== loginNonce || typeof event.data.token !== 'string') return;
    const received = event.data.token; loginNonce = ''; loginPopup = null;
    try {
      await refreshSession(received); save('crabcoin_token', received); save('illicit_support_guest_mode', '0');
      newTicket(); await loadTickets(); notice('Signed in. Your guest tickets are now linked to your account.');
    } catch (error) { notice(error.message); }
  });
  $('signout').addEventListener('click', async () => {
    save('illicit_support_guest_mode', '1'); token = ''; scope = 'mine'; selected = null; tickets = []; next = null; olderLoaded = false;
    $('my-tickets').setAttribute('aria-pressed', 'true'); $('staff-inbox').setAttribute('aria-pressed', 'false'); $('queue-filter').hidden = true;
    try { await refreshSession(''); newTicket(); await loadTickets(); notice('Guest session selected. Account tickets stay with your Omerta account.'); } catch (error) { notice(error.message); }
  });
  async function poll() {
    if (!document.hidden && !polling) {
      polling = true;
      try { await loadMessages(); await loadTickets(); failureDelay = 5000; }
      catch (error) { notice(error.message); failureDelay = Math.min(60000, failureDelay * 2); }
      finally { polling = false; }
    }
    window.setTimeout(poll, failureDelay);
  }
  (async () => {
    try {
      if (!token && saved('illicit_support_guest_mode') !== '1') {
        try { const response = await fetch('/api/auth/session-token', { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(8000) }); const data = await response.json(); if (response.ok && data.token) token = data.token; } catch {}
      }
      try { await refreshSession(); } catch (error) { if (error.status !== 401) throw error; token = ''; await refreshSession(''); notice('Your account session expired. Sign in again, or continue as a guest.'); }
      await loadTickets();
    } catch (error) { notice(error.message); }
    poll();
  })();
})();
