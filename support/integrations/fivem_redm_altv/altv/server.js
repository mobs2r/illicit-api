import * as alt from 'alt-server';

const API_URL = (alt.getServerConfig().illicitApiUrl || process.env.ILLICIT_API_URL || 'https://illicit.up.railway.app').replace(/\/+$/, '');
const API_KEY = alt.getServerConfig().illicitApiKey || process.env.ILLICIT_API_KEY || '';
const ACCOUNT_PREFIX = alt.getServerConfig().illicitAccountPrefix || 'altv:';

function accountId(player) {
  const social = player?.socialId || player?.hwidHash || player?.id;
  const clean = String(social || '').trim();
  if (/^7656119[0-9]{10}$/.test(clean)) return clean;
  return `${ACCOUNT_PREFIX}${clean}`;
}

async function request(path, options = {}) {
  if (!API_KEY) throw new Error('Missing illicitApiKey');
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': API_KEY,
      ...(options.headers || {})
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Illicit API HTTP ${response.status}`);
  return body;
}

export function getBalance(player) {
  return request(`/api/private/balance/${encodeURIComponent(accountId(player))}`, { method: 'GET' });
}

export function addCoins(player, amount, reason = 'altv_reward') {
  return request('/api/private/add', {
    method: 'POST',
    body: JSON.stringify({ steam_id: accountId(player), amount: Number(amount), reason })
  });
}

export function deductCoins(player, amount, reason = 'altv_deduct') {
  return request('/api/private/deduct', {
    method: 'POST',
    body: JSON.stringify({ steam_id: accountId(player), amount: Number(amount), reason })
  });
}

export async function syncCoins(player, setter = null) {
  const data = await getBalance(player);
  player.setSyncedMeta('illicit:coins', Number(data.balance || 0));
  if (typeof setter === 'function') setter(player, Number(data.balance || 0));
  return data;
}

alt.on('playerConnect', player => {
  alt.setTimeout(() => {
    syncCoins(player).catch(error => alt.logWarning(`[illicit] sync failed: ${error.message}`));
  }, 3000);
});

alt.onClient('illicit:requestSync', player => {
  syncCoins(player).catch(error => alt.emitClient(player, 'illicit:error', error.message));
});
