'use strict';

class IllicitApiClient {
  constructor(options = {}) {
    this.apiUrl = String(options.apiUrl || process.env.ILLICIT_API_URL || 'https://illicit.up.railway.app').replace(/\/+$/, '');
    this.apiKey = String(options.apiKey !== undefined ? options.apiKey : (process.env.ILLICIT_API_KEY || ''));
    this.serverCredential = String(options.serverCredential !== undefined ? options.serverCredential : (process.env.RESUPPLY_SERVER_CREDENTIAL || ''));
    this.fetch = options.fetch || globalThis.fetch;
    if (!this.apiKey && !this.serverCredential) throw new Error('Missing ILLICIT_API_KEY or RESUPPLY_SERVER_CREDENTIAL');
  }

  headers(extra = {}) {
    if (!this.apiKey) throw new Error('This operation requires ILLICIT_API_KEY; a Resupply server credential only reads its scoped capabilities.');
    return {
      'Content-Type': 'application/json',
      'X-Api-Key': this.apiKey,
      ...extra
    };
  }

  async request(path, options = {}) {
    const response = await this.fetch(`${this.apiUrl}${path}`, {
      ...options,
      headers: this.headers(options.headers || {})
    });
    const text = await response.text();
    const body = text ? JSON.parse(text) : {};
    if (!response.ok) {
      const error = new Error(body.error || `Illicit API HTTP ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }

  accountId(prefix, id) {
    const clean = String(id || '').trim();
    if (/^7656119[0-9]{10}$/.test(clean)) return clean;
    return `${String(prefix || 'game').replace(/:+$/, '')}:${clean}`;
  }

  balance(accountId) {
    return this.request(`/api/private/balance/${encodeURIComponent(accountId)}`, { method: 'GET' });
  }

  add(accountId, amount, reason = 'server_reward') {
    return this.request('/api/private/add', {
      method: 'POST',
      body: JSON.stringify({ steam_id: accountId, amount: Number(amount), reason })
    });
  }

  deduct(accountId, amount, reason = 'server_deduct') {
    return this.request('/api/private/deduct', {
      method: 'POST',
      body: JSON.stringify({ steam_id: accountId, amount: Number(amount), reason })
    });
  }

  grantItem(accountId, itemId, quantity = 1, source = 'server_reward') {
    return this.request('/api/private/add-inventory-item', {
      method: 'POST',
      body: JSON.stringify({ steam_id: accountId, item_id: itemId, quantity: Number(quantity), source })
    });
  }

  async capabilities() {
    if (!this.serverCredential) throw new Error('Missing RESUPPLY_SERVER_CREDENTIAL');
    const response = await this.fetch(`${this.apiUrl}/api/integrations/resupply/capabilities`, {
      headers: { Authorization: `Bearer ${this.serverCredential}` }
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(body.error || `Resupply capability check HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return body;
  }

  async hasProCapability() {
    return (await this.capabilities()).capabilities?.pro === true;
  }

  async hasEntitlement(key) {
    const requested = String(key || '');
    if (!/^resupply\.[a-z0-9._-]{1,96}$/.test(requested)) throw new Error('Enter a Resupply entitlement key.');
    const result = await this.capabilities();
    return Array.isArray(result.entitlements) && result.entitlements.some(entry =>
      entry.key === requested && Number.isFinite(new Date(entry.validUntil).getTime()) && new Date(entry.validUntil).getTime() > Date.now()
    );
  }
}

module.exports = { IllicitApiClient };
