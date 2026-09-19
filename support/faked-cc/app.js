(() => {
  'use strict';
  const $ = id => document.getElementById(`billing${id.charAt(0).toUpperCase()}${id.slice(1)}`);
  const state = { servers: [], orders: [], catalog: null, credential: '', authToken: '', apiBase: '', version: 0 };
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

  const date = value => value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—';
  const money = cents => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(Number(cents) / 100);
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
    return `${padded.slice(0, -decimals)}.${padded.slice(-decimals)} ${chain.toUpperCase()}`;
  }

  function showCredential(value) {
    state.credential = value;
    $('credentialValue').textContent = value;
    $('credentialPanel').hidden = false;
    $('credentialPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function renderServers() {
    const target = $('servers');
    target.replaceChildren();
    $('serverCount').textContent = String(state.servers.length);
    if (!state.servers.length) target.append(node('p', 'billing-muted', 'No servers registered yet. Register one to create a scoped connector credential.'));
    state.servers.forEach(server => {
      const card = node('article', 'billing-card');
      const head = node('div', 'billing-card-head');
      head.append(node('strong', '', server.display_name), node('span', `billing-tag ${server.pro_until ? 'active' : ''}`, server.pro_until ? 'Pro access' : 'No paid access'));
      card.append(head, node('p', '', server.pro_until ? `Active until ${date(server.pro_until)}` : 'Standard connector access.'));
      card.append(node('p', 'billing-muted', `Server ID: ${server.id}`));
      if (!server.revoked_at) {
        const rotate = node('button', 'omerta-btn', 'Rotate credential');
        rotate.type = 'button';
        rotate.addEventListener('click', async () => {
          if (!window.confirm(`Replace the credential for ${server.display_name}? The current connector credential will stop working immediately.`)) return;
          rotate.disabled = true;
          try {
            const result = await request(`/api/me/commerce/servers/${encodeURIComponent(server.id)}/rotate`, { method: 'POST' });
            showCredential(result.credential);
            message('Credential rotated. Update your connector before closing this page.', 'success');
          } catch (error) { message(error.message, 'error'); }
          finally { rotate.disabled = false; }
        });
        card.append(rotate);
      }
      target.append(card);
    });
  }

  function renderOrders() {
    const target = $('orders');
    target.replaceChildren();
    if (!state.orders.length) target.append(node('p', 'billing-muted', 'No orders yet. Payment history will appear here after checkout opens.'));
    state.orders.forEach(order => {
      const card = node('article', 'billing-card');
      const head = node('div', 'billing-card-head');
      head.append(node('strong', '', `${money(order.price_cents)} · ${String(order.chain || '').toUpperCase()}`), node('span', `billing-tag ${order.status === 'settled' ? 'active' : ''}`, order.status));
      card.append(head, node('p', '', `${date(order.created_at)} · Server ${state.servers.find(server => server.id === order.scope_id)?.display_name || order.scope_id}`));
      if (order.status === 'settled') {
        card.append(node('p', 'billing-muted', `Access ${date(order.valid_from)} – ${date(order.valid_until)}`));
      } else if (order.status === 'pending') {
        card.append(node('p', '', `Quote: ${exactAmount(order.expected_atomic, order.chain)} to ${order.recipient_address}`));
        card.append(node('p', 'billing-muted', `Quote expires ${date(order.expires_at)}. Payments are checked independently before access is granted.`));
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
          } catch (error) { message(error.message, 'error'); }
          finally { button.disabled = false; }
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
    $('planPrice').textContent = `${money(product.price_cents)} / ${product.access_days} days, prepaid`;
    const servers = $('checkoutServer');
    servers.replaceChildren();
    state.servers.filter(server => !server.revoked_at).forEach(server => {
      const option = node('option', '', server.display_name);
      option.value = server.id;
      servers.append(option);
    });
    const chains = $('checkoutChain');
    chains.replaceChildren();
    catalog.availableChains.forEach(chain => {
      const option = node('option', '', chain.toUpperCase());
      option.value = chain;
      chains.append(option);
    });
    $('checkoutForm').querySelector('button').disabled = !servers.options.length;
    if (!servers.options.length) $('availability').textContent = 'Register a server before creating a payment quote.';
  }

  async function loadPrivate(version = state.version) {
    const [servers, orders] = await Promise.all([
      request('/api/me/commerce/servers'), request('/api/me/commerce/orders')
    ]);
    if (!isCurrent(version)) return;
    state.servers = servers.servers || [];
    state.orders = orders.orders || [];
    renderServers();
    renderOrders();
    renderCheckout();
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
      await loadPrivate(version);
    } catch (error) {
      if (!isCurrent(version)) return;
      if (error.status === 401) {
        $('accountContent').hidden = true;
        $('signedOut').hidden = false;
      } else message(error.message, 'error');
    }
    try {
      state.catalog = await request('/api/commerce/products');
      if (!isCurrent(version)) return;
      renderCheckout();
    } catch (error) {
      if (!isCurrent(version)) return;
      $('availability').textContent = 'Plan availability could not be loaded. Checkout remains closed.';
    }
  }

  function close() {
    state.version += 1;
    state.authToken = '';
    state.servers = [];
    state.orders = [];
    state.catalog = null;
    state.credential = '';
    $('servers').replaceChildren();
    $('orders').replaceChildren();
    $('credentialValue').textContent = '';
    $('credentialPanel').hidden = true;
    $('receipt').hidden = true;
    $('accountContent').hidden = true;
    $('signedOut').hidden = true;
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
    } catch (error) { message(error.message, 'error'); }
    finally { button.disabled = false; }
  });

  $('checkoutForm').addEventListener('submit', async event => {
    event.preventDefault();
    const version = state.version;
    const button = $('checkoutForm').querySelector('button');
    button.disabled = true;
    try {
      const result = await request('/api/me/commerce/checkouts', {
        method: 'POST',
        body: JSON.stringify({ offerId: state.catalog.products[0].offer_id, serverId: $('checkoutServer').value,
          chain: $('checkoutChain').value, idempotencyKey: crypto.randomUUID() })
      });
      if (!isCurrent(version)) return;
      $('receiptChain').textContent = result.chain.toUpperCase();
      $('receiptAmount').textContent = `${result.exactAmount} ${result.symbol}`;
      $('receiptAddress').textContent = result.address;
      $('receiptExpiry').textContent = date(result.expiresAt);
      $('receipt').hidden = false;
      await loadPrivate(version);
      message('Quote created. Send only the exact amount before it expires.', 'success');
    } catch (error) { message(error.message, 'error'); }
    finally { button.disabled = false; }
  });

  $('copyCredential').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(state.credential); message('Credential copied. Keep it private.', 'success'); }
    catch { message('Could not copy automatically. Select and copy the credential above.', 'error'); }
  });
  $('closeCredential').addEventListener('click', () => {
    state.credential = '';
    $('credentialValue').textContent = '';
    $('credentialPanel').hidden = true;
  });

  window.OmertaBilling = { open, close };
})();
