(() => {
  'use strict';
  const $ = id => document.getElementById(`billing${id.charAt(0).toUpperCase()}${id.slice(1)}`);
  const state = { servers: [], orders: [], catalog: null, credential: '', authToken: '', apiBase: '', version: 0,
    serversLoaded: false, ordersLoaded: false, receiptAmount: '', receiptAddress: '', checkoutAttempt: null };
  const isCurrent = version => version === state.version && Boolean(state.authToken);

  function message(value, kind = '') {
    $('message').textContent = value;
    $('message').className = `billing-message ${kind}`;
  }

  async function request(path, options = {}) {
    const response = await fetch(`${state.apiBase}${path}`, {
      cache: 'no-store',
      credentials: 'include',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(state.authToken ? { Authorization: `Bearer ${state.authToken}` } : {}),
        ...options.headers
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  const date = value => value && Number.isFinite(new Date(value).getTime())
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—';
  const money = (cents, currency = 'USD') => new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(cents) / 100);
  const node = (tag, className, content) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content != null) element.textContent = String(content);
    return element;
  };

  function exactAmount(atomic, chain) {
    const decimals = { btc: 8, eth: 18, sol: 9 }[chain];
    if (!decimals || !/^\d+$/.test(String(atomic))) return '—';
    const padded = BigInt(atomic).toString().padStart(decimals + 1, '0');
    return `${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`;
  }

  function showCredential(value) {
    state.credential = value;
    $('credentialValue').textContent = value;
    $('credentialPanel').hidden = false;
    $('credentialPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function copyText(value, label, version = state.version) {
    if (!isCurrent(version) || !value) return;
    try {
      await navigator.clipboard.writeText(value);
      if (isCurrent(version)) message(label === 'Credential' ? 'Credential copied. Keep it private.' : `${label} copied.`, 'success');
    } catch {
      if (isCurrent(version)) message(`Could not copy ${label.toLowerCase()} automatically. Select the value on this page instead.`, 'error');
    }
  }

  function renderOverview() {
    $('activeCount').textContent = state.serversLoaded
      ? String(state.servers.filter(server => !server.revoked_at && server.pro_until && new Date(server.pro_until).getTime() > Date.now()).length) : '—';
    $('openQuoteCount').textContent = state.ordersLoaded
      ? String(state.orders.filter(order => order.status === 'pending' && new Date(order.expires_at).getTime() > Date.now()).length) : '—';
    $('lastUpdated').textContent = `Checked ${new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date())}`;
  }

  function renderServers() {
    const target = $('servers');
    target.replaceChildren();
    $('serverCount').textContent = String(state.servers.length);
    if (!state.servers.length) target.append(node('p', 'billing-muted', state.serversLoaded
      ? 'No servers registered yet. Register one to create a scoped connector credential.'
      : 'Server details are unavailable. Try Refresh status.'));
    state.servers.forEach(server => {
      const card = node('article', 'billing-card');
      const head = node('div', 'billing-card-head');
      const status = server.revoked_at ? 'Revoked' : server.pro_until ? 'Pro access' : 'No paid access';
      head.append(node('strong', '', server.display_name), node('span', `billing-tag ${server.revoked_at ? 'revoked' : server.pro_until ? 'active' : ''}`, status));
      card.append(head, node('p', '', server.revoked_at ? `Credential revoked ${date(server.revoked_at)}. This server cannot access capabilities.`
        : server.pro_until ? `Active until ${date(server.pro_until)}` : 'Standard connector access.'));
      card.append(node('p', 'billing-muted', `Server ID: ${server.id}`));
      if (!server.revoked_at) {
        const rotate = node('button', 'omerta-btn', 'Rotate credential');
        rotate.type = 'button';
        rotate.addEventListener('click', async () => {
          if (!window.confirm(`Replace the credential for ${server.display_name}? The current connector credential will stop working immediately.`)) return;
          const version = state.version;
          rotate.disabled = true;
          try {
            const result = await request(`/api/me/commerce/servers/${encodeURIComponent(server.id)}/rotate`, { method: 'POST' });
            if (!isCurrent(version)) return;
            showCredential(result.credential);
            message('Credential rotated. Update your connector before closing this page.', 'success');
          } catch (error) { if (isCurrent(version)) message(error.message, 'error'); }
          finally { if (isCurrent(version)) rotate.disabled = false; }
        });
        card.append(rotate);
      }
      target.append(card);
    });
  }

  function renderOrders() {
    const target = $('orders');
    const renderedVersion = state.version;
    target.replaceChildren();
    if (!state.orders.length) target.append(node('p', 'billing-muted', state.ordersLoaded
      ? 'No orders yet. Payment history will appear here after checkout opens.'
      : 'Order history is unavailable. Try Refresh status.'));
    state.orders.forEach(order => {
      const card = node('article', 'billing-card');
      const head = node('div', 'billing-card-head');
      head.append(node('strong', '', `${money(order.price_cents, order.currency || 'USD')} · ${String(order.chain || '').toUpperCase()}`), node('span', `billing-tag ${order.status === 'settled' ? 'active' : ''}`, order.status));
      card.append(head, node('p', '', `${date(order.created_at)} · Server ${state.servers.find(server => server.id === order.scope_id)?.display_name || order.scope_id}`));
      if (order.status === 'settled') {
        card.append(node('p', 'billing-muted', `Access ${date(order.valid_from)} – ${date(order.valid_until)}`));
      } else if (order.status === 'pending') {
        const amount = exactAmount(order.expected_atomic, order.chain);
        const quote = node('div', 'billing-quote');
        for (const [label, value, display] of [['Amount', amount, `${amount} ${String(order.chain || '').toUpperCase()}`], ['Address', order.recipient_address, order.recipient_address]]) {
          const line = node('div', 'billing-quote-line');
          const detail = node('div');
          detail.append(node('span', '', label), node('code', '', display));
          const copy = node('button', 'omerta-btn', `Copy ${label.toLowerCase()}`);
          copy.type = 'button';
          copy.addEventListener('click', () => copyText(value, label, renderedVersion));
          line.append(detail, copy);
          quote.append(line);
        }
        card.append(quote);
        const expired = new Date(order.expires_at).getTime() <= Date.now();
        card.append(node('p', 'billing-muted', expired
          ? `Quote expired ${date(order.expires_at)}. If you sent a transfer while it was valid, you can still submit its transaction ID for verification.`
          : `Quote expires ${date(order.expires_at)}. Payments are checked independently before access is granted.`));
        const form = node('form', 'billing-verify');
        const label = node('label', '', 'Transaction ID');
        const input = node('input');
        input.required = true;
        input.maxLength = 180;
        input.placeholder = 'Confirmed transaction hash or signature';
        const button = node('button', 'omerta-btn', 'Verify payment');
        button.type = 'submit';
        form.append(label, input, button);
        form.addEventListener('submit', async event => {
          event.preventDefault();
          const version = state.version;
          button.disabled = true;
          try {
            const result = await request(`/api/me/commerce/orders/${encodeURIComponent(order.id)}/verify`, {
              method: 'POST', body: JSON.stringify({ transactionId: input.value.trim() })
            });
            if (!isCurrent(version)) return;
            if (result.settled) {
              message('Payment confirmed. Your server access is now active.', 'success');
              await loadPrivate(version);
            } else message(result.error || 'This payment has not reached the required confirmation count.', 'error');
          } catch (error) { if (isCurrent(version)) message(error.message, 'error'); }
          finally { if (isCurrent(version)) button.disabled = false; }
        });
        card.append(form);
      }
      target.append(card);
    });
  }

  function renderCheckout() {
    const catalog = state.catalog;
    const product = catalog?.products?.[0];
    const enabled = Boolean(catalog?.checkoutEnabled && product && catalog.availableChains?.length);
    $('checkoutForm').hidden = !enabled;
    $('availability').textContent = enabled
      ? 'Checkout is available. Create a quote only when you are ready to pay; each quote has an expiry.'
      : 'Paid checkout is not open yet. You can register a server and inspect its access while we finish payment setup and live verification.';
    if (!enabled) return;
    $('planPrice').textContent = `${money(product.price_cents, product.currency || 'USD')} / ${product.access_days} days, prepaid`;
    const servers = $('checkoutServer');
    const previousServer = servers.value;
    servers.replaceChildren();
    state.servers.filter(server => !server.revoked_at).forEach(server => {
      const option = node('option', '', server.display_name);
      option.value = server.id;
      servers.append(option);
    });
    if ([...servers.options].some(option => option.value === previousServer)) servers.value = previousServer;
    const chains = $('checkoutChain');
    const previousChain = chains.value;
    chains.replaceChildren();
    catalog.availableChains.forEach(chain => {
      const option = node('option', '', chain.toUpperCase());
      option.value = chain;
      chains.append(option);
    });
    if ([...chains.options].some(option => option.value === previousChain)) chains.value = previousChain;
    $('checkoutForm').querySelector('button').disabled = !servers.options.length;
    if (!servers.options.length) $('availability').textContent = 'Register a server before creating a payment quote.';
  }

  async function loadPrivate(version = state.version) {
    const [servers, orders] = await Promise.allSettled([
      request('/api/me/commerce/servers'), request('/api/me/commerce/orders')
    ]);
    if (!isCurrent(version)) return;
    if ([servers, orders].some(result => result.status === 'rejected' && result.reason?.status === 401)) {
      close();
      $('signedOut').hidden = false;
      message('Your session expired. Sign in again to view billing.', 'error');
      return false;
    }
    if (servers.status === 'fulfilled') {
      state.servers = servers.value.servers || [];
      state.serversLoaded = true;
    }
    if (orders.status === 'fulfilled') {
      state.orders = orders.value.orders || [];
      state.ordersLoaded = true;
    }
    renderServers();
    renderOrders();
    renderCheckout();
    renderOverview();
    if (servers.status === 'rejected' || orders.status === 'rejected') {
      message('Some billing details could not be refreshed. Available information remains visible; try Refresh status.', 'error');
      return false;
    }
    return true;
  }

  async function loadCatalog(version = state.version) {
    try {
      const catalog = await request('/api/commerce/products');
      if (!isCurrent(version)) return false;
      state.catalog = catalog;
      renderCheckout();
      return true;
    } catch {
      if (!isCurrent(version)) return false;
      state.catalog = null;
      renderCheckout();
      $('availability').textContent = 'Plan availability could not be loaded. Checkout remains closed.';
      return false;
    }
  }

  async function open({ token = '', apiBase = '' } = {}) {
    close();
    const version = ++state.version;
    state.authToken = token;
    state.apiBase = apiBase;
    $('accountContent').hidden = true;
    $('signedOut').hidden = true;
    if (!token) {
      $('signedOut').hidden = false;
      return;
    }
    try {
      await request('/api/me');
      if (!isCurrent(version)) return;
      $('accountContent').hidden = false;
      renderServers();
      renderOrders();
      await loadPrivate(version);
    } catch (error) {
      if (!isCurrent(version)) return;
      if (error.status === 401) {
        close();
        $('signedOut').hidden = false;
        message('Your session expired. Sign in again to view billing.', 'error');
      } else {
        $('unavailable').hidden = false;
        message(error.message, 'error');
      }
    }
    if (!isCurrent(version)) return;
    await loadCatalog(version);
  }

  function close() {
    state.version += 1;
    state.authToken = '';
    state.servers = [];
    state.orders = [];
    state.catalog = null;
    state.credential = '';
    state.apiBase = '';
    state.serversLoaded = false;
    state.ordersLoaded = false;
    state.receiptAmount = '';
    state.receiptAddress = '';
    state.checkoutAttempt = null;
    $('servers').replaceChildren();
    $('orders').replaceChildren();
    $('serverCount').textContent = '0';
    $('activeCount').textContent = '0';
    $('openQuoteCount').textContent = '0';
    $('lastUpdated').textContent = 'Checking your account…';
    $('credentialValue').textContent = '';
    $('credentialPanel').hidden = true;
    $('receiptAmount').textContent = '';
    $('receiptAddress').textContent = '';
    $('receiptChain').textContent = '';
    $('receiptExpiry').textContent = '';
    $('receipt').hidden = true;
    $('checkoutForm').hidden = true;
    $('checkoutServer').replaceChildren();
    $('checkoutChain').replaceChildren();
    $('serverName').value = '';
    $('serverForm').querySelector('button').disabled = false;
    $('checkoutForm').querySelector('button').disabled = false;
    $('refreshBtn').disabled = false;
    $('availability').textContent = 'Checking availability…';
    $('accountContent').hidden = true;
    $('signedOut').hidden = true;
    $('unavailable').hidden = true;
    message('');
  }

  $('serverForm').addEventListener('submit', async event => {
    event.preventDefault();
    const version = state.version;
    const button = $('serverForm').querySelector('button');
    button.disabled = true;
    try {
      const result = await request('/api/me/commerce/servers', {
        method: 'POST', body: JSON.stringify({ displayName: $('serverName').value.trim() })
      });
      if (!isCurrent(version)) return;
      $('serverName').value = '';
      await loadPrivate(version);
      if (!isCurrent(version)) return;
      showCredential(result.credential);
      message('Server registered. Save its credential now.', 'success');
    } catch (error) { if (isCurrent(version)) message(error.message, 'error'); }
    finally { if (isCurrent(version)) button.disabled = false; }
  });

  $('checkoutForm').addEventListener('submit', async event => {
    event.preventDefault();
    const version = state.version;
    if (!isCurrent(version) || $('checkoutForm').hidden || !state.catalog?.products?.[0]) return;
    const button = $('checkoutForm').querySelector('button');
    const selection = { offerId: state.catalog.products[0].offer_id, serverId: $('checkoutServer').value,
      chain: $('checkoutChain').value };
    if (!state.checkoutAttempt || Object.entries(selection).some(([key, value]) => state.checkoutAttempt[key] !== value)) {
      state.checkoutAttempt = { ...selection, idempotencyKey: crypto.randomUUID() };
    }
    const attempt = state.checkoutAttempt;
    button.disabled = true;
    try {
      const result = await request('/api/me/commerce/checkouts', {
        method: 'POST', body: JSON.stringify(attempt)
      });
      if (!isCurrent(version)) return;
      $('receiptChain').textContent = result.chain.toUpperCase();
      $('receiptAmount').textContent = `${result.exactAmount} ${result.symbol}`;
      $('receiptAddress').textContent = result.address;
      state.receiptAmount = String(result.exactAmount);
      state.receiptAddress = String(result.address);
      $('receiptExpiry').textContent = date(result.expiresAt);
      $('receipt').hidden = false;
      await loadPrivate(version);
      if (!isCurrent(version)) return;
      message(result.alreadyCreated ? 'Your existing quote is restored. Use only its exact amount and network.'
        : 'Quote created. Send only the exact amount before it expires.', 'success');
    } catch (error) {
      if (isCurrent(version)) {
        if (error.status === 409) {
          state.checkoutAttempt = null;
          state.receiptAmount = '';
          state.receiptAddress = '';
          $('receipt').hidden = true;
        }
        message(error.message, 'error');
      }
    }
    finally { if (isCurrent(version)) button.disabled = false; }
  });

  $('copyCredential').addEventListener('click', () => copyText(state.credential, 'Credential'));
  $('copyAmount').addEventListener('click', () => copyText(state.receiptAmount, 'Amount'));
  $('copyAddress').addEventListener('click', () => copyText(state.receiptAddress, 'Address'));
  $('refreshBtn').addEventListener('click', async () => {
    const version = state.version;
    if (!isCurrent(version)) return;
    $('refreshBtn').disabled = true;
    message('Checking your latest server and order status…');
    try {
      const privateOk = await loadPrivate(version);
      if (!isCurrent(version)) return;
      const catalogOk = await loadCatalog(version);
      if (privateOk && catalogOk && isCurrent(version)) message('Server and order status is current.', 'success');
    }
    finally { if (isCurrent(version)) $('refreshBtn').disabled = false; }
  });
  $('retryBtn').addEventListener('click', () => open({ token: state.authToken, apiBase: state.apiBase }));
  $('closeCredential').addEventListener('click', () => {
    state.credential = '';
    $('credentialValue').textContent = '';
    $('credentialPanel').hidden = true;
  });

  window.OmertaBilling = { open, close };
})();
